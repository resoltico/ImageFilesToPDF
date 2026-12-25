"use strict";

/*
 * The coverage rule: every file in scope loaded, every line, branch and
 * function run. The unit gate judges Node's lcov; the native gate judges raw
 * V8 coverage from many processes, which these tests produce for real.
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");

const load = () => import("../../../tools/coverage.mjs");
const HOOK = path.join(__dirname, "../../native-coverage-hook.mjs");
const ROOT = path.resolve("/checkout");

function lcov(file, { lines = [], branches = [], functions = [] }) {
    return [
        `SF:${file}`,
        ...functions.map(([line, name]) => `FN:${line},${name}`),
        ...functions.map(([, name, hits]) => `FNDA:${hits},${name}`),
        `FNF:${functions.length}`,
        `FNH:${functions.filter(([, , hits]) => hits > 0).length}`,
        ...branches.map(([line, block, hits]) => `BRDA:${line},${block},0,${hits}`),
        `BRF:${branches.length}`,
        `BRH:${branches.filter(([, , hits]) => hits > 0).length}`,
        ...lines.map(([line, hits]) => `DA:${line},${hits}`),
        `LF:${lines.length}`,
        `LH:${lines.filter(([, hits]) => hits > 0).length}`,
        "end_of_record"
    ].join("\n");
}

test("a wholly covered lcov scope has no gaps", async () => {
    const { lcovGaps } = await load();
    const record = lcov("src/a.js", { lines: [[1, 1], [2, 3]], branches: [[2, 0, 1], [2, 1, 2]], functions: [[1, "a", 1]] });
    assert.deepEqual(lcovGaps(record, ROOT, ["src/a.js"]), []);
});

test("an unloaded file, and a line, branch and function short of coverage, are each named", async () => {
    const { lcovGaps } = await load();
    const record = lcov("src/a.js", {
        lines: [[1, 1], [5, 0]], branches: [[3, 0, 1], [3, 1, 0], [4, 2, "-"]], functions: [[2, "helper, with comma", 0]]
    });
    assert.deepEqual(lcovGaps(`${record}\r\n`, ROOT, ["src/b.js", "src/a.js"]), [
        "src/a.js:2: function helper, with comma never called",
        "src/a.js:3: branch not taken",
        "src/a.js:4: branch not taken",
        "src/a.js:5: line not run",
        "src/b.js: never loaded by a test"
    ]);
    assert.deepEqual(lcovGaps(lcov("tests/helper.cjs", { lines: [[1, 0]] }), ROOT, []), [], "files outside the scope do not count");
});

test("an incomplete, duplicated or inconsistent record cannot qualify a file", async () => {
    const { lcovGaps } = await load();
    const file = "src/a.js";
    const record = lcov(file, { lines: [[1, 1], [2, 0]], branches: [[2, 0, 1]], functions: [[1, "run", 1]] });
    assert.throws(() => lcovGaps(`SF:${file}\n`, ROOT, [file]), /Incomplete unit coverage record/u);
    assert.throws(() => lcovGaps(`${record}\n${lcov(path.resolve(ROOT, file), { lines: [[1, 1]] })}`, ROOT, [file]),
        /Duplicate unit coverage record/u);
    for (const truncated of [record.replace("DA:2,0\n", ""), record.replace("BRDA:2,0,0,1\n", ""),
        record.replace("FNDA:1,run\n", ""), record.replace("LH:1", "LH:2")]) {
        assert.throws(() => lcovGaps(truncated, ROOT, [file]), /Incomplete or inconsistent unit coverage record/u);
    }
    assert.throws(() => lcovGaps(lcov(file, {}), ROOT, [file]), /Incomplete or inconsistent unit coverage record/u);
});

test("same-named functions retain their separate lines and hit counts", async () => {
    const { lcovGaps } = await load();
    const file = "src/a.js";
    const record = lcov(file, { lines: [[1, 1], [2, 1]], functions: [[1, "run", 0], [2, "run", 1]] });
    assert.deepEqual(lcovGaps(record, ROOT, [file]), [`${file}:1: function run never called`]);
});

// A module, run by real Node processes with the given arguments; each leaves raw V8 coverage.
const SOURCE = [
    "\"use strict\";",
    "function pick(flag) {",
    "    if (flag === \"a\" || flag === \"b\") { return 1; }",
    "    return 2;",
    "}",
    "",
    "function never() { return 0; }",
    "pick(process.argv[2]);",
    "module.exports = { never };",
    ""
].join("\n");

function recorded(runs, source = SOURCE, instrument = true) {
    const outer = fs.mkdtempSync(path.join(os.tmpdir(), "iftp-coverage-test-"));
    const folder = path.join(outer, "checkout");
    const coverage = path.join(outer, "v8");
    fs.mkdirSync(path.join(folder, "src"), { recursive: true });
    fs.writeFileSync(path.join(folder, "src", "pick.js"), source);
    fs.writeFileSync(path.join(outer, "outside.js"), "\"use strict\";\n");
    for (const flag of runs) {
        const options = ["--require", HOOK];
        const env = { ...process.env, NODE_V8_COVERAGE: coverage, IFTP_COVERAGE_INSTRUMENT: instrument ? "1" : "0", IFTP_COVERAGE_ROOT: folder, IFTP_COVERAGE_FILES: '["src/pick.js"]' };
        const result = spawnSync(process.execPath, [...options, path.join(folder, "src", "pick.js"), flag], { env });
        assert.equal(result.stderr.toString(), "");
        assert.equal(result.status, 0);
    }
    spawnSync(process.execPath, [path.join(outer, "outside.js")], { env: { ...process.env, NODE_V8_COVERAGE: coverage } });
    return { outer, folder, coverage };
}

async function gapsAfter(...groups) {
    const { readV8Coverage, nativeGaps } = await load();
    const machines = groups.map((runs) => {
        const { outer, folder, coverage } = recorded(runs);
        const record = readV8Coverage(coverage, folder);
        fs.rmSync(outer, { recursive: true });
        return record;
    });
    return { machines, gaps: nativeGaps(machines, ["src/pick.js"], () => SOURCE) };
}

test("raw V8 coverage names the branch, line and function that never ran", async () => {
    const { machines, gaps } = await gapsAfter(["a"]);
    assert.deepEqual([...machines[0].keys()], ["src/pick.js"], "only files inside the checkout are read");
    assert.deepEqual(gaps, [
        // The right side of ||, and what follows the if, which V8 begins where the if ends.
        "src/pick.js:3: branch not taken",
        "src/pick.js:3: branch not taken",
        "src/pick.js:3: source branch entry not run",
        "src/pick.js:3: decision outcome false not observed",
        "src/pick.js:3: decision outcome false not observed",
        "src/pick.js:4: line not run",
        "src/pick.js:7: line not run",
        "src/pick.js:7: function never never called"
    ]);
});

test("what ran on any machine ran, though a process that took a branch need not report it", async () => {
    // "a" leaves the right side of || at zero; "b" runs it at its parent's count, which V8 does not report.
    const { gaps } = await gapsAfter(["a"], ["b", "c"]);
    assert.deepEqual(gaps, ["src/pick.js:7: line not run", "src/pick.js:7: function never never called"]);
});

test("the raw range between an always-throwing catch and its finally is not a branch", async (context) => {
    const source = `
"use strict";
let closed = 0;
async function read(fail) {
    try {
        await Promise.resolve();
        if (fail) { throw new Error("read"); }
        return 1;
    } catch (error) {
        throw error;
    } finally { closed += 1; }
}
Promise.allSettled([read(false), read(true)]).then(() => { require("node:assert/strict").equal(closed, 2); });
`;
    const { readV8Coverage, nativeGaps } = await load();
    const { outer, folder, coverage } = recorded([""], source);
    context.after(() => fs.rmSync(outer, { recursive: true }));
    assert.deepEqual(nativeGaps([readV8Coverage(coverage, folder)], ["src/pick.js"], () => source), []);
});

test("a file in scope that no process loaded is named", async () => {
    const { nativeGaps } = await load();
    assert.deepEqual(nativeGaps([new Map()], ["src/pick.js"], () => SOURCE), ["src/pick.js: never loaded by a test"]);
});

test("the native gate rejects a real offset-zero uncalled function on an executed line", async (context) => {
    const { readV8Coverage, nativeGaps } = await load();
    for (const called of [false, true]) {
        const source = `function skipped() {} function called() {} called(); ${called ? "skipped();" : ""}\n`;
        const { outer, folder, coverage } = recorded([""], source);
        context.after(() => fs.rmSync(outer, { recursive: true }));
        const records = readV8Coverage(coverage, folder);
        assert.deepEqual(records.get("src/pick.js").functions[0], [0, "skipped"]);
        assert.deepEqual(nativeGaps([records], ["src/pick.js", "src/missing.js"], () => source),
            ["src/missing.js: never loaded by a test", ...(called ? [] : ["src/pick.js:1: function skipped never called"])]);
    }
});

test("an implicit alternate requires actual false-path evidence from raw Node V8", async (context) => {
    const { readV8Coverage, nativeGaps } = await load();
    const source = "let seen = 0; function hit(flag) { if (flag) { seen++; } } hit(process.argv[2] === 'yes');";
    const gaps = (runs, instrument = true) => {
        const { outer, folder, coverage } = recorded(runs, source, instrument);
        context.after(() => fs.rmSync(outer, { recursive: true }));
        return nativeGaps([readV8Coverage(coverage, folder)], ["src/pick.js"], () => source);
    };
    assert.deepEqual(gaps(["yes"]), ["src/pick.js:1: decision outcome false not observed"]);
    assert.deepEqual(gaps(["yes", "no"]), []);
    assert.deepEqual(gaps(["yes", "no"], false), [
        "src/pick.js:1: decision outcome false not observed", "src/pick.js:1: decision outcome true not observed"
    ]);
});

test("coverage from a fixture's altered source copy cannot stand in for the candidate", async (context) => {
    const { readV8Coverage, nativeGaps } = await load();
    const source = "module.exports = () => true;\n";
    const { outer, folder, coverage } = recorded([], source);
    context.after(() => fs.rmSync(outer, { recursive: true }));
    const file = path.join(folder, "src", "pick.js");
    const result = spawnSync(process.execPath, ["-e", 'const Module = require("node:module"); const file = process.argv[1]; const held = new Module(file); held._compile(require("node:fs").readFileSync(file, "utf8") + "\\nmodule.exports();", file);', file],
        { env: { ...process.env, NODE_V8_COVERAGE: coverage } });
    assert.equal(result.status, 0);
    const record = readV8Coverage(coverage, folder);
    assert.deepEqual(nativeGaps([record], ["src/pick.js"], () => source), ["src/pick.js: never loaded by a test"]);
});

test("the native hook preserves short-circuit values and observes the nullish decision separately", async (context) => {
    const { readV8Coverage, nativeGaps } = await load();
    const source = `
const assert = require("node:assert/strict");
let calls = 0;
const fallback = () => { calls++; return 17; };
const value = JSON.parse(process.argv[2]);
const result = value ?? fallback();
const expected = value === null ? [17, 1] : [0, 0];
assert.deepEqual([result, calls], expected);
`;
    const gaps = (runs) => {
        const { outer, folder, coverage } = recorded(runs, source);
        context.after(() => fs.rmSync(outer, { recursive: true }));
        return nativeGaps([readV8Coverage(coverage, folder)], ["src/pick.js"], () => source);
    };
    assert.deepEqual(gaps(["0"]).filter((gap) => gap.includes("nullish")), ["src/pick.js:6: decision outcome nullish not observed"]);
    assert.deepEqual(gaps(["0", "null"]), []);
});

test("same-length in-memory source cannot supply the missing outcome at the original URL", async (context) => {
    const { readV8Coverage, nativeGaps } = await load();
    const source = "let seen = 0; function hit(flag) { if (flag) { seen++; } } hit(true);";
    const { outer, folder, coverage } = recorded([""], source);
    context.after(() => fs.rmSync(outer, { recursive: true }));
    const entry = path.join(folder, "src", "pick.js");
    const loader = `
      const { registerHooks } = require("node:module");
      registerHooks({ load(url, context, next) {
          const loaded = next(url, context);
          return url.endsWith("/pick.js") ? { ...loaded, source: String(loaded.source).replace("hit(true)", "hit(null)") } : loaded;
      } });
      require(process.argv[1]);
    `;
    const env = { ...process.env, NODE_V8_COVERAGE: coverage, IFTP_COVERAGE_ROOT: folder, IFTP_COVERAGE_FILES: '["src/pick.js"]' };
    const changed = spawnSync(process.execPath, ["--require", HOOK, "-e", loader, entry], { env, encoding: "utf8" });
    assert.equal(changed.status, 0, changed.stderr);
    assert.equal(fs.readFileSync(entry, "utf8"), source);
    const record = readV8Coverage(coverage, folder);
    assert.deepEqual(record.get("src/pick.js").decisions, [[0, true]]);
    assert.deepEqual(nativeGaps([record], ["src/pick.js"], () => source), ["src/pick.js:1: decision outcome false not observed"]);
});

test("explicit-only defaults, defined-only receivers and taken-only logical assignments leave gaps", async (context) => {
    const { readV8Coverage, nativeGaps } = await load();
    for (const [source, selected, missed] of [
        ["function f(value = 7) { return value; } f(...JSON.parse(process.argv[2]));", "[3]", "defaulted"],
        ["const base = JSON.parse(process.argv[2]); base?.value;", '{"value":1}', "receiver nullish"],
        ["let value = JSON.parse(process.argv[2]); value ??= 4;", "null", "short-circuited"],
        ["const { value = 7 } = JSON.parse(process.argv[2]); void value;", '{"value":3}', "defaulted"]
    ]) {
        const { outer, folder, coverage } = recorded([selected], source);
        context.after(() => fs.rmSync(outer, { recursive: true }));
        const records = readV8Coverage(coverage, folder);
        assert.ok(nativeGaps([records], ["src/pick.js"], () => source).includes(`src/pick.js:1: decision outcome ${missed} not observed`));
    }
});

test("both outcomes preserve method references, initializer names and single RHS evaluation", async (context) => {
    const { readV8Coverage, nativeGaps } = await load();
    const source = [
        'const assert = require("node:assert/strict");',
        'const marker = () => { calls++; return 7; }; const provided = () => 8;',
        'let calls = 0;',
        'const object = { actual() { assert.equal(this, object); return 5; } };',
        'function invoke(receiver) { return receiver?.actual(); }',
        'function choose(value = () => 6) { return [value.name, value()]; }',
        'function assign(holder) { return holder.stored ??= marker(); }',
        'function unpack(record) { const { n = 4 } = record; return n; }',
        'assert.equal(invoke(object), 5); assert.equal(invoke(null), undefined);',
        'assert.deepEqual(choose(), ["value", 6]); assert.deepEqual(choose(provided), ["provided", 8]);',
        'assert.equal(assign({ stored: 0 }), 0); assert.equal(assign({}), 7); assert.equal(calls, 1);',
        'assert.equal(unpack({ n: 1 }), 1); assert.equal(unpack({}), 4);'
    ].join("\n");
    const { outer, folder, coverage } = recorded([""], source);
    context.after(() => fs.rmSync(outer, { recursive: true }));
    const records = readV8Coverage(coverage, folder);
    assert.deepEqual(nativeGaps([records], ["src/pick.js"], () => source), []);
});

test("for-of and for-in require a run that enters no iteration", async (context) => {
    const { readV8Coverage, nativeGaps } = await load();
    for (const [statement, nonempty, empty] of [["for (const value of values) { n += value; }", "[1]", "[]"],
        ["for (const key in values) n += values[key];", '{"a":1}', "{}"]]) {
        const source = `function hit(values) { let n = 0; ${statement} return n; } hit(JSON.parse(process.argv[2]));`;
        const gaps = (runs) => {
            const { outer, folder, coverage } = recorded(runs, source);
            context.after(() => fs.rmSync(outer, { recursive: true }));
            return nativeGaps([readV8Coverage(coverage, folder)], ["src/pick.js"], () => source);
        };
        assert.deepEqual(gaps([nonempty]), ["src/pick.js:1: decision outcome empty iteration not observed"]);
        assert.deepEqual(gaps([nonempty, empty]), []);
    }
});

test("a matching case alone cannot prove the no-match outcome of a switch without a default", async (context) => {
    const { readV8Coverage, nativeGaps } = await load();
    const source = 'function hit(value) { switch (value) { case "yes": return 1; } return 0; } hit(process.argv[2]);';
    const gaps = (runs) => {
        const { outer, folder, coverage } = recorded(runs, source);
        context.after(() => fs.rmSync(outer, { recursive: true }));
        return nativeGaps([readV8Coverage(coverage, folder)], ["src/pick.js"], () => source);
    };
    assert.ok(gaps(["yes"]).includes("src/pick.js:1: decision outcome fallback dispatch not observed"));
    assert.deepEqual(gaps(["yes", "no"]), []);
});

test("an empty switch records its only dispatch outcome", async (context) => {
    const { readV8Coverage, nativeGaps } = await load();
    const source = 'const assert = require("node:assert/strict"); let evaluated = 0; switch (++evaluated) {} assert.equal(evaluated, 1);';
    const { outer, folder, coverage } = recorded([""], source);
    context.after(() => fs.rmSync(outer, { recursive: true }));
    assert.deepEqual(nativeGaps([readV8Coverage(coverage, folder)], ["src/pick.js"], () => source), []);
});

test("fall-through preserves switch evaluation order without crediting a second dispatch", async (context) => {
    const { readV8Coverage, nativeGaps } = await load();
    const source = `
const assert = require("node:assert/strict");
const events = [];
const note = (event) => { events.push(event); return event; };
switch (note(process.argv[2])) {
case note("first"): note("body1");
default /* no match */: note("fallback");
case note("last"): note("body2");
}
const expected = new Map([
    ["first", ["first", "first", "body1", "fallback", "body2"]],
    ["other", ["other", "first", "last", "fallback", "body2"]],
    ["last", ["last", "first", "last", "body2"]]
]);
assert.deepEqual(events, expected.get(process.argv[2]));`;
    const gaps = (runs) => {
        const { outer, folder, coverage } = recorded(runs, source);
        context.after(() => fs.rmSync(outer, { recursive: true }));
        return nativeGaps([readV8Coverage(coverage, folder)], ["src/pick.js"], () => source);
    };
    assert.ok(gaps(["first"]).includes("src/pick.js:5: decision outcome fallback dispatch not observed"));
    assert.ok(gaps(["first"]).includes("src/pick.js:8: decision outcome case selected not observed"));
    assert.deepEqual(gaps(["first", "other", "last"]), []);
});

test("iteration probes preserve labeled continue and iterator close on break", (context) => {
    const source = `
const assert = require("node:assert/strict");
let closed = 0;
function* values() { try { yield 1; yield 2; } finally { closed++; } }
for (const unused of [1]) {
    outer: again: for (const value of values()) for (const inner of [0]) {
        if (value === 1) continue again;
        break outer;
    }
}
assert.equal(closed, 1);`;
    const { outer } = recorded([""], source);
    context.after(() => fs.rmSync(outer, { recursive: true }));
});
