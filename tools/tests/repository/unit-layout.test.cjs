"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { readdirSync, readFileSync } = require("node:fs");
const root = path.resolve(__dirname, "../../..");

// A test of an adapter may use inner-layer values as fixtures. The outermost
// production layer it imports owns the test, including mixed-layer contracts.
const LAYERS = ["core", "finder-wire", "backend", "application", "finder", "engine", "cli", "serve"];

function testedLayer(source, file, { moduleSpecifier, parseScript, syntaxNodes }) {
    const layers = [];
    for (const node of syntaxNodes(parseScript(source, "latest", "module"))) {
        const specifier = moduleSpecifier(node);
        if (specifier?.type === "Literal" && typeof specifier.value === "string" && specifier.value.startsWith(".")) {
            layers.push(path.relative(path.join(root, "src"),
                path.resolve(path.dirname(file), specifier.value)).split(path.sep)[0]);
        }
    }
    return LAYERS.findLast((layer) => layers.includes(layer));
}

test("unit tests belong to the outermost production layer they import", async () => {
    const syntax = await import("../../../tools/javascript.mjs");
    const unit = path.join(root, "tests/unit");
    const misplaced = readdirSync(unit, { recursive: true }).filter((file) => file.endsWith(".test.cjs"))
        .filter((file) => {
            const absolute = path.join(unit, file);
            const layer = testedLayer(readFileSync(absolute, "utf8"), absolute, syntax);
            return layer && file.split(path.sep)[0] !== layer;
        });
    assert.deepEqual(misplaced, []);
});

test("test placement recognizes mixed contracts and misplaced adapters", async () => {
    const syntax = await import("../../../tools/javascript.mjs");
    const file = path.join(root, "tests/unit/core/example.test.cjs");
    const layer = (source) => testedLayer(source, file, syntax);
    assert.equal(layer('require("../../../src/core/settings.js")'), "core");
    assert.equal(layer('require("../../../src/core/settings.js"); require("../../../src/finder-wire/protocol.js")'), "finder-wire");
    assert.equal(layer('require("../../../src/finder-wire/protocol.js"); require("../../../src/serve/stdio.js")'), "serve");
    assert.equal(layer('require("../../../src/core/settings.js"); require("../../../src/finder/input.js")'), "finder");
    assert.equal(layer('require("../../../src/backend/commands.js"); require("../../../src/core/settings.js")'), "backend");
    assert.equal(layer('require("../../../src/application/workflow.js"); require("../../../src/backend/commands.js")'), "application");
    assert.equal(layer('require("../../../src/core/settings.js"); await import("../../../src/finder/input.js")'), "finder");
    assert.equal(layer("import ( '../../../src/backend/commands.js' )"), "backend");
    assert.equal(layer('require("../../../src/core/errors.js"); require.resolve("../../../src/finder/main.js")'), "finder");
    assert.equal(layer('import "../../../src/cli/cli.js"'), "cli");
    assert.equal(layer('module["require"]("../../../src/engine/paths.js")'), "engine");
    assert.equal(layer('/* require("../../../src/finder/input.js") */ require("../../../tools/build.mjs")'), undefined);
});

test("the coverage scope rejects an undeclared pure adapter module", async () => {
    const { checkPureModules } = await import("../../../tools/pure-modules.mjs");
    const pure = "src/cli/pure.js";
    const undeclared = "src/engine/undeclared.js";
    const native = "src/serve/native.js";
    const sources = new Map([[pure, "module.exports = 1;"], [undeclared, "module.exports = 2;"],
        [native, 'module.exports = require("node:fs");']]);
    assert.throws(() => checkPureModules(sources, [pure]), /Unlisted pure modules: src\/engine\/undeclared\.js/u);
    assert.doesNotThrow(() => checkPureModules(sources, [pure, undeclared]));
    assert.throws(() => checkPureModules(sources, [pure, undeclared, native]), /require native I\/O/u);
});

test("purity checks parsed dependencies rather than their spelling or nearby comments", async () => {
    const { checkPureModules } = await import("../../../tools/pure-modules.mjs");
    const adapter = "src/engine/example.js";
    for (const source of [
        "require ( 'node:fs' );", 'require(`node:fs`);', 'import("node:fs");', 'import fs from "node:fs";',
        'export * from "node:fs";', 'module["require"]("node:fs");', 'require(dependency);', "require();"
    ]) {
        assert.throws(() => checkPureModules(new Map([[adapter, source]]), [adapter]), /require native I\/O/u, source);
    }
    for (const source of [
        "require ( 'node:path' );", 'import("node:zlib");', '/* require("node:fs") */ module.exports = 1;'
    ]) {
        assert.doesNotThrow(() => checkPureModules(new Map([[adapter, source]]), [adapter]), source);
    }
});
