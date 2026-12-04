import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { nativeInventory } from "./native-inventory.mjs";
import { instrumentNative } from "./native-instrumentation.mjs";
import { compiledHash, readCompiledProof } from "./native-compiled-proof.mjs";

/*
 * The coverage rule both coverage gates hold: every file in scope was loaded,
 * and every line, branch and function in it ran. Node's own thresholds judge
 * only the files a test happened to load, so a module nothing requires would
 * pass them; the scope is therefore matched against the record here.
 *
 * The unit gate reads the lcov Node's test runner writes. The native suites run
 * as many processes on several machines, each leaving raw V8 coverage in
 * NODE_V8_COVERAGE; those are read here as the stretches of source that ran,
 * which is what merges. Counts do not: V8 leaves out a block whose count equals
 * its parent's, so one process's zero can be another's unreported run.
 */

const relativeTo = (root, file) => path.relative(root, file).split(path.sep).join("/");

function recordGaps(file, missed) {
    if (!missed) { return [`${file}: never loaded by a test`]; }
    return missed.toSorted(([first], [second]) => first - second).map(([line, what]) => `${file}:${line}: ${what}`);
}

// Every way the records fall short of the scope, one line each, in file and line order.
function gapsOf(shortfalls, files) {
    return [...files].sort().flatMap((file) => recordGaps(file, shortfalls.get(file)));
}

// lcov from Node's test runner: what ran no times, by line, per file.
export function parseLcov(text, root) {
    const files = new Map();
    let missed = null;
    let names = new Map();
    for (const line of text.split(/\r?\n/u)) {
        const separator = line.indexOf(":");
        const [tag, value] = separator === -1 ? [line, ""] : [line.slice(0, separator), line.slice(separator + 1)];
        const [first, ...rest] = value.split(",");
        if (tag === "SF") {
            missed = [];
            files.set(relativeTo(root, value), missed);
            names = new Map();
        } else if (tag === "FN") {
            names.set(rest.join(","), Number(first));
        } else if (tag === "FNDA" && first === "0") {
            missed.push([names.get(rest.join(",")), `function ${rest.join(",")} never called`]);
        } else if (tag === "DA" && rest[0] === "0") {
            missed.push([Number(first), "line not run"]);
        } else if (tag === "BRDA" && ["0", "-"].includes(rest[2])) {
            missed.push([Number(first), "branch not taken"]);
        }
    }
    return files;
}

/** The lcov record's shortfalls against the scope. */
export function lcovGaps(text, root, files) {
    return gapsOf(parseLcov(text, root), files);
}

/*
 * One process's run of one script: each position counts as the innermost range
 * holding it, so painting the ranges from the widest in leaves exactly the
 * positions that ran.
 */
function paintRun(ran, functions) {
    const ranges = functions.flatMap((entry) => entry.ranges)
        .toSorted((first, second) => (second.endOffset - second.startOffset) - (first.endOffset - first.startOffset));
    for (const range of ranges) { ran.fill(range.count > 0 ? 1 : 0, range.startOffset, range.endOffset); }
}

function spans(ran) {
    const found = [];
    let start = ran.indexOf(1);
    while (start !== -1) {
        const end = ran.indexOf(0, start);
        found.push([start, end === -1 ? ran.length : end]);
        start = end === -1 ? -1 : ran.indexOf(1, end);
    }
    return found;
}

function projection(record, hash) {
    if (hash === record.sourceHash) {
        return { text: record.source, offset: (index) => index, probes: new Map() };
    }
    const plan = record.transformation;
    if (hash !== record.instrumentedHash) { return null; }
    return { text: plan.text, offset: (index) => plan.originalOffsets.get(index), probes: plan.probes };
}

function addDecisions(record, counts) {
    for (const [index, { taken = 0, skipped = 0, completed = 0 }] of counts) {
        if (taken > 0) { record.decisions.add(JSON.stringify([index, true])); }
        if (skipped > 0 || completed > taken) { record.decisions.add(JSON.stringify([index, false])); }
    }
}

function countsOf(functions, probes) {
    const counts = new Map();
    for (const { ranges: [whole] } of functions) {
        const decision = probes.get(whole.startOffset);
        if (decision) {
            const [site, outcome] = decision;
            const count = counts.get(site) ?? {};
            count[outcome] = (count[outcome] ?? 0) + whole.count;
            counts.set(site, count);
        }
    }
    return counts;
}

function addScript(record, functions, hash) {
    const mapped = projection(record, hash);
    if (!mapped) { return false; }
    const { text, offset, probes } = mapped;
    const run = new Uint8Array(text.length);
    paintRun(run, functions);
    run.forEach((value, index) => {
        const at = offset(index);
        if (value === 1 && at !== undefined) { record.ran[at] = 1; }
    });
    for (const [index, entry] of functions.entries()) {
        const [whole, ...blocks] = entry.ranges;
        const start = offset(whole.startOffset);
        const script = index === 0 && whole.startOffset === 0 && whole.endOffset === text.length && entry.functionName === "";
        if (!script && start !== undefined) { record.functions.set(start, entry.functionName || "(anonymous)"); }
        if (entry.isBlockCoverage) {
            for (const { startOffset, endOffset } of blocks) {
                const at = offset(startOffset);
                if (at !== undefined && text.slice(startOffset, endOffset).trim() !== "") { record.branches.add(at); }
            }
        }
    }
    addDecisions(record, countsOf(functions, probes));
    return true;
}

/*
 * A directory of raw V8 coverage, as the source under root that ran: for each
 * file, the stretches that ran in any process, and where its branches and
 * functions begin.
 */
function coverageRecord(source) {
    const transformation = instrumentNative(source);
    return { source, transformation, sourceHash: compiledHash(source), instrumentedHash: compiledHash(transformation.text),
        ran: new Uint8Array(source.length), branches: new Set(), functions: new Map(), decisions: new Set() };
}

export function readV8Coverage(directory, checkout, include = () => true, run = undefined) {
    // V8 names scripts by their real paths.
    const root = fs.realpathSync(checkout);
    const files = new Map();
    const snapshots = fs.readdirSync(directory).filter((entry) => /^compiled-coverage-\d+-\d+-\d+\.json$/u.test(entry));
    for (const name of snapshots.sort()) {
        const snapshot = path.join(directory, name);
        const bytes = fs.readFileSync(snapshot);
        const proof = readCompiledProof(snapshot, bytes, run);
        const { result } = JSON.parse(bytes.toString("utf8"));
        for (const script of result.filter(({ url }) => url.startsWith("file:"))) {
            const file = fileURLToPath(script.url);
            const relative = relativeTo(root, file);
            const compiled = proof[script.scriptId];
            if (compiled?.url === script.url && !relative.startsWith("../") && !path.isAbsolute(relative) && include(relative)) {
                const record = files.get(relative) ?? coverageRecord(fs.readFileSync(file, "utf8"));
                if (addScript(record, script.functions, compiled.hash)) { files.set(relative, record); }
            }
        }
    }
    return new Map([...files].map(([file, { ran, branches, functions, decisions }]) =>
        [file, { ran: spans(ran), branches: [...branches].sort((first, second) => first - second), functions: [...functions],
            decisions: [...decisions].map((evidence) => JSON.parse(evidence)) }]));
}

function lineStarts(source) {
    const starts = [0];
    for (let index = source.indexOf("\n"); index !== -1; index = source.indexOf("\n", index + 1)) { starts.push(index + 1); }
    return starts;
}

function lineAt(starts, offset) {
    return starts.findLastIndex((start) => start <= offset) + 1;
}

const DECISION_LABELS = {
    truth: ["false", "true"], nullish: ["non-nullish", "nullish"], optional: ["receiver present", "receiver nullish"],
    default: ["provided", "defaulted"], assignment: ["short-circuited", "assigned"],
    iteration: ["empty iteration", "entered iteration"], dispatch: [null, "fallback dispatch"], case: [null, "case selected"]
};

function decisionGaps(records, decisions, starts) {
    const seen = new Set(records.flatMap((record) => (record.decisions ?? []).map((decision) => JSON.stringify(decision))));
    return decisions.flatMap(({ start, kind }, index) => {
        const labels = DECISION_LABELS[kind];
        return labels.flatMap((label, value) => label === null || seen.has(JSON.stringify([index, Boolean(value)]))
            ? [] : [[lineAt(starts, start), `decision outcome ${label} not observed`]]);
    });
}

// One file across every record: a line ran if any of its code did; a branch or
// function ran if the place it begins did.
function sourceShortfalls(source, records, inventory) {
    const ran = new Uint8Array(source.length);
    for (const record of records) { for (const [start, end] of record.ran) { ran.fill(1, start, end); } }
    const starts = lineStarts(source);
    const missed = [];
    source.split("\n").forEach((text, index) => {
        const code = [...text.matchAll(/\S/gu)].map((match) => starts[index] + match.index);
        if (code.length > 0 && code.every((offset) => ran[offset] === 0)) { missed.push([index + 1, "line not run"]); }
    });
    const branches = new Set(records.flatMap((record) => record.branches));
    for (const offset of branches) {
        if (ran[offset] === 0) { missed.push([lineAt(starts, offset), "branch not taken"]); }
    }
    for (const offset of inventory.branches) {
        if (!branches.has(offset) && ran[offset] === 0) { missed.push([lineAt(starts, offset), "source branch entry not run"]); }
    }
    missed.push(...decisionGaps(records, inventory.decisions, starts));
    const functions = new Map(records.flatMap((record) => record.functions));
    for (const [offset, name] of functions) {
        if (ran[offset] === 0) { missed.push([lineAt(starts, offset), `function ${name} never called`]); }
    }
    const offsets = [...functions.keys()].sort((first, second) => first - second);
    for (const { start, end, name } of inventory.functions) {
        const reported = offsets.find((offset) => offset >= start);
        if (reported === undefined || reported > end) {
            missed.push([lineAt(starts, start), `function ${name} missing from the V8 inventory`]);
        }
    }
    return missed;
}

/** The shortfalls of every record together against the scope; readSource gives a file's text. */
export function nativeGaps(records, files, readSource, inventoryOf = nativeInventory) {
    const scope = [...files];
    if (scope.length === 0) { throw new Error("Native coverage scope is empty."); }
    const shortfalls = new Map();
    for (const file of scope) {
        const held = records.map((coverage) => coverage.get(file)).filter(Boolean);
        if (held.length > 0) {
            const source = readSource(file);
            shortfalls.set(file, sourceShortfalls(source, held, inventoryOf(source)));
        }
    }
    return gapsOf(shortfalls, scope);
}
