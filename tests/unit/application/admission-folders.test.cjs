"use strict";

/*
 * A selected folder means the images inside it, and the PDF lands where the
 * person pointed rather than in whichever subfolder happened to sort first.
 */

const assert = require("node:assert/strict");
const test = require("node:test");
const { collectImageFiles } = require("../ports/fake-selection.cjs");
const { createFakeApp } = require("../ports/fake-app.cjs");
const { treeOf } = require("../ports/fake-tree.cjs");

function appWith(directories) {
    const app = createFakeApp();

    app.directories = directories;

    return app;
}

test("an undecodable entry is reported without replacing a verified sibling in the selection", async () => {
    const { collectImageFiles: collect } = require("../../../src/application/admission.js");
    const directory = "/photos";
    const tree = treeOf({ [directory]: ["photo-\uFFFD.png"] });
    const result = await collect(appWith([directory]), [{ path: directory }], {
        ...tree,
        async entries(path) {
            return { ...await tree.entries(path), unrepresentable: ["0x70686f746f2dff2e706e67"] };
        }
    }, { order: "natural" });
    assert.deepEqual(result.images.map(({ path }) => path), [`${directory}/photo-\uFFFD.png`]);
    assert.deepEqual(result.rejected.map(({ code, path, name }) => [code, path, name]), [
        ["unrepresentable-name", directory, "0x70686f746f2dff2e706e67"]
    ]);
});

test("a selected folder becomes the images inside it, in folder order", async () => {
    const tree = treeOf({
        "/Trip": ["top.png", "Berlin", "Aalborg"],
        "/Trip/Aalborg": ["10.png", "2.png"],
        "/Trip/Berlin": ["1.png"]
    });
    const { images, rejected, selectedFolders } = (await collectImageFiles(
        appWith(["/Trip"]),
        ["/Trip"],
        tree
    ));

    assert.deepEqual(images.map((image) => image.path), [
        "/Trip/Aalborg/2.png",
        "/Trip/Aalborg/10.png",
        "/Trip/Berlin/1.png",
        "/Trip/top.png"
    ]);
    assert.deepEqual(rejected, []);
    assert.equal(selectedFolders, 1);
});

test("the PDF goes in the folder that was selected", async () => {
    // Not in the subfolder whose name happened to sort first, which is where
    // "beside the first image" would have put it.
    const tree = treeOf({
        "/Trip": ["Aalborg"],
        "/Trip/Aalborg": ["2.png"]
    });
    const { images } = (await collectImageFiles(appWith(["/Trip"]), ["/Trip"], tree));

    assert.deepEqual(images.map((image) => image.folder), ["/Trip/"]);
});

test("a file selected by hand still goes beside itself", async () => {
    const { images, selectedFolders } = (await collectImageFiles(
        appWith([]),
        ["/a/photo.png"],
        treeOf({})
    ));

    assert.equal(selectedFolders, 0);
    assert.deepEqual(images, [{
        path: "/a/photo.png",
        originalName: "photo.png",
        folder: "/a/"
    }]);
});

test("a folder that holds nothing to convert says so", async () => {
    // "No images selected" would be a reply to somebody who selected nothing.
    const { rejected } = (await collectImageFiles(
        appWith(["/empty"]),
        ["/empty"],
        treeOf({ "/empty": ["notes.txt"] })
    ));

    assert.deepEqual(rejected.map((entry) => `${entry.name}: ${entry.reason}`), [
        "empty: This folder contains no supported images."
    ]);
});

test("a folder and a file inside it do not convert it twice", async () => {
    const tree = treeOf({ "/Trip": ["a.png", "b.png"] });
    const { images } = (await collectImageFiles(
        appWith(["/Trip"]),
        ["/Trip/a.png", "/Trip"],
        tree
    ));

    assert.deepEqual(images.map((image) => image.path), [
        "/Trip/a.png",
        "/Trip/b.png"
    ]);
});

test("a subfolder that could not be read is named, not passed over", async () => {
    // The images elsewhere in the folder are still converted -- and the
    // report says which folder was closed, which is what lets someone go and
    // look at its permissions.
    const tree = treeOf(
        { "/Trip": ["a.png", "Locked"] },
        { "/Trip/Locked": "directory" }
    );
    const { images, rejected, selectedFolders } = (await collectImageFiles(
        appWith(["/Trip"]),
        ["/Trip"],
        tree
    ));

    assert.equal(selectedFolders, 1);
    assert.deepEqual(images.map((image) => image.path), ["/Trip/a.png"]);
    assert.deepEqual(rejected, [{
        path: "/Trip/Locked",
        name: "Locked",
        reason: "This item cannot be read (permission denied). Allow access to it and try again.", messageId: "sourcePermissionDenied", messageParams: { formats: "JPEG, PNG, HEIC, TIFF, WebP or AVIF", name: "Locked" }, code: "unreadable", stage: "selection"
    }]);
});

test("missing mandatory tree fails setup for every selection", async () => {
    const { collectImageFiles: collect } = require("../../../src/application/admission.js");
    await assert.rejects(() => collect(createFakeApp(), ["/photos", "/photos/photo.png"], null), /Required filesystem/u);
});

test("given order refuses folder operands without even enumerating their contents", async () => {
    const { collectImageFiles: collect } = require("../../../src/application/admission.js");
    const tree = { ...treeOf({ "/photos": ["a.png"] }), entries: () => assert.fail("given order enumerated a folder") };
    const selected = await collect(appWith(["/photos"]), [{ path: "/photos" }], tree, { order: "given" });
    assert.equal(selected.selectedFolders, 0);
    assert.deepEqual(selected.images, []);
    assert.deepEqual(selected.rejected.map(({ code, path }) => [code, path]), [["given-order-folder", "/photos"]]);
});

test("a repeated normalized folder is counted once and its skipped entries survive identity deduplication", async () => {
    const { collectImageFiles: collect, admittedImages } = require("../../../src/application/admission.js");
    const tree = treeOf({ "/photos": ["a.png", "notes.txt", "nested"], "/photos/nested": ["b.png"] });
    const listed = [];
    const result = await collect(appWith(["/photos"]), [{ path: "/photos" }, { path: "/photos/" }], {
        ...tree, entries(folder) { listed.push(folder); return tree.entries(folder); }
    }, { order: "natural", recursive: false });
    assert.equal(result.selectedFolders, 1);
    assert.deepEqual(listed, ["/photos"]);
    assert.deepEqual(result.skipped, [{ path: "/photos/nested", code: "recursion-disabled" }, { path: "/photos/notes.txt", code: "unsupported-format" }]);
    assert.deepEqual(result.images.map(({ path }) => path), ["/photos/a.png"]);
    const [image] = result.images;
    const original = { ...image, admission: { identity: "same" } };
    const admitted = admittedImages(result, "natural");
    admitted.add(original);
    admitted.add({ ...original, path: "/elsewhere.png" });
    const unique = admitted.finish();
    assert.deepEqual(unique.images, [original]);
    assert.deepEqual(unique.duplicates, [{ path: "/photos", admitted: "/photos", kind: "folder" },
        { path: "/elsewhere.png", admitted: "/photos/a.png", kind: "image" }]);
});

test("repeated given-order folder operands remain refusals and a given-order file still enters admission", async () => {
    const { collectImageFiles: collect } = require("../../../src/application/admission.js");
    const tree = { ...treeOf({ "/photos": ["a.png"] }), entries: () => assert.fail("given order enumerated a folder") };
    const app = { ...appWith(["/photos"]), fileKind: () => "file" };
    const result = await collect(app, [{ path: "/photos" }, { path: "/photos/" }, { path: "/a.png" }],
        tree, { order: "given" });
    assert.equal(result.selectedFolders, 0);
    assert.deepEqual(result.duplicates, []);
    assert.deepEqual(result.rejected.map(({ code }) => code), ["given-order-folder", "given-order-folder"]);
    assert.deepEqual(result.images.map(({ path }) => path), ["/a.png"]);
});


test("overlapping recursive roots report a skip for each path once", async () => {
    const { collectImageFiles: collect } = require("../../../src/application/admission.js");
    const tree = treeOf({ "/photos": ["nested"], "/photos/nested": [".private.png", "ok.png"] });
    const selection = await collect({}, [{ path: "/photos" }, { path: "/photos/nested" }], tree, { recursive: true });
    assert.deepEqual(selection.skipped, [{ path: "/photos/nested/.private.png", code: "hidden" }]);
});


test("a typed directory size refusal stays local to the oversized branch", async () => {
    const { collectImageFiles: collect } = require("../../../src/application/admission.js");
    const tree = treeOf({ "/photos": ["a-large", "b-sibling"], "/photos/a-large": ["unseen.jpg"], "/photos/b-sibling": ["seen.jpg"] });
    const oversized = "/photos/a-large";
    const selection = await collect(appWith(["/photos"]), [{ path: "/photos" }], {
        ...tree, entries: (path) => path === oversized ? { kind: "too-large", path } : tree.entries(path)
    }, { recursive: true });
    assert.deepEqual(selection.rejected.map(({ code, path }) => [code, path]), [["folder-too-large", oversized]]);
    assert.deepEqual(selection.images.map(({ path }) => path), ["/photos/b-sibling/seen.jpg"]);
});
