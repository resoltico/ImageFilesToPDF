"use strict";

/*
 * Page preparation steps driven directly: the intermediate file exists only
 * for images with alpha, and the decode check runs only when asked for.
 */

const assert = require("node:assert/strict");
const test = require("node:test");
const { conversionOperations } = require("../../../src/backend/conversion.js");

function pageJob() {
    const removed = [];
    const ran = [];
    return {
        removed, ran,
        tools: { vips: "/v/vips" },
        settings: { background: "#FFFFFF", quality: 85 },
        cleanupIssues: [],
        operations: {
            toolPath: (path) => path,
            run: (argv) => { ran.push(argv); return Promise.resolve(""); },
            verifyFile: () => undefined,
            removeFile: (path) => { removed.push(path); return { state: "removed" }; }
        }
    };
}

const PAGE = { path: "/w/page-0.png", placement: { widthPixels: 10, heightPixels: 10, relativeScale: 1 } };

test("only an image with alpha leaves an intermediate file to remove", async () => {
    const opaque = pageJob();
    await conversionOperations(opaque.operations, opaque.tools).prepareImage({ captured: { path: "/w/input-0" }, source: { bands: 3, interpretation: "srgb" },
        page: PAGE, settings: opaque.settings, remove: opaque.operations.removeFile });
    assert.deepEqual(opaque.removed, []);
    const alpha = pageJob();
    await conversionOperations(alpha.operations, alpha.tools).prepareImage({ captured: { path: "/w/input-0" }, source: { bands: 4, interpretation: "srgb" },
        page: PAGE, settings: alpha.settings, remove: alpha.operations.removeFile });
    assert.deepEqual(alpha.removed, ["/w/page-0.png.v"]);
});

test("the decode operation checks the captured input", async () => {
    const checked = pageJob();
    await conversionOperations(checked.operations, checked.tools).checkDecode("/w/input-0");
    assert.equal(checked.ran.length, 1);
    assert.ok(checked.ran[0].some((arg) => arg.startsWith("/w/input-0")));
});


test("decode, page count and validation qualify as read-only while merge is a writer", async () => {
    const observed = [];
    const operations = {
        toolPath: (path) => path,
        run(argv, label, options) { observed.push([argv[1], options?.readOnly ?? false]); return "Page count: 1"; },
        verifyFile: () => undefined
    };
    const conversion = conversionOperations(operations, { vips: "/v/vips", pdfcpu: "/v/pdfcpu" });
    await conversion.checkDecode("/w/input");
    assert.equal(await conversion.pageCount("/w/candidate.pdf"), 1);
    await conversion.validate("/w/candidate.pdf");
    await conversion.merge("/w/candidate.pdf", ["/w/first.pdf", "/w/second.pdf"]);
    assert.deepEqual(observed, [["avg", true], ["info", true], ["validate", true], ["merge", false]]);
});
