"use strict";

/*
 * Reading an image's facts one field at a time, and which header failures are
 * the image's rather than the run's.
 */

const assert = require("node:assert/strict");
const test = require("node:test");
const { imageInspection } = require("../../../src/backend/image-inspection.js");
const { inspectModule } = require("../ports/inspect-module.cjs");
const { OperationError, UserCanceled } = require("../../../src/core/errors.js");

const { scalarFacts, parsedHeader, optionalField } = inspectModule(require.resolve("../../../src/backend/image-inspection.js"),
    ["scalarFacts", "parsedHeader", "optionalField"]);

const absentField = (field) => new OperationError("vipsheader failed", { diagnostic: { message: `vipsheader: vips_image_get: field "${field}" not found` } });

test("an absent optional field is not a present one", async () => {
    const values = { width: "30", height: "20", bands: "3", "vips-loader": "pngload", interpretation: "srgb" };
    const app = { run(argv, description, traits) {
        assert.deepEqual(traits, { readOnly: true }, description);
        const [, , field] = argv;
        if (Object.hasOwn(values, field)) { return Promise.resolve(values[field]); }
        return Promise.reject(absentField(field));
    } };
    const facts = await scalarFacts(app, "/v/vipsheader", "/w/input-0");
    assert.deepEqual([facts.icc, facts.orientation, facts.pages], [false, 1, 1]);
});

test("failure to read an optional field keeps its cause unless absence was confirmed", async () => {
    const failure = new OperationError("vipsheader failed", { diagnostic: { message: "Failed to read the input header" } });
    const app = { run: () => Promise.reject(failure) };
    await assert.rejects(() => optionalField(app, "/v/vipsheader", "/w/input-0", "orientation"), (error) => error === failure);
});

test("a header failure that is the run's, not the image's, is not swallowed", async () => {
    for (const failure of [new UserCanceled(), new Error("helper crashed")]) {
        const app = { run(unused, description, traits) {
            assert.deepEqual(traits, { readOnly: true }, description);
            return Promise.reject(failure);
        } };
        await assert.rejects(() => parsedHeader(app, "/v/vipsheader", "/w/input-0"), (error) => error === failure);
    }
    const imageFailure = new OperationError("vipsheader failed", { issues: [{ code: "damaged", stage: "inspection", params: {}, message: "damaged" }] });
    assert.equal(await parsedHeader({ run: () => Promise.reject(imageFailure) }, "/v/vipsheader", "/w/input-0"), null);
});

test("private batch metadata and field confirmation run as read-only probes", async () => {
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
    const facts = await decoder.inspectBatch({}, paths.map((path) => ({ source: { path } })));
    assert.deepEqual(facts.map(({ orientation }) => orientation), [6, 3]);
    assert.deepEqual(runs, [
        [["/v/vipsheader", "-a", ...paths], { readOnly: true }],
        [["/v/vipsheader", "-f", "orientation", ...paths], { readOnly: true }]
    ]);
});
