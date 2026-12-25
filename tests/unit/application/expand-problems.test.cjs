"use strict";

/*
 * What the walk could not look at.
 *
 * A folder it cannot read and an entry it cannot get the attributes of are
 * both things that might have been photographs. Leaving them out and
 * reporting success is how a run loses work quietly -- which it did: a folder
 * whose photographs were all in a subfolder nobody had permission to open
 * produced a PDF of whatever else was lying around and said nothing.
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

test("a subfolder that cannot be read comes back with the images", async () => {
    // Its result used to be thrown away, so a folder whose photographs were
    // all in a subfolder nobody had permission to open produced a PDF of
    // whatever else was lying around and said nothing about the rest.
    const tree = treeOf(
        { "/t": ["a.png", "locked", "sub"], "/t/sub": ["b.png"] },
        { "/t/locked": "directory" }
    );
    const outcome = (await imagesInFolder(tree, "/t", true));

    assert.deepEqual(outcome.found.map(({ path }) => path), ["/t/a.png", "/t/sub/b.png"]);
    assert.deepEqual(outcome.problems, [
        { path: "/t/locked", code: "unreadable" }
    ]);
});

test("an entry the walk cannot look at comes back too", async () => {
    // A listing can succeed while inspecting what it listed fails -- a folder
    // with read but not execute permission does exactly that -- and an item
    // nobody could look at might have been a photograph. Passing over it
    // silently is how a run loses work and reports success.
    const tree = treeOf(
        { "/t": ["a.png", "b.png", "sub"] },
        { "/t/b.png": "missing", "/t/sub": "missing" }
    );
    const outcome = (await imagesInFolder(tree, "/t", true));

    assert.deepEqual(outcome.found.map(({ path }) => path), ["/t/a.png"]);
    assert.deepEqual(outcome.problems, [
        { path: "/t/b.png", code: "unexaminable" },
        { path: "/t/sub", code: "unexaminable" }
    ]);
});

test("unexamined images do not establish an empty folder", async () => {
    const tree = treeOf({ "/t": ["locked"] }, { "/t/locked": "directory" });
    const outcome = (await imagesInFolder(tree, "/t", true));

    assert.deepEqual(outcome.problems, [
        { path: "/t/locked", code: "unreadable" }
    ]);
});

test("an observed unusable Windows name is refused while its valid sibling is kept", async () => {
    const tree = treeOf({ "/t": ["good.png"] });
    const entries = tree.entries.bind(tree);
    tree.entries = async (...args) => ({
        ...await entries(...args),
        refusedNames: [{ name: "CON.png", problem: "reserved-device-name" }]
    });
    const outcome = await imagesInFolder(tree, "/t", false);
    assert.deepEqual(outcome.found.map(({ path }) => path), ["/t/good.png"]);
    assert.deepEqual(outcome.problems, [{ path: "/t/CON.png", code: "reserved-device-name" }]);
});

test("an unusable entry in a folder with trailing separators gets a single joining separator", async () => {
    const tree = {
        entries: () => ({ names: [], refusedNames: [{ name: "CON.png", problem: "reserved-device-name" }], validate: () => null })
    };
    assert.deepEqual((await imagesInFolder(tree, "C://", false)).problems,
        [{ path: "C:/CON.png", code: "reserved-device-name" }]);
});

test("a folder held by another operation is refused as in use", async () => {
    const tree = { entries: () => ({ kind: "in-use" }) };
    assert.deepEqual(await imagesInFolder(tree, "/t", true), {
        found: [], skipped: [], problems: [{ path: "/t", code: "in-use" }]
    });
});

test("the folder that was selected is reported as itself, once", async () => {
    // Unreadable at the root is the folder the user chose, not something
    // unreadable inside it.
    const outcome = (await imagesInFolder(treeOf({}), "/nope", true));

    assert.equal(outcome.problems[0].code, "unreadable");
    assert.deepEqual(outcome.problems, [{ path: "/nope", code: "unreadable" }]);
});


test("failed child traversal cannot establish an empty parent folder",async ()=>{
    const tree=treeOf({"/t":["child"],"/t/child":null},{"/t/child":"directory"});
    const result=(await imagesInFolder(tree,"/t",true));
    assert.deepEqual(result.problems,[{path:"/t/child",code:"unreadable"}]);
});

test("all unknown file identities are refused without claiming known-empty",async ()=>{
    const tree=treeOf({"/t":["first.png","second.png"]},{},{"/t/first.png":"","/t/second.png":""});
    const result=(await imagesInFolder(tree,"/t",true));
    assert.deepEqual(result,{found:[],skipped:[],problems:[{path:"/t/first.png",code:"unexaminable"},{path:"/t/second.png",code:"unexaminable"}]});
});

test("a directory's listing attributes distinguish unexamined entries from hidden, linked and package entries", async () => {
    const kinds = {
        "/t/denied.png": { kind: "unreadable" },
        "/t/unknown.png": { kind: "unexaminable" },
        "/t/hidden.png": { kind: "file", identity: "hidden-id", hidden: true },
        "/t/project": { kind: "package" },
        "/t/link": { kind: "link" }
    };
    const tree = {
        entries: () => ({ names: Object.keys(kinds).map((name) => name.slice(3)), validate: () => null, inspect: (name) => kinds[`/t/${name}`] }),
        standardize: (value) => value
    };
    assert.deepEqual((await imagesInFolder(tree, "/t", true)), {
        found: [], skipped: [{ path: "/t/hidden.png", code: "hidden" }, { path: "/t/link", code: "link" }, { path: "/t/project", code: "package" }], problems: [
            { path: "/t/denied.png", code: "unreadable" },
            { path: "/t/unknown.png", code: "unexaminable" }
        ]
    });
});

test("descent carries the discovered entry and distinguishes hiding from replacement", async () => {
    const tree = treeOf({ "/t": ["changed", "hidden"], "/t/changed": [], "/t/hidden": [] });
    const entries = tree.entries.bind(tree);
    tree.entries = (path, discovered, explicit) => {
        if (explicit) { return entries(path); }
        assert.equal(discovered.identity, path);
        return { kind: path.endsWith("hidden") ? "hidden" : "changed", path };
    };
    assert.deepEqual(await imagesInFolder(tree, "/t", true), {
        found: [],
        skipped: [{ path: "/t/hidden", code: "hidden" }],
        problems: [{ path: "/t/changed", code: "folder-changed" }]
    });
    tree.entries = (path, discovered, explicit) => explicit ? entries(path) : { kind: "hidden" };
    assert.deepEqual((await imagesInFolder(tree, "/t", true)).problems, [{ path: "/t", code: "empty-folder" }]);
});

test("Stop during descent retains earlier skips without a change or empty-folder refusal", async () => {
    const { UserCanceled } = require("../../../src/core/errors.js");
    const tree = treeOf({ "/t": [".hidden.png", "nested"], "/t/nested": [] });
    const entries = tree.entries.bind(tree);
    tree.entries = (path, discovered, explicit) => {
        if (!explicit) { throw new UserCanceled(); }
        return entries(path);
    };
    const skipped = [];
    await assert.rejects(() => expand(tree, { path: "/t" }, true, {
        skip: (path, code) => skipped.push({ path, code }),
        refuse: () => assert.fail("Stop does not establish a refusal.")
    }), UserCanceled);
    assert.deepEqual(skipped, [{ path: "/t/.hidden.png", code: "hidden" }]);
});

test("the walk keeps known evidence when a listing loses its folder before the next child", async () => {
    const tree = treeOf({ "/t": [".early.png", ".raced.png", "folder.png", "later.png"] });
    const entries = tree.entries.bind(tree);
    const root = { path: "/t", identity: "selected-id", version: "selected-version" };
    tree.entries = (path, expected, explicit) => {
        assert.equal(path, root.path);
        assert.equal(expected, root);
        assert.equal(explicit, true);
        const listing = entries(path);
        return { ...listing, inspect(name) {
            if (name === "later.png") { assert.fail("An invalidated listing was still consumed."); }
            if (name === "folder.png") { return { folder: "changed" }; }
            return name === ".raced.png" ? { kind: "changed" } : listing.inspect(name);
        } };
    };
    const evidence = { skipped: [], refused: [] };
    const found = await expand(tree, root, true, {
        skip: (path, code) => evidence.skipped.push({ path, code }),
        refuse: (path, code) => evidence.refused.push({ path, code })
    });
    assert.deepEqual(found, []);
    assert.deepEqual(evidence, {
        skipped: [{ path: "/t/.early.png", code: "hidden" }],
        refused: [{ path: "/t/.raced.png", code: "unexaminable" }, { path: "/t", code: "folder-changed" }]
    });
});

test("discarding a hidden branch keeps the refusals observed there before it changed", async () => {
    const parent = "/t/parent";
    const nested = "/t/parent/nested";
    const tree = treeOf({ "/t": ["parent", "safe.png"], [parent]: ["locked.png", "nested"], [nested]: ["tentative.png"] },
        { [`${parent}/locked.png`]: "unreadable" });
    const entries = tree.entries.bind(tree);
    tree.entries = (path, expected, explicit) => {
        if (path === nested) {
            assert.equal(expected.parent.path, parent);
            assert.equal(explicit, false);
            return { kind: "hidden", path: parent };
        }
        return entries(path);
    };
    const outcome = await imagesInFolder(tree, "/t", true);
    assert.deepEqual(outcome.found.map(({ path }) => path), ["/t/safe.png"]);
    assert.deepEqual(outcome.skipped, [{ path: parent, code: "hidden" }]);
    assert.deepEqual(outcome.problems, [{ path: `${parent}/locked.png`, code: "unreadable" }]);
});

test("a listing invalidated before consumption contributes no observations from its names", async () => {
    const tree = treeOf({ "/t": ["child"] });
    const entries = tree.entries.bind(tree);
    tree.entries = (folder, expected, explicit) => folder === "/t" ? entries(folder, expected, explicit) : {
        names: [".unexamined.png"],
        validate: () => ({ kind: "changed", path: "/t/child" }),
        inspect: () => assert.fail("An invalidated listing was consumed.")
    };
    tree.inspect = () => ({ kind: "directory", identity: "/t/child" });
    assert.deepEqual(await imagesInFolder(tree, "/t", true), {
        found: [], skipped: [], problems: [{ path: "/t/child", code: "folder-changed" }]
    });
});
