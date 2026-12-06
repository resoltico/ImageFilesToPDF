"use strict";

/*
 * The serve engine as the Finder action runs it: a Node child speaking JSON
 * lines on its standard streams, converting real images with the real tools.
 */

const { besideSources, pageSettings } = require("../../../src/core/conversion-request.js");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { Buffer } = require("node:buffer");
const { spawn, execFileSync } = require("node:child_process");
const { setTimeout } = require("node:timers");
const { createInterface } = require("node:readline");
const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");
const { engineEventReader } = require("../../../src/finder-wire/outcome.js");

const ENGINE = path.resolve(__dirname, "../../../src/serve/entry.js");

/*
 * A Finder request names the tools it chose, or else the engine searches where
 * the Finder does, which is macOS's own path files. Elsewhere the tests name
 * the tools found on PATH.
 */
function toolPaths() {
    if (process.platform === "darwin") { return {}; }
    const suffix = process.platform === "win32" ? ".exe" : "";
    const search = Object.entries(process.env).find(([key]) => key.toUpperCase() === "PATH")[1].split(path.delimiter);
    return Object.fromEntries(["vips", "vipsheader", "pdfcpu"].map((name) =>
        [name, search.map((directory) => path.join(directory, `${name}${suffix}`)).find((file) => fs.existsSync(file))]));
}
const PRELOAD = path.resolve(__dirname, "../faults/preload.cjs");

function workArea(context) {
    const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "iftp-serve-")));
    context.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    const image = path.join(folder, "photo.png");
    execFileSync("vips", ["black", image, "16", "12", "--bands", "3"], { stdio: "pipe" });
    return { folder, image };
}

/*
 * Runs the engine with these arguments. `answer` is given each engine message
 * and returns the lines to send back, or null to close standard input.
 */
function session(args, opening, answer = () => [], { fault, timeout } = {}) {
    const child = spawn(process.execPath, [...(fault ? ["--require", PRELOAD] : []), ENGINE, ...args], {
        stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...(fault ? { IFTP_TEST_FAULT: fault } : {}) },
        timeout: timeout ?? 30000, killSignal: "SIGKILL"
    });
    const received = [];
    const reader = engineEventReader();
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.stdin.on("error", () => undefined);
    // null, alone or last in a list, closes standard input.
    const send = (lines) => {
        for (const line of lines ?? [null]) {
            if (line === null) { child.stdin.end(); return; }
            child.stdin.write(Buffer.isBuffer(line) || typeof line === "string" ? line : `${JSON.stringify(line)}\n`);
        }
    };
    createInterface({ input: child.stdout }).on("line", (line) => {
        const event = reader.accept(line);
        if (!event) { return; }
        received.push(event);
        send(answer(event));
    });
    send(opening);
    return new Promise((resolve) => { child.on("close", (status) => resolve({ status, received, stderr })); });
}

test("a conversation asks for settings and ends with the receipt of a saved PDF", async (context) => {
    const { folder, image } = workArea(context);
    const result = await session(["--serve"], [{ type: "start", inputItems: [image], toolPaths: toolPaths() }], (event) => {
        if (event.type === "settings-needed") { return [{ type: "settings", values: { ...pageSettings(DEFAULT_SETTINGS), quality: 500 }, destination: besideSources() }]; }
        if (event.type === "settings-invalid") { return [{ type: "settings", values: pageSettings(DEFAULT_SETTINGS), destination: besideSources() }]; }
        if (event.type === "preview") { return [{ type: "create", previewId: event.previewId }]; }
        return event.type === "outcome" ? null : [];
    });
    assert.equal(result.status, 0, result.stderr);
    const types = result.received.map(({ type }) => type);
    assert.equal(types[0], "hello");
    assert.ok(types.includes("settings-invalid"), "an invalid answer is asked again");
    const outcome = result.received.at(-1);
    assert.equal(outcome.type, "outcome");
    assert.equal(outcome.receipt.state, "complete");
    const [document] = outcome.receipt.documents;
    assert.ok(fs.existsSync(document.output), JSON.stringify(document));
    assert.equal(path.dirname(fs.realpathSync.native(document.output)), folder, "saved beside the image");
});

test("a client that leaves before starting signals a lost connection", async () => {
    const result = await session(["--serve"], null);
    assert.equal(result.status, 1);
    assert.deepEqual(result.received.map(({ type }) => type), ["hello"]);
    assert.match(result.stderr, /did not complete/u);
});

test("a client that leaves while the engine is waiting for settings cannot publish", async (context) => {
    const { folder, image } = workArea(context);
    const result = await session(["--serve"], [{ type: "start", inputItems: [image], toolPaths: toolPaths() }],
        (event) => event.type === "settings-needed" ? null : []);
    assert.equal(result.status, 0, result.stderr);
    const outcome = result.received.at(-1);
    assert.equal(outcome.type, "outcome");
    assert.ok(outcome.receipt.issues.some(({ code, stage }) => code === "protocol" && stage === "transport"));
    assert.deepEqual(fs.readdirSync(folder), ["photo.png"]);
});

test("Stop during the run ends it with what was done", async (context) => {
    const { image } = workArea(context);
    const result = await session(["--serve"], [{ type: "start", inputItems: [image], toolPaths: toolPaths() }], (event) => {
        if (event.type === "settings-needed") { return [{ type: "stop" }]; }
        if (event.type === "preview") { return [{ type: "create", previewId: event.previewId }]; }
        return event.type === "outcome" ? null : [];
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.received.at(-1).receipt.state, "canceled");
});

test("malformed opening messages each return one protocol issue", async () => {
    const cases = [
        [{ type: "continue" }],
        ["{\n"],
        [{ type: "start", inputItems: null, toolPaths: {} }],
        [Buffer.from([0xff, 0x0a])],
        [Buffer.from([0xe2, 0x82]), null],
        ['{"type":"start","inputItems":[],"toolPaths":{}}', null]
    ];
    for (const input of cases) {
        const result = await session(["--serve"], input);
        assert.equal(result.status, 1, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(result.received.map(({ type }) => type), ["hello", "outcome"]);
        const { receipt } = result.received.at(-1);
        assert.equal(receipt.state, "incomplete");
        assert.deepEqual(receipt.issues.map(({ code, stage }) => [code, stage]), [["protocol", "transport"]]);
    }
});

test("an asynchronous input stream error reaches the session diagnostic", async () => {
    const result = await session(["--serve"], [], undefined, { fault: "stdin-read-error", timeout: 15000 });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Injected: standard input read failed\./u);
});

test("a settings question that cannot be written ends the run with its input still open", async (context) => {
    const { image } = workArea(context);
    const result = await session(["--serve"], [{ type: "start", inputItems: [image], toolPaths: toolPaths() }],
        undefined, { fault: "settings-question-write-fails", timeout: 15000 });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Injected: the settings question could not be written\./u);
    assert.ok(!result.received.some(({ type }) => type === "settings-needed" || type === "outcome"));
});

test("a message out of turn during the run preserves selection evidence in the receipt", async (context) => {
    const { folder, image } = workArea(context);
    fs.writeFileSync(path.join(folder, ".hidden.png"), "This must never be opened.");
    const opening = [{ type: "start", inputItems: [folder, image], toolPaths: toolPaths() }];
    const result = await session(["--serve"], opening, (event) => {
        if (event.type === "settings-needed") { return [{ type: "start", inputItems: [], toolPaths: {} }]; }
        return event.type === "outcome" ? null : [];
    });
    assert.equal(result.status, 1, result.stderr);
    const { receipt } = result.received.at(-1);
    assert.equal(receipt.state, "incomplete");
    assert.deepEqual(receipt.issues.map(({ code }) => code), ["protocol"]);
    assert.deepEqual(receipt.skipped.map(({ path: omitted, code }) => [path.basename(omitted), code]), [[".hidden.png", "hidden"]]);
    assert.deepEqual(receipt.duplicates.map(({ path: duplicate }) => path.basename(duplicate)), ["photo.png"]);
    assert.equal(receipt.settings, null);
    assert.deepEqual(receipt.documents, []);
});

test("engine teardown after a save retains the confirmed output, settings and selection", async (context) => {
    const { folder, image } = workArea(context);
    const opening = [{ type: "start", inputItems: [image, image], toolPaths: toolPaths() }];
    const result = await session(["--serve"], opening, (event) => {
        if (event.type === "settings-needed") { return [{ type: "settings", values: pageSettings(DEFAULT_SETTINGS), destination: besideSources() }]; }
        if (event.type === "preview") { return [{ type: "create", previewId: event.previewId }]; }
        return event.type === "outcome" ? null : [];
    }, { fault: "command-close-fails" });
    assert.equal(result.status, 0, result.stderr);
    const { receipt } = result.received.at(-1);
    assert.equal(receipt.state, "incomplete");
    assert.ok(receipt.issues.some((issue) => /command teardown failed/u.test(issue.message)));
    assert.deepEqual(receipt.settings, DEFAULT_SETTINGS);
    assert.equal(receipt.duplicates.length, 1);
    assert.ok(fs.existsSync(path.join(folder, "photo.pdf")));
    assert.equal(path.basename(receipt.documents[0].output), "photo.pdf");
});

test("without --serve the engine does nothing and says so by its status", async () => {
    const result = await session([], null);
    assert.equal(result.status, 2);
    assert.deepEqual(result.received, []);
});

test("an engine whose client stops reading mid-run, or before the receipt, ends with a failure status", async (context) => {
    const { image } = workArea(context);
    // Before the question about settings is sent, after it, and before the receipt.
    for (const at of ["hello", "settings-needed", "progress"]) {
        const child = spawn(process.execPath, [ENGINE, "--serve"], { stdio: ["pipe", "pipe", "pipe"] });
        child.stdin.on("error", () => undefined);
        const lines = createInterface({ input: child.stdout });
        lines.on("line", (line) => {
            const event = JSON.parse(line);
            if (event.type === "preview") { child.stdin.write(`${JSON.stringify({ type: "create", previewId: event.previewId })}\n`); }
            if (event.type === "settings-needed" && at === "progress") { child.stdin.write(`${JSON.stringify({ type: "settings", values: pageSettings(DEFAULT_SETTINGS), destination: besideSources() })}\n`); }
            if (event.type !== at || at === "progress" && event.phase !== "progressCreatingPdf") { return; }
            lines.close();
            child.stdout.destroy();
            // Left open, input would hold the engine; it is ended once the engine has
            // had time to find that nobody reads the question it asks.
            if (at === "hello") { setTimeout(() => child.stdin.end(), 2000); } else { child.stdin.end(); }
        });
        child.stdin.write(`${JSON.stringify({ type: "start", inputItems: [image], toolPaths: toolPaths() })}\n`);
        assert.equal(await new Promise((resolve) => { child.on("close", resolve); }), 1, at);
    }
});

test("an engine whose output is closed stops at once", async () => {
    const child = spawn(process.execPath, [ENGINE, "--serve"], { stdio: ["pipe", "pipe", "pipe"] });
    child.stdout.destroy();
    const status = await new Promise((resolve) => { child.on("close", resolve); });
    assert.notEqual(status, 0);
});

test("an engine that cannot read its input at all ends with a failure status", async () => {
    const child = spawn(process.execPath, ["--require", PRELOAD, ENGINE, "--serve"], {
        stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, IFTP_TEST_FAULT: "stdin-unreadable" }
    });
    child.stdout.resume();
    assert.equal(await new Promise((resolve) => { child.on("close", resolve); }), 1);
});

test("paired engine previews exact destinations again after a mode change and waits for Create", async (context) => {
    const { folder, image } = workArea(context);
    const output = path.join(folder, "new-location");
    const file = path.join(folder, "combined.pdf");
    fs.mkdirSync(output);
    const previews = [];
    const result = await session(["--serve"], [{ type: "start", inputItems: [image], toolPaths: toolPaths() }], (event) => {
        if (event.type === "settings-needed") {
            return [{ type: "settings", values: pageSettings(DEFAULT_SETTINGS), destination: { kind: "file", folder: path.dirname(file), filename: path.basename(file) } }];
        }
        if (event.type === "settings-revision") {
            return [{ type: "settings", values: { ...pageSettings(DEFAULT_SETTINGS), imageMetadata: "strip" },
                destination: { kind: "directory", path: output } }];
        }
        if (event.type === "preview") {
            previews.push(event.plan);
            assert.ok(!fs.existsSync(file));
            assert.deepEqual(fs.readdirSync(output), []);
            return [{ type: previews.length === 1 ? "revise" : "create", previewId: event.previewId }];
        }
        return event.type === "outcome" ? null : [];
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(previews.length, 2);
    assert.deepEqual(previews.map(({ settings }) => [settings.mode, settings.imageMetadata]), [["combined", "strip"], ["separate", "strip"]]);
    assert.equal(path.normalize(previews[0].documents[0].target.path), file);
    assert.equal(path.normalize(previews[1].documents[0].target.path), path.join(output, "photo.pdf"));
    const [{ output: actual }] = result.received.at(-1).receipt.documents;
    assert.equal(path.normalize(actual), path.join(output, "photo.pdf"));
    assert.ok(!fs.existsSync(file));
});

test("the paired engine refuses direct, stale and blocked Create without publishing", async (context) => {
    const { folder, image } = workArea(context);
    for (const scenario of ["direct", "stale", "blocked"]) {
        const pathToPdf = path.join(folder, `${scenario}.pdf`);
        if (scenario === "blocked") { fs.writeFileSync(pathToPdf, "keep"); }
        let earlierPreview = 0;
        const result = await session(["--serve"], [{ type: "start", inputItems: [image], toolPaths: toolPaths() }], (event) => {
            if (event.type === "settings-needed" && scenario === "direct") { return [{ type: "create", previewId: 1 }]; }
            if (event.type === "settings-needed" || event.type === "settings-revision") {
                return [{ type: "settings", values: pageSettings(DEFAULT_SETTINGS), destination: { kind: "file", folder: path.dirname(pathToPdf), filename: path.basename(pathToPdf) } }];
            }
            if (event.type === "preview") {
                if (scenario === "stale" && earlierPreview === 0) {
                    earlierPreview = event.previewId;
                    return [{ type: "revise", previewId: earlierPreview }];
                }
                assert.equal(event.issues.length, scenario === "blocked" ? 1 : 0);
                return [{ type: "create", previewId: earlierPreview || event.previewId }];
            }
            return event.type === "outcome" ? null : [];
        });
        assert.equal(result.status, 1, result.stderr);
        assert.ok(!result.received.some(({ type }) => type === "settings-accepted"), scenario);
        const { receipt } = result.received.at(-1);
        assert.equal(receipt.state, "incomplete");
        assert.deepEqual(receipt.issues.map(({ code }) => code), ["protocol"]);
        assert.deepEqual(receipt.documents, []);
        assert.ok(receipt.issues.some(({ stage, diagnostic }) => stage === "transport" && /out of order/u.test(diagnostic.message)), scenario);
        if (scenario === "blocked") { assert.equal(fs.readFileSync(pathToPdf, "utf8"), "keep"); }
        else { assert.ok(!fs.existsSync(pathToPdf)); }
    }
});

test("an exact target occupied after preview is refused without replacing it", async (context) => {
    const { folder, image } = workArea(context);
    const output = path.join(folder, "new.pdf");
    const result = await session(["--serve"], [{ type: "start", inputItems: [image], toolPaths: toolPaths() }], (event) => {
        if (event.type === "settings-needed") {
            return [{ type: "settings", values: pageSettings(DEFAULT_SETTINGS), destination: { kind: "file", folder: path.dirname(output), filename: path.basename(output) } }];
        }
        if (event.type === "preview") {
            assert.deepEqual(event.issues, []);
            assert.equal(event.plan.documents[0].target.occupancy, "available");
            fs.writeFileSync(output, "later occupant", { flag: "wx" });
            return [{ type: "create", previewId: event.previewId }];
        }
        return event.type === "outcome" ? null : [];
    });
    assert.equal(result.status, 0, result.stderr);
    const { receipt } = result.received.at(-1);
    assert.deepEqual(receipt.documents, []);
    assert.ok(receipt.issues.some(({ code }) => code === "output-exists"));
    assert.equal(fs.readFileSync(output, "utf8"), "later occupant");
});
