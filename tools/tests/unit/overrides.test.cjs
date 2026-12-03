"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");

const load = () => import("../../../tools/lint/overrides.mjs");

test("exact, caret and tilde ranges are read as npm reads them", async () => {
    const { satisfies } = await load();
    assert.equal(satisfies("6.17.1", "6.15.1"), false);
    assert.equal(satisfies("6.15.1", "6.15.1"), true);
    assert.equal(satisfies("11.0.8", "~10.2.4"), false);
    assert.equal(satisfies("10.2.9", "~10.2.4"), true);
    assert.equal(satisfies("10.3.0", "~10.2.4"), false);
    assert.equal(satisfies("11.0.8", "^11.0.5"), true);
    assert.equal(satisfies("11.0.4", "^11.0.5"), false);
    assert.equal(satisfies("12.0.0", "^11.0.5"), false);
    assert.equal(satisfies("0.3.9", "^0.3.1"), true);
    assert.equal(satisfies("0.0.4", "^0.0.4"), true);
    assert.equal(satisfies("0.0.5", "^0.0.4"), false);
    assert.equal(satisfies("0.0.3", "^0.0.4"), false);
    assert.equal(satisfies("0.0.5", "~0.0.4"), true);
    assert.throws(() => satisfies("0.0.04", "^0.0.4"), /unsupported version/u);
    assert.throws(() => satisfies("1.2.3", "^01.2.3"), /unsupported version/u);
    assert.throws(() => satisfies("9007199254740993.0.0", "1.2.3"), /unsupported version/u);
    assert.equal(satisfies("0.4.0", "^0.3.1"), false);
    assert.throws(() => satisfies("1.0.0", ">=1.0.0", "node_modules/x"), /node_modules\/x: unsupported range form >=1\.0\.0/u);
});

const lock = (ranges, version = "2.0.0") => ({
    packages: {
        "": {},
        "node_modules/pkg": { version },
        ...Object.fromEntries(ranges.map(([owner, range]) => [owner, { dependencies: { pkg: range } }]))
    }
});

test("an override remains useful while any dependent can resolve a tracked affected version", async () => {
    const { overrideProblems } = await load();
    const manifest = { overrides: { pkg: "2.0.0" } };
    const documented = "The `pkg` override addresses an advisory.";
    const advisories = { pkg: [["1.0.0", "1.5.0"], ["1.9.0", "2.0.0"]] };
    const problems = (ranges, docs = documented) => overrideProblems(manifest, lock(ranges), docs, advisories);
    assert.deepEqual(problems([["node_modules/a", "^1.0.0"], ["node_modules/b", "^2.0.0"]]), []);
    assert.deepEqual(problems([["node_modules/a", "~1.5.0"], ["node_modules/b", "^2.0.0"]]),
        ["no dependent of pkg permits a tracked affected version; remove the override"]);
    assert.deepEqual(problems([["node_modules/a", "^1.8.0"]]), []);
    assert.throws(() => problems([["node_modules/a", "^1.0.0"], ["node_modules/b", ">=1.0.0"]]),
        /node_modules\/b: unsupported range/u);
    assert.deepEqual(problems([]), ["override pkg has no dependent"]);
    assert.deepEqual(problems([["node_modules/a", "^1.0.0"]], "nothing here"),
        ["override pkg is not documented in CONTRIBUTING.md"]);
    assert.deepEqual(overrideProblems(manifest, lock([["node_modules/a", "^1.0.0"]], "1.0.0"), documented, advisories),
        ["the lockfile does not resolve every pkg to the override 2.0.0"]);
    assert.deepEqual(overrideProblems({ overrides: { pkg: "1.2.3" } },
        lock([["node_modules/a", "^1.0.0"]], "1.2.3"), documented, advisories),
    ["override pkg@1.2.3 falls in a tracked affected range"]);
});
