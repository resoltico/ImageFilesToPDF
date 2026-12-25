"use strict";

/*
 * Reading required and optional image facts, and which header failures are
 * the image's rather than the run's.
 */

const assert = require("node:assert/strict");
const test = require("node:test");
const { imageInspection } = require("../../../src/backend/image-inspection.js");
const { inspectModule } = require("../ports/inspect-module.cjs");
const { IssueError, OperationError, UserCanceled } = require("../../../src/core/errors.js");

const { scalarFacts, parsedHeader, optionalField } = inspectModule(require.resolve("../../../src/backend/image-inspection.js"),
    ["scalarFacts", "parsedHeader", "optionalField"]);

const absentField = (field) => new OperationError("vipsheader failed", { diagnostic: { message: `vipsheader: vips_image_get: field "${field}" not found` } });

test("an absent optional field is not a present one", async () => {
    const app = { fits: () => true, run(argv, description, traits) {
        assert.deepEqual(traits, { readOnly: true, env: { VIPS_BLOCK_UNTRUSTED: "1", VIPS_UNLIMITED: undefined }, timeoutMs: 60000 }, description);
        const [, , field] = argv;
        if (field === "width") { return Promise.resolve("30\n20\n3\npngload\nsrgb\n"); }
        return Promise.reject(absentField(field));
    } };
    const facts = await scalarFacts(app, "/v/vipsheader", "/w/input-0");
    assert.deepEqual([facts.icc, facts.orientation, facts.pages], [false, 1, undefined]);
});

test("scalar HEIF fallback records only confirmed decoder color and primary-item observations", async () => {
    const observed = {
        "n-pages": "1", format: "uchar", "heif-primary": "0",
        "cicp-colour-primaries": "12", "cicp-transfer-characteristics": "13",
        "cicp-full-range-flag": "1"
    };
    const app = { fits: () => true, run([, , field]) {
        if (field === "width") { return "30\n20\n3\nheifload\nsrgb\n"; }
        if (Object.hasOwn(observed, field)) { return `${observed[field]}\n`; }
        throw absentField(field);
    } };
    const facts = await scalarFacts(app, "/v/vipsheader", "/w/input-0");
    assert.deepEqual([facts.format, facts.sampleFormat, facts.pages, facts.icc], ["HEIF", "uchar", 1, false]);
    assert.deepEqual(facts.heifDecoder, {
        "heif-primary": "0", "cicp-colour-primaries": "12", "cicp-transfer-characteristics": "13", "cicp-full-range-flag": "1"
    });
});

test("an incomplete or ambiguous required field response stops before any optional lookup", async () => {
    const record = "30\n20\n3\npngload\nsrgb\n";
    for (const text of ["30\n20\n3\npngload\n", `\n${record}`, `${record}\n`, `${record}orientation: 6\n`, record.replace("20", " ")]) {
        const app = { fits: () => true, run([, , field]) {
            assert.equal(field, "width");
            return text;
        } };
        await assert.rejects(() => scalarFacts(app, "/v/vipsheader", "/w/input-0"),
            (error) => error.issues[0].code === "unexaminable" && /incomplete or ambiguous/u.test(error.diagnostic.message));
    }
    const missing = absentField("height");
    const app = { fits: () => true, run([, , field]) { assert.equal(field, "width"); throw missing; } };
    await assert.rejects(() => scalarFacts(app, "/v/vipsheader", "/w/input-0"), (error) => error === missing);
});

test("failure to read an optional field keeps its cause unless absence was confirmed", async () => {
    const failure = new OperationError("vipsheader failed", { diagnostic: { message: "Failed to read the input header" } });
    const app = { run: () => Promise.reject(failure) };
    await assert.rejects(() => optionalField(app, "/v/vipsheader", "/w/input-0", "orientation"), (error) => error === failure);
});

test("an absent-field diagnostic does not hide a software fault, Stop or failed cleanup", async () => {
    const text = 'vipsheader: vips_image_get: field "orientation" not found';
    const stop = new UserCanceled({ diagnostic: { message: text } });
    const close = new IssueError(text, { issues: [{ code: "operation", message: text }, { code: "cleanup", message: "Close failed." }] });
    for (const failure of [stop, new TypeError(text), close]) {
        const app = { run: () => Promise.reject(failure) };
        await assert.rejects(() => optionalField(app, "/v/vipsheader", "/w/input-0", "orientation"), (error) => error === failure);
    }
});

test("a header failure that is the run's, not the image's, is not swallowed", async () => {
    for (const failure of [new UserCanceled(), new Error("helper crashed")]) {
        const app = { run(unused, description, traits) {
            assert.deepEqual(traits, { readOnly: true, env: { VIPS_BLOCK_UNTRUSTED: "1", VIPS_UNLIMITED: undefined }, timeoutMs: 60000 }, description);
            return Promise.reject(failure);
        } };
        await assert.rejects(() => parsedHeader(app, "/v/vipsheader", "/w/input-0"), (error) => error === failure);
    }
    const imageFailure = new OperationError("vipsheader failed", { issues: [{ code: "damaged", stage: "inspection", params: {}, message: "damaged" }] });
    assert.equal(await parsedHeader({ run: () => Promise.reject(imageFailure) }, "/v/vipsheader", "/w/input-0"), null);
});

test("an unsettled native header or unexpected thrown value stops inspection", async () => {
    const unsettled = new OperationError("The native reader did not settle.", { diagnostic: { settlement: "uncertain" } });
    for (const failure of [unsettled, null]) {
        const decoder = imageInspection({
            toolPath: (path) => path,
            run: ([, flag]) => {
                assert.equal(flag, "-a", "Scalar fallback must not start another reader.");
                return Promise.reject(failure);
            }
        }, { vipsheader: "vipsheader" });
        await assert.rejects(() => decoder.inspectOne({ pictures: () => ({ kind: "still", count: 1 }) },
            { path: "/photo.jpg", prefix: () => [0xff, 0xd8, 0xff] }), (error) => error === failure);
    }
});

test("private batch metadata and field confirmation hold the workspace settlement guard", async () => {
    const paths = ["/private/first.jpg", "/private/second.jpg"];
    const fields = ["width: 30", "height: 20", "bands: 3", "vips-loader: jpegload", "interpretation: srgb", "orientation: 6"];
    const header = (path) =>
        [`${path}: 30x20 uchar, 3 bands, srgb, jpegload`, ...fields.map((field) => `${path}: ${field}`), ""].join("\n");
    const runs = [];
    const app = {
        toolPath: (path) => path,
        run(argv, description, traits) {
            runs.push([argv, traits]);
            return Promise.resolve(argv[1] === "-a" ? paths.map(header).join("") : "6\n3\n");
        }
    };
    const decoder = imageInspection(app, { vipsheader: "/v/vipsheader" });
    const facts = await decoder.inspectBatch({ pictures: () => ({ kind: "still", count: 1 }) },
        paths.map((path) => ({ source: { path, prefix: [0xff, 0xd8, 0xff] } })), true);
    assert.deepEqual(facts.map(({ orientation }) => orientation), [6, 3]);
    assert.deepEqual(runs, [
        [["/v/vipsheader", "-a", ...paths], { readOnly: false, env: { VIPS_BLOCK_UNTRUSTED: "1", VIPS_UNLIMITED: undefined }, timeoutMs: 60000 }],
        [["/v/vipsheader", "-f", "orientation", ...paths], { readOnly: false, env: { VIPS_BLOCK_UNTRUSTED: "1", VIPS_UNLIMITED: undefined }, timeoutMs: 60000 }]
    ]);
});

test("an empty header batch has no native work or results", async () => {
    const app = { run() { assert.fail("An empty batch cannot reach the native reader."); } };
    const decoder = imageInspection(app, { vipsheader: "/v/vipsheader" });
    assert.deepEqual(await decoder.inspectBatch({}, []), []);
});

test("the inspection adapter refuses malformed, ambiguous or disagreeing container observations", async () => {
    const { qualifiedFacts } = inspectModule(require.resolve("../../../src/backend/image-inspection.js"), ["qualifiedFacts"]);
    const header = { format: "JPEG", pages: 2 };
    for (const [proof, code] of [[{ kind: "malformed" }, "damaged"], [{ kind: "ambiguous" }, "unsupported-content"],
        [{ kind: "still", count: 1 }, "unsupported-content"], [{ kind: "multiple", count: 2 }, "multiple-images"]]) {
        const observed = await qualifiedFacts({ pictures: () => proof }, "/photo.jpg", header, { format: "JPEG", proof: { kind: "header-required" } });
        assert.equal(observed.problem, code);
    }
});

test("the admission adapter treats sequence evidence as authoritative for both PNG and WebP", async () => {
    const { qualifiedFacts } = inspectModule(require.resolve("../../../src/backend/image-inspection.js"), ["qualifiedFacts"]);
    const probe = () => ({ kind: "sequence", count: 1 });
    for (const format of ["PNG", "WebP"]) {
        const observed = await qualifiedFacts({}, "/photo", { format, pages: 1 }, { format, proof: probe() });
        assert.deepEqual(observed, { format, pages: 1, problem: "multiple-images" });
    }
});

test("qualified inspection preserves the evidence and does no more work after a refusal", async () => {
    const { qualifiedFacts } = inspectModule(require.resolve("../../../src/backend/image-inspection.js"), ["qualifiedFacts"]);
    const refusal = { format: "JPEG", problem: "not-an-image" };
    const unexpected = () => assert.fail("A refused file was probed again.");
    assert.equal(await qualifiedFacts({ pictures: unexpected }, "/photo.jpg", refusal), refusal);
    const outcome = (kind) => qualifiedFacts({ pictures: () => ({ kind, count: 1 }) }, "/photo.jpg", { format: "JPEG" }, { format: "JPEG", proof: { kind: "header-required" } });
    assert.deepEqual(await outcome("malformed"), { format: "JPEG", problem: "damaged",
        diagnostic: { message: "The image container structure could not be verified." } });
    assert.deepEqual(await outcome("ambiguous"), { format: "JPEG", problem: "unsupported-content" });
    assert.deepEqual(await outcome("still"), { format: "JPEG", pages: 1 });
});

test("header metadata cannot contradict the format or assert an unproven gain map", async () => {
    const { qualifiedFacts } = inspectModule(require.resolve("../../../src/backend/image-inspection.js"), ["qualifiedFacts"]);
    const header = { format: "JPEG", gainMap: true, pages: 1 };
    const proof = { count: 1, kind: "auxiliary" };
    const verified = await qualifiedFacts({}, "/photo.jpg", header, { format: "JPEG", proof });
    assert.deepEqual(verified, header);
    for (const structure of [{ format: "PNG", proof }, { format: "JPEG", proof: { ...proof, kind: "still" } }]) {
        const refused = await qualifiedFacts({}, "/photo.jpg", header, structure);
        assert.equal(refused.problem, "unsupported-content");
    }
    const error = new OperationError("Unclassified header tool failure.");
    const adapter = { pictures() { throw error; } };
    const refused = await qualifiedFacts(adapter, "/photo.jpg", header, { format: "JPEG", proof: { kind: "header-required" } });
    assert.equal(refused.problem, "unknown");
    assert.equal(refused.diagnostic.message, error.message);
    const observation = new OperationError("Unexamined source.", { issues: [{ code: "unexaminable" }] });
    const withObservation = { pictures() { throw observation; } };
    const observed = await qualifiedFacts(withObservation, "/photo.jpg", header, { format: "JPEG", proof: { kind: "header-required" } });
    assert.equal(observed.problem, "unexaminable");
});

test("PNG structure takes precedence over the header's picture count", async () => {
    const path = "/image.png";
    const dump = [`${path}: 30x20 uchar, 3 bands, srgb, pngload`,
        "width: 30", "height: 20", "bands: 3", "vips-loader: pngload", "interpretation: srgb", "n-pages: 2", ""].join("\n");
    const decoder = imageInspection({ toolPath: (value) => value, run: ([, flag]) => flag === "-a" ? dump : "2" }, { vipsheader: "/v/vipsheader" });
    const [image] = await decoder.inspectBatch({ pngPictures: () => ({ kind: "still", count: 1 }) }, [{ source: { path, prefix: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] } }]);
    assert.deepEqual([image.format, image.pages, image.problem], ["PNG", 1, undefined]);
});

test("JPEG structural color and metadata facts survive qualifying an oriented header", async () => {
    const path = "/image.jpg";
    const dump = [`${path}: 30x20 uchar, 3 bands, srgb, jpegload`,
        "width: 30", "height: 20", "bands: 3", "vips-loader: jpegload", "interpretation: srgb", "orientation: 6", ""].join("\n");
    const decoder = imageInspection({ toolPath: (value) => value, run: ([, flag]) => flag === "-a" ? dump : "6" }, { vipsheader: "/v/vipsheader" });
    const proof = { kind: "still", count: 1, jpegYcbcr: true, frame: { width: 30, height: 20, channels: 3 },
        primaryEnd: 100, adobeTransform: 1, jpegMetadata: ["exif", "comment"] };
    const image = await decoder.inspectOne({ pictures: () => proof }, { path, prefix: () => [0xff, 0xd8, 0xff] });
    assert.deepEqual(image, { loader: "jpegload", format: "JPEG", gainMap: false, width: 20, height: 30,
        bands: 3, orientation: 6, pages: 1, icc: false, interpretation: "srgb",
        pdfJpeg: true, primaryEnd: 100, adobeTransform: 1, jpegMetadata: ["exif", "comment"] });
});

test("a missing source observed after a header failure retains its refusal code and diagnostic", async () => {
    const { sourceIssue } = require("../../../src/core/source-policy.js");
    const path = "/photo.jpg";
    const diagnostic = { code: "ENOENT", message: "Native path lookup failed." };
    const refusal = sourceIssue("missing", {}, diagnostic);
    const disappeared = new OperationError(refusal.message, { issues: [refusal], diagnostic });
    let present = true;
    const decoder = imageInspection({
        toolPath: (value) => value,
        fits: () => true,
        run() { present = false; throw new OperationError("Unclassified header error."); }
    }, { vipsheader: "/v/vipsheader" });
    const checked = await decoder.inspectOne({ pictures: () => ({ kind: "still", count: 1 }) }, {
        path, prefix() {
            if (!present) { throw disappeared; }
            return [0xff, 0xd8, 0xff];
        }
    });
    assert.equal(checked.problem, "missing");
    assert.equal(checked.diagnostic.code, "ENOENT");
    assert.equal(Object.hasOwn(checked.diagnostic, "command"), false);
});

test("source observation refusals survive inspection without becoming unknown tool errors", async () => {
    const { sourceIssue } = require("../../../src/core/source-policy.js");
    const decoder = imageInspection({}, { vipsheader: "vipsheader" });
    for (const code of ["unreadable", "unexaminable", "in-use"]) {
        const refused = sourceIssue(code);
        const result = await decoder.inspectOne({}, { path: "/photo.jpg", prefix() {
            throw new OperationError(refused.message, { issues: [refused] });
        } });
        assert.equal(result.problem, code);
    }
});
