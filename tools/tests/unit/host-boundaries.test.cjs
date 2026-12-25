"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");

test("the source gate protects dependencies unavailable to the compiled graph", async () => {
    const { checkBoundary } = await import("../../../tools/lint/boundaries.mjs");
    assert.throws(() => checkBoundary("src/cli/entry.js", 'ObjC.import("AppKit");'), /host global/u);
    assert.throws(() => checkBoundary("src/engine/a.js", 'bridge["import"]("AppKit");'), /host global/u);
    assert.throws(() => checkBoundary("src/engine/a.js", "require(tool);"), /dynamic module specifier/u);
    assert.throws(() => checkBoundary("src/finder/a.js", "import(tool);"), /dynamic module specifier/u);
    assert.throws(() => checkBoundary("src/core/a.js", 'const load = require; load("node:fs");'), /indirect CommonJS loader/u);
    assert.throws(() => checkBoundary("src/core/a.js", 'const load = module.require.bind(module); load("node:fs");'), /indirect CommonJS loader/u);
    assert.throws(() => checkBoundary("src/core/a.js", 'require?.("node:fs");'), /indirect CommonJS loader/u);
    assert.throws(() => checkBoundary("src/core/a.js", 'process.getBuiltinModule("node:fs");'), /host global/u);
    assert.doesNotThrow(() => checkBoundary("src/finder/a.js", 'ObjC.import("AppKit");'));
    assert.doesNotThrow(() => checkBoundary("src/engine/a.js", 'module.exports = { require: require("node:fs") };'));
});
