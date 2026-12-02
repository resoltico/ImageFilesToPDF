"use strict";

/*
 * A selected folder means "convert the images in here", not "convert
 * everything in here". What is discovered inside is taken when it is a
 * supported image and passed over otherwise; what was selected by hand is
 * reported when it cannot be converted, because it was asked for.
 */

const assert = require("node:assert/strict");
const test = require("node:test");
const { imagesInFolder: expand } = require("../../../src/application/expand.js");
const { treeOf } = require("../ports/fake-tree.cjs");

async function imagesInFolder(tree, folder, recursive) {
    const problems = [], skipped = [];
    const found = await expand(tree, { path: folder }, recursive, {
        skip: (path, code) => skipped.push({ path, code }),
        refuse: (path, code) => problems.push({ path, code })
    });
    return { found, skipped, problems };
}

test("images are found through every subfolder, in one list", async () => {
    const tree = treeOf({
        "/t": ["a.png", "sub"],
        "/t/sub": ["b.jpg", "deep"],
        "/t/sub/deep": ["c.jpeg"]
    });

    assert.deepEqual((await imagesInFolder(tree, "/t", true)).found.map(({ path }) => path), [
        "/t/a.png",
        "/t/sub/b.jpg",
        "/t/sub/deep/c.jpeg"
    ]);
});

test("what nobody asked for is passed over without a word", async () => {
    // A folder of documents would otherwise report a rejection for each one.
    const tree = treeOf(
        { "/t": ["a.png", "notes.txt", "clip.gif", ".hidden.png", "Photos.app", "link"] },
        { "/t/Photos.app": "package", "/t/link": "link" }
    );

    assert.deepEqual((await imagesInFolder(tree, "/t", true)).found.map(({ path }) => path), ["/t/a.png"]);
});

test("a link with an image's name is still a link", async () => {
    // Taking it would mean following it, which is how a walk leaves the
    // folder it was given and how it finds the same file twice.
    const tree = treeOf(
        { "/t": ["photo.png"] },
        { "/t/photo.png": "link" }
    );

    assert.equal(
        (await imagesInFolder(tree, "/t", true)).problems[0].code,
        "empty-folder"
    );
});

test("a link is not followed, however it is reached", async () => {
    // Following one is how a walk leaves the folder it was given, and how it
    // finds the same file twice.
    const tree = treeOf(
        { "/t": ["elsewhere"], "/elsewhere": ["a.png"] },
        { "/t/elsewhere": "link" }
    );

    assert.equal((await imagesInFolder(tree, "/t", true)).problems[0].code, "empty-folder");
});

test("a folder that cannot be read says so", async () => {
    const tree = treeOf({ "/t": ["locked"] }, { "/t/locked": "directory" });

    assert.equal((await imagesInFolder(tree, "/nope", true)).problems[0].code, "unreadable");
});

test("a folder holding nothing to convert says that, not nothing", async () => {
    // The user selected it. "No images selected" would be a reply to somebody
    // who selected nothing.
    const tree = treeOf({ "/t": ["notes.txt"] });

    assert.equal(
        (await imagesInFolder(tree, "/t", true)).problems[0].code,
        "empty-folder"
    );
});

test("visible special files are reported before extension filtering while hidden entries and links stay excluded", async () => {
    const tree = treeOf({ "/t": ["a.png", "pipe.png", "device", ".hidden.png", "alias.png"] },
        { "/t/pipe.png": "other", "/t/device": "other", "/t/.hidden.png": "other", "/t/alias.png": "link" });
    const result = (await imagesInFolder(tree, "/t", true));
    assert.deepEqual(result.found.map(({ path }) => path), ["/t/a.png"]);
    assert.deepEqual(result.problems, [{ path: "/t/device", code: "special-file" }, { path: "/t/pipe.png", code: "special-file" }]);
    assert.deepEqual(result.skipped, [{ path: "/t/.hidden.png", code: "hidden" }, { path: "/t/alias.png", code: "link" }]);

});
