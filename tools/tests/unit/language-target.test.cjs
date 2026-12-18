"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

/*
 * The language target keeps the artifact runnable on the oldest supported
 * macOS. ESLint cannot do this job: a late built-in is ordinary syntax
 * calling an ordinary method, so only this check stands between it and a
 * TypeError on a user's Mac.
 */
const loadTarget = () => import("../../../tools/lint/language-target.mjs");

test("code within the target passes", async () => {
    const { checkFeatures } = await loadTarget();

    assert.equal(
        checkFeatures("const a = records.slice().sort();\nObject.hasOwn(x, 'y');"),
        "ES2022, macOS 13.5+",
        "and says what it held the code to"
    );
});

test("each rejected feature is on its own line", async () => {
    // Run together, two findings read as one feature with a mangled name.
    const { checkFeatures } = await loadTarget();

    assert.throws(
        () => checkFeatures("a.union(c);\nObject.groupBy(b, c);"),
        /Object\.groupBy\( requires [^\n]+\n {2}\.union\(/u
    );
});

test("built-ins newer than the floor are rejected", async () => {
    const { checkFeatures } = await loadTarget();
    const late = [
        "Object.groupBy(items, key)",
        "Map.groupBy(items, key)",
        "Promise.withResolvers()",
        "a.union(b)",
        "a.isDisjointFrom(b)",
        "Promise.try(fn)",
        "RegExp.escape(text)",
        "structuredClone(a)"
    ];

    for (const token of late) {
        assert.throws(
            () => checkFeatures(token),
            /JavaScriptCore target/u,
            `${token} must be rejected`
        );
    }
});

test("what the floor's JavaScriptCore has is accepted", async () => {
    // Safari 16 and 16.4 added these; macOS 13.5 ships Safari 16.6.
    const { checkFeatures } = await loadTarget();
    for (const source of ["a.toSorted();", "a.with(0, 1);", "Array.fromAsync(b);", "class A { static { this.x = 1; } }"]) {
        assert.doesNotThrow(() => checkFeatures(source), source);
    }
});

test("the rejection names the version and the alternative", async () => {
    const { checkFeatures } = await loadTarget();

    assert.throws(() => checkFeatures("Object.groupBy(a, b)"), (error) => {
        assert.match(error.message, /Safari 17\.4 \/ macOS 14\.4/u);
        assert.match(error.message, /a plain reduce/u);

        return true;
    });
});

test("an emptied denylist is itself an error", async () => {
    // A check with nothing to look for passes everything, which is
    // indistinguishable from a check that works and worse than no check.
    const { findLateFeatures } = await loadTarget();

    assert.throws(
        () => findLateFeatures("const a = 1;", []),
        /no features left to reject/u
    );
    assert.doesNotThrow(() => findLateFeatures("const a = 1;"));
});

test("every listed feature names its version and an alternative", async () => {
    // The message is the whole value of the check: it has to tell the reader
    // which release introduced the feature and what to write instead.
    const { LATE_FEATURES } = await loadTarget();

    assert.ok(LATE_FEATURES.length > 0);

    for (const [token, since, instead] of LATE_FEATURES) {
        assert.ok(token.length > 0, "a token to look for");
        assert.match(since, /Safari|osascript/u, `${token} names its origin`);
        assert.ok(instead.length > 0, `${token} suggests an alternative`);
    }
});

test("each listed feature is genuinely detected", async () => {
    const { LATE_FEATURES, findLateFeatures } = await loadTarget();

    for (const [token] of LATE_FEATURES) {
        assert.equal(
            findLateFeatures(`${token.startsWith(".") ? "a" : ""}${token}b);`).length,
            1,
            `${token} must be found`
        );
    }
});

test("the artifact is what is checked, not the sources it came from", async () => {
    // A module can be within the target while the render is not: the bundler
    // is what produces the file a Mac will run.
    const { checkLanguageTarget } = await loadTarget();

    const artifact = (ui) => `const payload = { finderUI: ${JSON.stringify(ui)} };\n`;
    assert.equal(
        await checkLanguageTarget(() => artifact("const a = 1;\n")),
        "ES2022, macOS 13.5+"
    );
    await assert.rejects(
        () => checkLanguageTarget(() => artifact("Object.groupBy(a, b);\n")),
        /JavaScriptCore target/u
    );
    await assert.rejects(() => checkLanguageTarget(() => "const a = 1;"), /no embedded UI/u);
});

test("only executable Finder code is subject to the JavaScriptCore built-in target", async () => {
    const { checkLanguageTarget } = await loadTarget();
    const ui = 'const embedded = { filename: "engine-test.cjs", source: "Promise.withResolvers();" };';
    const artifact = `const payload = { finderUI: ${JSON.stringify(ui)} };`;
    await assert.doesNotReject(() => checkLanguageTarget(() => artifact));
    await assert.rejects(() => checkLanguageTarget(() => `${artifact}\nPromise.withResolvers();`), /JavaScriptCore target/u);
});

test("the built-in guard matches syntax and ignores comments and strings", async () => {
    const { checkFeatures } = await loadTarget();
    for (const code of [
        'Promise["withResolvers"]();',
        'Promise?.["withResolvers"];',
        'globalThis["Promise"]["withResolvers"]();',
        'globalThis["structuredClone"]();',
        'a["union"](b);'
    ]) {
        assert.throws(() => checkFeatures(code), /JavaScriptCore target/u, code);
    }
    assert.doesNotThrow(() => checkFeatures('const sample = "Promise.withResolvers("; // a.union(b);'));
});
