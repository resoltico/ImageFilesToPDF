"use strict";

/*
 * One selection is one thing, whatever it was called and whatever order it
 * arrived in. A folder selected alongside a photo inside it used to convert
 * that photo twice, and selecting them the other way round made the folder
 * report that it held nothing to convert -- the same selection, two answers,
 * decided by the order Finder happened to hand it over.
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

async function collect(selection, tree) {
    return (await collectImageFiles(appWith(["/Trip"]), selection, tree));
}

test("two spellings of one file are one photograph", async () => {
    // A Mac is case-insensitive as formatted, so /Trip/A.png and /Trip/a.png
    // are one file -- measured: the same volume and the same file number.
    // Comparing the spellings put it in the PDF twice.
    const tree = treeOf(
        { "/Trip": ["A.png"] },
        {},
        { "/Trip/A.png": "16777232:99", "/Trip/a.png": "16777232:99" }
    );

    for (const selection of [
        ["/Trip", "/Trip/a.png"],
        ["/Trip/a.png", "/Trip"],
        ["/Trip/A.png", "/Trip/a.png"]
    ]) {
        const { images, rejected } = (await collectImageFiles(
            appWith(["/Trip"]),
            selection,
            tree
        ));

        assert.equal(images.length, 1, selection.join(" then "));
        // The name it is stored under: a folder is walked before any
        // explicit request, and its own listing gives the real spelling.
        assert.equal(
            images[0].path,
            "/Trip/A.png",
            `for ${selection.join(" then ")}`
        );
        assert.deepEqual(rejected, []);
    }
});

test("the same folder under two names is one folder", async () => {
    // A trailing separator, or the path Finder gives against the one a
    // Shortcut passes. Standardizing is what makes them the same selection.
    const tree = treeOf({ "/Trip": ["a.png"] });
    const { images } = (await collect(["/Trip", "/Trip/"], tree));

    assert.deepEqual(images.map((image) => image.path), ["/Trip/a.png"]);
});

test("what a selected path is, is asked once", async () => {
    // Asking the tree is asking Foundation, and the same folder handed over
    // twice is one selection: it is settled once and not asked again.
    const asked = [];
    const tree = {
        entries(path) { return path === "/Trip" ? { names: ["a.png"], validate: () => null, inspect: (name) => this.inspect(`/Trip/${name}`) } : { kind: "unreadable" }; },
        inspect: (path) => {
            asked.push(path);

            return {
                kind: path === "/Trip" ? "directory" : "file",
                identity: path
            };
        },
        standardize: (path) => path.replace(/\/+$/u, "")
    };

    (await collect(["/Trip", "/Trip/", "/Trip"], tree));

    // The walk asks about what it finds inside; the selection itself is
    // classified once, however many times it was handed over.
    assert.deepEqual(asked.filter((path) => path === "/Trip"), ["/Trip"]);
});

test("a folder inside a selected folder is not reported as empty", async () => {
    // Everything in it is already in the run by the time it is walked, which
    // is not the same as it holding nothing -- and the images belong to the
    // outermost folder that was selected, whichever order they arrived in.
    const tree = treeOf({ "/Trip": ["Berlin"], "/Trip/Berlin": ["1.png"] });

    for (const selection of [
        ["/Trip", "/Trip/Berlin"],
        ["/Trip/Berlin", "/Trip"]
    ]) {
        const { images, rejected } = (await collectImageFiles(
            appWith(["/Trip", "/Trip/Berlin"]),
            selection,
            tree
        ));

        assert.deepEqual(images.map((image) => image.path), ["/Trip/Berlin/1.png"]);
        assert.deepEqual(images.map((image) => image.folder), ["/Trip/"],
            `the outermost selection owns it, for ${selection.join(" then ")}`);
        assert.deepEqual(rejected, []);
    }
});

test("a folder beside one whose name it starts with is still its own folder", async () => {
    // /Trip-2024 is not inside /Trip. Comparing the names without the
    // separator would swallow it.
    const tree = treeOf({ "/Trip": ["a.png"], "/Trip-2024": ["b.png"] });
    const { images } = (await collectImageFiles(
        appWith(["/Trip", "/Trip-2024"]),
        ["/Trip", "/Trip-2024"],
        tree
    ));

    assert.deepEqual(images.map((image) => image.path).sort(), [
        "/Trip-2024/b.png",
        "/Trip/a.png"
    ]);
});

test("missing mandatory tree fails setup for every selection", async () => {
    const { collectImageFiles: nativeCollect } = require("../../../src/application/admission.js");
    await assert.rejects(() => nativeCollect(createFakeApp(), ["/photos", "/photos/photo.png"], null), /Required filesystem/u);
});

test("folder identity applies only to directories with a measured identity in automatic order", async () => {
    const { selectedItems } = require("../../../src/application/selection.js");
    const facts = {
        "/replaced.png": { kind: "file", identity: "shared" },
        "/a": { kind: "directory", identity: "shared" },
        "/b": { kind: "directory", identity: "shared" },
        "/c": { kind: "directory", identity: "shared" },
        "/unknown1": { kind: "directory" },
        "/unknown2": { kind: "directory" }
    };
    const tree = { standardize: (path) => path, inspect: (path) => facts[path] };
    const items = Object.keys(facts).map((path) => ({ path }));
    const rejected = [];
    const duplicates = [];
    const natural = await selectedItems(tree, items, { rejected, duplicates, order: "natural" });
    assert.deepEqual(natural.map(({ path }) => path), ["/a", "/unknown1", "/unknown2", "/replaced.png"]);
    assert.deepEqual(duplicates, [
        { path: "/b", admitted: "/a", kind: "folder" },
        { path: "/c", admitted: "/a", kind: "folder" }
    ]);
    const given = await selectedItems(tree, items, { rejected, duplicates: [], order: "given" });
    assert.deepEqual(given.map(({ path }) => path), Object.keys(facts));
});

test("preclassified refusals and explicitly named containers keep their selection meaning", async () => {
    const { selectedItems } = require("../../../src/application/selection.js");
    const refusal = { code: "unreadable" };
    const rejected = [];
    const tree = { standardize: (path) => path, inspect: (path) => ({ kind: path === "/bundle/" ? "package" : "file" }) };
    const roots = await selectedItems(tree, [{ refusal }, { path: "/bundle/" }, { path: "/photo.png/" }],
        { rejected, duplicates: [], order: "given" });
    assert.deepEqual(roots.map(({ path }) => path), ["/bundle/"]);
    assert.equal(rejected[0], refusal);
    assert.equal(rejected[1].code, "not-a-folder");
});

test("selection orders verified ancestors before children even when aliases sort the other way", async () => {
    const { selectedItems } = require("../../../src/application/selection.js");
    const facts = {
        "/lower": { kind: "directory", identity: "outer", version: "v1" },
        "/UPPER/Inner": { kind: "directory", identity: "inner", version: "v2",
            ancestors: [{ identity: "unselected", version: "v0" }, { identity: "outer", version: "v1" }] }
    };
    const seen = [];
    const tree = { standardize: (path) => path, inspect(path, withAncestors) { seen.push(withAncestors); return facts[path]; } };
    const order = async (paths, mode = "natural") => {
        const roots = await selectedItems(tree, paths.map((path) => ({ path })), { rejected: [], duplicates: [], order: mode });
        return roots.map((root) => root.path);
    };
    const inputs = ["/UPPER/Inner", "/lower"];
    assert.deepEqual(await order(inputs), [...inputs].reverse());
    assert.deepEqual(await order([...inputs].reverse()), [...inputs].reverse());
    assert.deepEqual(await order(inputs, "given"), inputs);
    assert.deepEqual(seen, [true, true, true, true, false, false]);
    facts["/lower"].version = "replacement";
    assert.deepEqual(await order(inputs), inputs);
});
