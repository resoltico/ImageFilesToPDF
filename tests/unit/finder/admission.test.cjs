"use strict";
const { inspectModule } = require("../ports/inspect-module.cjs");

const assert = require("node:assert/strict");
const test = require("node:test");
const { collectInvocation } = require("../../../src/finder/quick-action/input.js");
const { finderSelection } = inspectModule(require.resolve("../../../src/finder/quick-action/input.js"), ["finderSelection"]);
const { collectImageFiles } = require("../ports/fake-selection.cjs");
const { createFakeApp } = require("../ports/fake-app.cjs");

/*
 * Application() is a JavaScriptCore host global, supplied here so the
 * resolution logic can be exercised directly.
 */
globalThis.applicationsAsked = [];
globalThis.Application = (name) => {
    globalThis.applicationsAsked.push(name);

    return { selection: () => globalThis.finderItems ?? [] };
};

test("what cannot be converted is reported, not dropped", async () => {
    // A silent filter turned a GIF selected alongside a photo into a report
    // that nothing had failed, so the count described the surviving subset
    // rather than what was asked for.
    const app = { unavailable: ["/a/missing.png"] };
    const { images, rejected } = (await collectImageFiles(app, [
        "/a/photo.JPG",
        "/a/notes.txt",
        "/a/missing.png"
    ]));

    assert.deepEqual(images.map((record) => record.originalName), ["photo.JPG"]);
    assert.deepEqual(rejected.map((entry) => entry.name), ["missing.png", "notes.txt"]);
    assert.match(rejected[1].reason, /not a supported format/u);
    assert.match(rejected[0].reason, /This file cannot be read. Check that it still exists and that you have access, then try again./u);
});

test("collectImageFiles keeps only supported, regular files", async () => {
    const app = { unavailable: ["/a/missing.png"] };
    const { images: records } = (await collectImageFiles(app, [
        "/a/photo.JPG",
        "/a/notes.txt",
        "/a/missing.png",
        "/a/scan.png"
    ]));

    assert.deepEqual(records.map((record) => record.path), ["/a/photo.JPG", "/a/scan.png"]);
    assert.deepEqual(records.map((record) => record.originalName), ["photo.JPG", "scan.png"]);
});

test("collectImageFiles returns them in natural order", async () => {
    const app = createFakeApp();
    const { images: records } = (await collectImageFiles(app, [
        "/a/page10.png",
        "/a/page2.png",
        "/a/page1.png"
    ]));

    assert.deepEqual(
        records.map((record) => record.originalName),
        ["page1.png", "page2.png", "page10.png"]
    );
});

test("Quick Action input falls back to the Finder selection", async () => {
    const app = createFakeApp();

    globalThis.finderItems = ["/a/fromfinder.png"];
    assert.deepEqual(
        (await collectImageFiles(app, collectInvocation(app, []).inputItems)).images.map((record) => record.path),
        ["/a/fromfinder.png"]
    );
    globalThis.finderItems = [];
});

test("finderSelection asks Finder, by name, for its selection", () => {
    // Which application is asked is the whole content of this function. A
    // stub that ignores the name would let it ask anything at all.
    globalThis.finderItems = ["/a/x.png"];
    globalThis.applicationsAsked = [];

    assert.deepEqual(finderSelection(), ["/a/x.png"]);
    assert.deepEqual(globalThis.applicationsAsked, ["Finder"]);

    globalThis.finderItems = [];
});

test("an interactive invocation defers its settings", () => {
    // Nothing is asked here: the dialogs come after the preflight and after
    // there is known to be something to convert.
    const app = createFakeApp();
    const invocation = collectInvocation(app, ["/a/1.png"], false);

    assert.equal(Object.hasOwn(invocation, "settings"), false);
    assert.equal(invocation.timestamp, "");
    assert.deepEqual(invocation.inputItems, ["/a/1.png"]);
    assert.equal(app.listPrompts.length, 0, "no dialog before the checks");
});

test("every rejection is retained for the bounded detail surface", () => {
    // A selection can be large, and a dialog listing forty reasons is not a
    // dialog anyone reads.
    const { describeRejections } = inspectModule(require.resolve("../../../src/core/run-report.js"), ["describeRejections"]);
    const many = Array.from({ length: 15 }, (ignored, index) => ({
        name: `file${index}.gif`,
        reason: "not a supported format"
    }));
    const lines = describeRejections(many).split("\n");

    assert.equal(lines[0], "Not included from your selection:");
    assert.equal(lines.length, 16, "a heading and every entry");
    assert.equal(lines.at(-1), "file14.gif: not a supported format");
});
