"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const loadRules = () => import("../../../tools/lint/source-rules.mjs");
const NUL = String.fromCharCode(0);
const DEL = String.fromCharCode(127);

test("well-formed content passes", async () => {
    const { checkContent } = await loadRules();

    assert.doesNotThrow(() => checkContent("a.js", "const a = 1;\n"));
});

test("a missing final newline is rejected", async () => {
    const { checkContent } = await loadRules();

    assert.throws(
        () => checkContent("a.js", "const a = 1;"),
        /a\.js: missing final newline/u
    );
});

test("trailing whitespace is rejected", async () => {
    const { checkContent } = await loadRules();

    assert.throws(
        () => checkContent("a.js", "const a = 1; \nconst b = 2;\n"),
        /trailing whitespace/u
    );
    assert.throws(
        () => checkContent("a.js", "const a = 1;\t\n"),
        /trailing whitespace/u
    );
});

test("carriage returns are rejected", async () => {
    const { checkContent } = await loadRules();

    assert.throws(
        () => checkContent("a.js", "const a = 1;\r\n"),
        /CR characters are forbidden/u
    );
});

test("a literal control character is rejected, with its position", async () => {
    // Invisible here, corrupting when pasted into the Shortcuts editor.
    const { checkContent } = await loadRules();

    assert.throws(
        () => checkContent("a.js", `const a = "x";\nconst b = "${NUL}";\n`),
        /a\.js:2: literal control character U\+0000/u
    );
    assert.throws(
        () => checkContent("a.js", `const a = "${DEL}";\n`),
        /literal control character U\+007F/u
    );
});

test("tabs and newlines are not treated as control characters", async () => {
    const { checkContent } = await loadRules();

    assert.doesNotThrow(() => checkContent("a.js", "function f(x) {\n\tif (x) {\n\t\treturn 1;\n\t}\n}\n"));
});

test("cohesive sources have no physical line cap", async () => {
    const { checkContent } = await loadRules();
    assert.doesNotThrow(() => checkContent("a.js", "// a cohesive source\n".repeat(200)));
});

test("source is parsed in-process from the contents read from its own path", async () => {
    const { checkSourceFile } = await loadRules();
    await assert.rejects(() => checkSourceFile("src/core/paths.js", (absolute, encoding) => {
        assert.match(absolute.replaceAll("\\", "/"), /\/src\/core\/paths\.js$/u);
        assert.equal(encoding, "utf8");
        return Promise.resolve("const x = ;\n");
    }), /src\/core\/paths\.js: Unexpected token/u);
    await assert.doesNotReject(() => checkSourceFile("tools/repo.mjs", () => Promise.resolve('export const x = 1;\n')));
    await assert.rejects(() => checkSourceFile("tools/repo.cjs", () => Promise.resolve('export const x = 1;\n')),
        /sourceType: module/u);
});

test("the structural rules are applied to what was read", async () => {
    const { checkSourceFile } = await loadRules();

    await assert.rejects(
        () => checkSourceFile(
            "src/core/paths.js",
            () => Promise.resolve('const tool = "/bin/cp";\n')
        ),
        /names \/bin\/cp directly/u
    );
});

test("an ESLint directive must name its rules and give a reason", async () => {
    const { directiveProblems } = await import("../../../tools/lint/source-rules.mjs");
    const of = (...texts) => directiveProblems(texts.map((text) => ({ text })));
    assert.deepEqual(of(" eslint-disable-next-line no-bitwise -- Flags are bitmasks."), []);
    assert.deepEqual(of(" eslint-disable no-magic-numbers, no-bitwise -- Format constants."), []);
    assert.deepEqual(of(" eslint-disable no-bitwise --- Format constants -- including bitmasks."), []);
    assert.deepEqual(of(" eslint-enable no-magic-numbers"), []);
    assert.deepEqual(of(" ordinary comment about eslint-disable directives"), []);
    assert.deepEqual(of(" eslint-disable-next-line no-bitwise"), ['eslint-disable-next-line no-bitwise gives no "-- reason"']);
    assert.deepEqual(of(" eslint-disable-line no-console --"), ['eslint-disable-line no-console -- gives no "-- reason"']);
    for (const text of [" -- Everything, because.", "", " , -- Explained.", " --- Description -- Text.", " no-console, -- Explained."]) {
        assert.deepEqual(of(` eslint-disable${text}`), ["eslint-disable must name specific rules"]);
    }
});

test("a source file with a reasonless directive is refused", async () => {
    const { checkContent } = await import("../../../tools/lint/source-rules.mjs");
    assert.throws(() => checkContent("src/x.js", "// eslint-disable-next-line no-bitwise\nconst a = 1 | 2;\n"), /src\/x\.js: .*gives no "-- reason"/u);
    assert.throws(() => checkContent("tools/x.mjs", "import a from \"a\";\n/* eslint-disable */\n"), /tools\/x\.mjs: eslint-disable must name specific rules/u);
    assert.doesNotThrow(() => checkContent("README.md", "<!-- eslint-disable -->\n"));
});

test("inline rule tuning must keep one rule at error severity and give a reason", async () => {
    const { checkContent } = await loadRules();
    const tuning = 'eslint max-classes-per-file: ["error", 3]';
    for (const directive of [tuning, 'eslint no-console: "off"', 'eslint no-console: "off" -- Diagnostic.', 'eslint max-classes-per-file: ["warn", 3] -- Example.',
        `${tuning}, no-console: ["off"] -- Multiple settings.`]) {
        assert.throws(() => checkContent("src/x.js", `/* ${directive} */\n`), /must tune one named rule at error severity/u);
    }
    assert.doesNotThrow(() => checkContent("src/x.js", `/* ${tuning} -- Related errors share a file. */\n`));
});

test("inline scope declarations cannot replace configuration", async () => {
    const { checkContent } = await loadRules();
    for (const directive of ["global phantom:readonly", "globals phantom", "exported phantom"]) {
        assert.throws(() => checkContent("src/x.js", `/* ${directive} */\n`), /must be declared in the ESLint configuration/u);
    }
    assert.doesNotThrow(() => checkContent("src/x.js", "// global state belongs elsewhere\n"));
    assert.doesNotThrow(() => checkContent("src/x.js", 'const text = "/* global example */";\n'));
});
