"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { sourceIssue, sourceFileIssue, sourceIssues, orientedSize, sourceRefusal, matchesAdmission, captureIssue, changedSourceIssue } = require("../../../src/core/source-policy.js");
const image = { loader: "jpegload", format: "JPEG", gainMap: false, width: 400, height: 200, bands: 3, orientation: 1, pages: 1, icc: false, interpretation: "srgb" };

test("file access and empty-file refusals are distinct and precede content inspection", () => {
    assert.equal(sourceFileIssue({ readable: false, size: "0" }).code, "unreadable");
    assert.equal(sourceFileIssue({ readable: true, size: "0" }).code, "empty");
    for (const size of [undefined, 0, "-1", "100 bytes"]) {
        assert.match(sourceFileIssue({ readable: true, size }).message, /still exists/u);
    }
    assert.equal(sourceFileIssue({ readable: true, size: "100" }), null);
    assert.equal(sourceIssue("unreadable").message, "This item cannot be read (permission denied). Allow access to it and try again.");
    assert.deepEqual(sourceIssue("unexaminable"), { code: "unexaminable", stage: "inspection", params: {}, message: "This file could not be examined. Check that it is accessible and try again.", messageId: "sourceUnexaminable" });
    assert.throws(() => sourceIssue("typo"), /Unknown source issue code/u);
});

test("the source policy owns content codes and user-facing messages", () => {
    assert.deepEqual(sourceIssues(image), []);
    for (const orientation of [1, 2, 3, 4, 5, 6, 7, 8]) { assert.deepEqual(sourceIssues({ ...image, orientation }), []); }
    assert.equal(sourceIssues({ ...image, format: undefined })[0].code, "not-an-image");
    assert.deepEqual(sourceIssues({ ...image, pages: 2 }), [{ code: "multiple-images", stage: "inspection", params: { pages: 2 }, message: "This file contains 2 images; only single images are supported. Export one frame as PNG or JPEG and try again.", messageId: "sourceMultipleImages" }]);
    for (const patch of [{ width: 0 }, { height: -1 }, { bands: 1.5 }, { pages: NaN }, { orientation: 0 }, { orientation: 9 }]) {
        assert.equal(sourceIssues({ ...image, ...patch })[0].code, "damaged");
    }
    const diagnostic = { message: "backend command and private path" };
    const [issue] = sourceIssues({ problem: "damaged", diagnostic });
    assert.equal(issue.diagnostic, diagnostic);
    assert.equal(issue.message, "This image is damaged or incomplete. Export a fresh copy as PNG or JPEG and try again.");
    assert.ok(!issue.message.includes("backend"));
});

test("source refusals preserve the original pathname and keep technical text diagnostic-only", () => {
    const diagnostic = { message: "private details" };
    assert.deepEqual(sourceRefusal("/a/same.png", sourceIssue("empty")), { path: "/a/same.png", name: "same.png", reason: "This file is empty. Choose a nonempty image file and try again.", messageId: "sourceEmpty", messageParams: {}, code: "empty", stage: "inspection" });
    assert.equal(sourceRefusal("/a/same.png", sourceIssue("damaged", {}, diagnostic)).diagnostic, diagnostic);
    assert.deepEqual(captureIssue("/user.png", diagnostic), { code: "operation", stage: "capture", params: {}, source: "/user.png", message: "This file could not be copied for conversion.", messageId: "sourceCaptureFailed", diagnostic });
    assert.deepEqual(changedSourceIssue("/user.png"), { code: "changed", stage: "capture", params: {}, source: "/user.png", message: "The source changed after selection. Try again when it is stable.", messageId: "sourceChanged" });
    assert.equal(changedSourceIssue("/user.png", diagnostic).diagnostic, diagnostic);
});

test("capture must match the admitted identity, version and all image facts", () => {
    const admitted = { identity: "1:2", version: "v1", image };
    const captured = { path: "/owned/input", identity: "1:2", version: "v1", ...image };
    assert.equal(matchesAdmission(admitted, captured), true);
    assert.equal(matchesAdmission(undefined, captured), false);
    assert.equal(matchesAdmission({ identity: "1:2", version: "v1", image: {} }, captured), false);
    for (const patch of [{ identity: "1:3" }, { version: "v2" }, { width: 401 }, { height: 201 }, { bands: 4 }, { orientation: 2 }, { pages: 2 }, { loader: "pngload" }, { format: "PNG" }, { icc: true }, { gainMap: true }, { interpretation: "b-w" }]) {
        assert.equal(matchesAdmission(admitted, { ...captured, ...patch }), false);
    }
});

test("EXIF orientation ownership is shared by source validation and backend parsing", () => {
    assert.deepEqual(orientedSize(400, 200, 4), { width: 400, height: 200 });
    assert.deepEqual(orientedSize(400, 200, 5), { width: 200, height: 400 });
    assert.deepEqual(orientedSize(400, 200, 8), { width: 200, height: 400 });
    assert.deepEqual(orientedSize(400, 200, 9), { width: 400, height: 200 });
});

test("an admission without inspected image facts never matches", () => {
    assert.equal(matchesAdmission({ identity: "1:2", version: "v" }, { identity: "1:2", version: "v" }), false);
    assert.equal(matchesAdmission(undefined, { identity: "1:2", version: "v" }), false);
});

test("a sequence without an exact multi-image count has its own diagnostic", () => {
    for (const pages of [undefined, 1, 2.5, "2"]) {
        const [issue] = sourceIssues({ ...image, pages, problem: "multiple-images" });
        assert.equal(issue.code, "multiple-images");
        assert.equal(issue.messageId, "sourceImageSequence");
        assert.match(issue.message, /sequence or animation/u);
    }
});

test("source budget uses the decoded sample size before normalization", () => {
    const source = { format: "TIFF", width: 16384, height: 16384, bands: 4, pages: 1, orientation: 1, sampleFormat: "uchar" };
    assert.deepEqual(sourceIssues(source), []);
    for (const sampleFormat of ["ushort", "unrecognized"]) {
        assert.equal(sourceIssues({ ...source, sampleFormat })[0].code, "source-budget");
    }
});

test("HDR PNG admission budgets the float RGB channels and the original alpha channel", () => {
    const hdr = { format: "PNG", width: 16384, height: 4096, bands: 2, pages: 1, orientation: 1,
        sampleFormat: "ushort", hdrPng: 0x09100001 };
    assert.deepEqual(sourceIssues(hdr), []);
    assert.equal(sourceIssues({ ...hdr, width: hdr.width + 1 })[0].code, "source-budget");
    assert.deepEqual(sourceIssues({ ...hdr, width: hdr.width + 1, bands: 1 }), []);
    assert.deepEqual(sourceIssues({ ...hdr, width: hdr.width + 1, hdrPng: undefined }), []);
});

test("known unsupported HDR color is refused during shared source admission", () => {
    const png = { ...image, format: "PNG", sampleFormat: "ushort" };
    for (const hdrPng of [0x09100000, 0xff100001]) {
        const [issue] = sourceIssues({ ...png, hdrPng });
        assert.equal(issue.code, "unsupported-content");
        assert.equal(issue.stage, "inspection");
        assert.equal(issue.messageId, "hdrPngEncodingUnsupported");
        assert.match(issue.message, /Export it as a full-range BT\.2020 HDR PNG or an sRGB PNG/u);
    }
});

test("admission refusal words distinguish coding, changes, disappearance and unknown tool errors", () => {
    const expected = {
        "unsupported-jpeg-coding": "This JPEG uses an unsupported coding method. Convert it to an 8-bit Huffman JPEG or PNG and try again.",
        changed: "The source changed after selection. Try again when it is stable.",
        missing: "This file disappeared after selection. Select it again and retry.",
        unknown: "This file could not be read as an image. Export it as PNG or JPEG and try again."
    };
    for (const [code, wording] of Object.entries(expected)) {
        const diagnostic = { message: "Native details." };
        const issue = sourceIssue(code, { pages: 2, unavailable: true }, diagnostic);
        assert.equal(issue.code, code);
        assert.equal(issue.message, wording);
        assert.equal(sourceRefusal("/photos/image.jpg", issue).reason, wording);
        assert.equal(sourceRefusal("/photos/image.jpg", issue).diagnostic, diagnostic);
    }
});

test("supported camera and browser extensions belong to their image families", () => {
    const { isSupportedImage, SUPPORTED_FORMATS } = require("../../../src/core/formats.js");
    for (const [file, extension, family] of [["image.JFIF", "jfif", "JPEG"], ["image.jpe", "jpe", "JPEG"], ["image.hif", "hif", "HEIF"]]) {
        assert.equal(isSupportedImage(file), true);
        assert.equal(SUPPORTED_FORMATS.find(({ extensions }) => extensions.includes(extension)).family, family);
        assert.equal(isSupportedImage(`${file}.tmp`), false);
    }
});
