import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Session } from "node:inspector";
import { fileURLToPath } from "node:url";
import { takeCoverage } from "node:v8";
import { threadId } from "node:worker_threads";

// Native fault tests mock the fs facade. Keep the observation path independent
// of their fake readers, including the test runner's exit handlers.
const { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, readSync, renameSync, writeFileSync } = fs;
const PROOF_READ_BYTES = 65536;

function digestFile(file) {
    const hash = createHash("sha256");
    const buffer = Buffer.alloc(PROOF_READ_BYTES);
    const handle = openSync(file, "r");
    try {
        for (;;) {
            const count = readSync(handle, buffer, 0, buffer.length, null);
            if (count === 0) { return hash.digest("hex"); }
            hash.update(buffer.subarray(0, count));
        }
    } finally { closeSync(handle); }
}

export function compiledHash(source) { return createHash("sha256").update(source).digest("hex"); }

export function keepCompiledProof(files, directory, run) {
    if (!directory) { return; }
    mkdirSync(directory, { recursive: true });
    const session = new Session();
    const compiled = {};
    try { session.connect(); }
    catch (error) {
        // Node's test supervisor has no inspector. Its spawned test processes
        // supply their own proofs. Coverage without a proof cannot be merged.
        if (error.code === "ERR_INSPECTOR_NOT_AVAILABLE") { return; }
        throw error;
    }
    session.on("Debugger.scriptParsed", ({ params: { url, scriptId, hash } }) => {
        if (url.startsWith("file:") && files.has(fileURLToPath(url))) { compiled[scriptId] = { url, hash }; }
    });
    session.post("Debugger.enable");
    process.on("exit", () => {
        if (Object.keys(compiled).length === 0) { session.disconnect(); return; }
        const prefix = `coverage-${process.pid}-`;
        const suffix = `-${threadId}.json`;
        const ownSnapshots = () => readdirSync(directory).filter((file) => file.startsWith(prefix) && file.endsWith(suffix));
        const before = new Set(ownSnapshots());
        takeCoverage();
        const [file, ...extra] = ownSnapshots().filter((candidate) => !before.has(candidate));
        if (file === undefined || extra.length > 0) { throw new Error("Cannot identify the native V8 snapshot for compiled-source proof."); }
        const snapshot = path.join(directory, `compiled-${file}`);
        renameSync(path.join(directory, file), snapshot);
        writeFileSync(`${snapshot}.proof.json`, JSON.stringify({
            digest: digestFile(snapshot), compiled, run
        }), { flag: "wx" });
        session.disconnect();
    });
}

export function sameCoverageRun(actual, expected) {
    return actual?.id === expected.id && actual.subject?.commit === expected.subject.commit &&
        actual.subject?.digest === expected.subject.digest && actual.producer === expected.producer;
}

export function validCoverageRun(run, subject, producer) {
    return /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/u.test(run?.id) &&
        sameCoverageRun(run, { id: run.id, subject, producer });
}

export function readCompiledProof(snapshot, bytes, expectedRun) {
    const file = `${snapshot}.proof.json`;
    if (!existsSync(file)) {
        if (expectedRun) { throw new Error("The native V8 snapshot has no compiled-source proof."); }
        return {};
    }
    const { digest, compiled, run } = JSON.parse(readFileSync(file, "utf8"));
    if (digest !== compiledHash(bytes)) { throw new Error("The native V8 snapshot differs from its compiled-source proof."); }
    if (expectedRun && !sameCoverageRun(run, expectedRun)) {
        throw new Error("The native V8 snapshot belongs to a different qualification run.");
    }
    return compiled;
}
