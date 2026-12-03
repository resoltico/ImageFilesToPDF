import { createHash } from "node:crypto";

const PAIR_LENGTH = 2;

export function coverageSubject(commit, sources) {
    if (!/^[\da-f]{40}$/u.test(commit)) { throw new Error("A full source commit is required for native coverage."); }
    if (sources.size === 0) { throw new Error("Native coverage scope is empty."); }

    const files = [...sources.keys()].sort();
    const hashes = files.map((file) => [file, createHash("sha256").update(sources.get(file)).digest("hex")]);
    const digest = createHash("sha256").update(JSON.stringify(hashes)).digest("hex");
    return { commit, digest };
}

function checkRanges(file, record, size) {
    const offset = (value) => Number.isSafeInteger(value) && value >= 0 && value < size;
    const valid = Array.isArray(record?.ran) && Array.isArray(record.branches) && Array.isArray(record.functions) &&
        record.ran.every((span) => Array.isArray(span) && span.length === PAIR_LENGTH &&
            offset(span[0]) && Number.isSafeInteger(span[1]) && span[1] > span[0] && span[1] <= size) &&
        record.branches.every(offset) &&
        record.functions.every((pair) => Array.isArray(pair) && pair.length === PAIR_LENGTH && offset(pair[0]) && typeof pair[1] === "string");
    if (!valid) { throw new Error(`Invalid native coverage ranges for ${file}.`); }
}

export function validateCoverage(records, { subject, scope, producers }) {
    if (scope.size === 0 || producers.size === 0) { throw new Error("Native coverage requires a nonempty scope and producer set."); }
    const seen = new Set();
    const maps = records.map(({ producer, facts, subject: claimed, coverage }) => {
        if (!producers.has(producer) || seen.has(producer)) { throw new Error(`Unexpected or duplicate native coverage producer: ${producer}.`); }
        const expected = producers.get(producer);
        if (!Object.keys(expected).every((key) => facts?.[key] === expected[key])) {
            throw new Error(`Native coverage producer facts mismatch: ${producer}.`);
        }
        if (claimed?.commit !== subject.commit || claimed?.digest !== subject.digest) {
            throw new Error(`Native coverage source mismatch: ${producer}.`);
        }
        if (!coverage || typeof coverage !== "object" || Array.isArray(coverage) || Object.keys(coverage).length === 0) {
            throw new Error(`Empty or malformed native coverage: ${producer}.`);
        }
        seen.add(producer);
        const entries = Object.entries(coverage);
        for (const [file, record] of entries) {
            const source = scope.get(file);
            if (source === undefined) { throw new Error(`Out-of-scope native coverage: ${file}.`); }
            checkRanges(file, record, source.length);
        }
        if (!entries.some(([, record]) => record.ran.length > 0)) {
            throw new Error(`Native coverage producer ran no source: ${producer}.`);
        }
        return new Map(entries);
    });
    const missing = [...producers.keys()].filter((id) => !seen.has(id));
    if (missing.length > 0) { throw new Error(`Missing native coverage producers: ${missing.join(", ")}.`); }
    return maps;
}
