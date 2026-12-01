"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { outputNameForCombined, outputNameForSeparate, stagedPdfPath, collisionPath, distinctTargets, MAXIMUM_SUFFIX } = require("../../../src/core/naming.js");
const { documentPlan } = require("../../../src/core/document-plan.js");

test("batch name allocation stops at the documented suffix budget", () => {
    let last = "";
    let attempts = 0;
    assert.throws(() => distinctTargets(["/out/scan.pdf"], (candidate) => {
        attempts += 1;
        last = candidate;
        return false;
    }), /unique output filename/u);
    assert.equal(attempts, 9999);
    assert.equal(last, "/out/scan 9999.pdf");
});

test("combined names use the validated local timestamp and separate names use sanitized stems", () => {
    assert.equal(outputNameForCombined("20260904_070509"), "Images 2026-09-04 at 07.05.09.pdf");
    assert.equal(outputNameForSeparate({ originalName: "A:B.png" }), "A_B.pdf");
    assert.equal(outputNameForSeparate({ originalName: "holiday.JPEG" }, true), "holiday-jpeg.pdf");
    assert.throws(() => outputNameForCombined("../../elsewhere"), /YYYYMMDD_HHMMSS/u);
});

test("same-run destination conflicts get source extensions, while different destinations do not", () => {
    const source = (originalName, folder = "/out/") => ({ path: `${folder}${originalName}`, originalName, folder });
    const sources = [source("photo.jpg"), source("photo.PNG"), source("photo.jpg", "/other/")];
    assert.deepEqual(documentPlan({ mode: "separate" }, sources, "20260904_070509", { nameGroups: [0,0,1] }).map((plan) => plan.destination), ["/out/photo-jpg.pdf", "/out/photo-png.pdf", "/other/photo.pdf"]);
    assert.deepEqual(documentPlan({ mode: "separate" }, [source("photo.JPG"), source("photo.jpg")], "20260904_070509", { nameGroups: [0,0] }).map((plan) => plan.destination), ["/out/photo.pdf", "/out/photo.pdf"]);
    const repeated = [source("a.png"), source("a.jpg"), source("a.png")];
    assert.deepEqual(documentPlan({ mode: "separate" }, repeated, "unused", { nameGroups: [0, 0, 0] }).map((plan) => plan.destination),
        ["/out/a-png.pdf", "/out/a-jpg.pdf", "/out/a-png.pdf"]);
    assert.equal(documentPlan({ mode: "combined" }, sources, "20260904_070509")[0].destination, "/out/Images 2026-09-04 at 07.05.09.pdf");
    assert.deepEqual(documentPlan({ mode: "combined" }, [], "unused"), []);
});

test("Finder-style collisions preserve the extension and reject non-PDF candidates", () => {
    assert.equal(collisionPath("/a/file.pdf", 1), "/a/file.pdf");
    assert.equal(collisionPath("/a/file.pdf", 2), "/a/file 2.pdf");
    assert.equal(collisionPath("/a\nfolder/file.PDF", 9999), "/a\nfolder/file 9999.PDF");
    assert.equal(MAXIMUM_SUFFIX, 10000);
    assert.throws(() => collisionPath("/a/file.txt", 2), /Cannot generate/u);
});

test("staged paths remain in their workspace and sanitize tokens", () => {
    assert.equal(stagedPdfPath("/tmp/ws", "abc:123"), "/tmp/ws/staged-abc_123.pdf");
    for (const token of ["../escape", "a/b", "/absolute"]) { assert.equal(stagedPdfPath("/tmp/ws", token).slice("/tmp/ws/".length).includes("/"), false); }
});


test("host name equivalence determines conflicts without changing spelling or source order", () => {
    const sources = [
        {path:"/Trip/photo.jpg",folder:"/Trip/",originalName:"photo.jpg"},
        {path:"/trip/PHOTO.png",folder:"/trip/",originalName:"PHOTO.png"}
    ];
    assert.deepEqual(documentPlan({mode:"separate"},sources,"unused",{ nameGroups: [7,7] }).map((plan)=>plan.destination),["/Trip/photo-jpg.pdf","/trip/PHOTO-png.pdf"]);
    assert.deepEqual(documentPlan({mode:"separate"},sources,"unused",{ nameGroups: [7,8] }).map((plan)=>plan.destination),["/Trip/photo.pdf","/trip/PHOTO.pdf"]);
    for (const groups of [undefined,null,[],[0],Array(2),[-1,0],[0.5,0],[NaN,0],["0",0],[Number.MAX_SAFE_INTEGER+1,0]]) {
        assert.throws(()=>documentPlan({mode:"separate"},sources,"unused",{ nameGroups: groups }),/identify every source/u);
    }
});


test("one admitted image uses its name in both modes and ignores the timestamp", () => {
    const source = { path: "/out/photo.jpg", originalName: "photo.jpg", folder: "/out/" };
    for (const mode of ["combined", "separate"]) {
        assert.deepEqual(documentPlan({ mode }, [source], "unused", { nameGroups: [0] }), [{ sources: [source], destination: "/out/photo.pdf" }]);
    }
    assert.equal(documentPlan({ mode: "combined" }, [source, { ...source, path: "/out/other.jpg", originalName: "other.jpg" }], "20261113_010203")[0].destination,
        "/out/Images 2026-11-13 at 01.02.03.pdf");
});

test("numbered targets stay distinct from literals and from aliases in the destination", () => {
    const taken = new Set();
    const result = distinctTargets(["/out/Photo.pdf", "/out/photo 2.pdf", "/out/photo.pdf", "/out/photo.pdf"], (path) => {
        const key = path.toLowerCase();
        if (taken.has(key)) { return false; }
        taken.add(key);
        return true;
    });
    assert.deepEqual(result, ["/out/Photo.pdf", "/out/photo 2.pdf", "/out/photo 3.pdf", "/out/photo 4.pdf"]);
    assert.throws(() => distinctTargets(["/out/name.pdf"], () => false), /unique/u);
});
