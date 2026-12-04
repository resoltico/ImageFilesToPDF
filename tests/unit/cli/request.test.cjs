"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { PathRefusal, PATH_PROBLEM } = require("../../../src/core/path-refusal.js");
const { pathToFileURL } = require("node:url");

function read(args) {
    const { cliInvocation } = require("../../../src/cli/request.js");
    const { parseArgs } = require("../../../src/cli/grammar.js");
    return cliInvocation(parseArgs(args), new AbortController().signal);
}
const destination = { kind: "beside-sources" };

function settingsAt(context) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "iftp-request-test-"));
    context.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    return path.join(folder, "settings with ü.json");
}

test("human settings layer defaults, a file URL and individual flags", async (context) => {
    const file = settingsAt(context);
    fs.writeFileSync(file, JSON.stringify({ quality: 64, imageMetadata: "preserve" }));
    const args = ["plan", "--settings", pathToFileURL(file).href, "--quality", "92", "--paper-size", "Letter",
        "--beside-sources", "--timestamp", "20261130_010203", "--", "-front.jpg"];
    const request = await read(args);
    assert.deepEqual(request.inputItems, ["-front.jpg"]);
    assert.deepEqual(request.settings, { mode: "combined", imageMetadata: "preserve", paperSize: "Letter", orientation: "Portrait",
        resolutionLimit: 300, quality: 92, background: "#FFFFFF" });
    assert.equal(request.timestamp, "20261130_010203");
    assert.equal(request.order, "natural");
    assert.equal(request.recursive, false);
    assert.deepEqual(request.destination, destination);
    for (const contents of ['{"quality":"high"}', '{"timestamp":"20261130_010203"}', '{"background":64}', '{"unknown":true}']) {
        fs.writeFileSync(file, contents);
        await assert.rejects(() => read(args), (error) => error.issues[0].stage === "settings");
    }
});

test("machine and human transports normalize equivalent requests", async (context) => {
    const file = settingsAt(context);
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 2, inputs: ["one.jpg", "two.jpg"],
        destination: { kind: "file", path: "case/out.pdf" }, order: "given", allowPartial: true }));
    const human = await read(["convert", "--output", "case/out.pdf", "--order", "given", "--allow-partial", "one.jpg", "two.jpg"]);
    assert.deepEqual(await read(["machine", "convert", "--request", file]), { ...human, verifiedPathText: true });
});

test("machine request reports field errors collectively where validated together", async (context) => {
    const file = settingsAt(context);
    const original = { schemaVersion: 2, inputs: ["one.jpg"], destination };
    for (const [override, code] of [[{ inputs: [] }, "request-inputs"], [{ order: "unknown" }, "request-order"],
        [{ recursive: "false" }, "request-type"], [{ settings: null }, "object"], [{ timestamp: "20260230_010203" }, "timestamp"],
        [{ destination: { ...destination, path: "out.pdf" } }, "request-destination"]]) {
        fs.writeFileSync(file, JSON.stringify({ ...original, ...override }));
        await assert.rejects(() => read(["machine", "plan", "--request", file]), (error) => error.issues[0].code === code);
    }
});

test("usage shows the supported settings and defaults", () => {
    const { usage } = require("../../../src/cli/request.js");
    assert.match(usage(), /--image-metadata preserve\|strip \(default strip\)/u);
    assert.match(usage(), /--resolution-limit 72–1,017 \(default 300\)/u);
    assert.match(usage(), /--output .*--order given -- front.jpg -rear.jpg/u);
    assert.throws(() => read(["--wrong"]), /Run image-files-to-pdf --help/u);
});

test("request intent refuses nonlocal destinations, mode mismatches, and timestamps outside automatic combined naming", async () => {
    const { destinationIssues, resolvedDestination } = require("../../../src/core/conversion-request.js");
    const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");
    const separate = { ...DEFAULT_SETTINGS, mode: "separate" };
    const exact = { kind: "file", path: "/case/photo.pdf" };
    assert.deepEqual(destinationIssues(separate, exact).map(({ code }) => code), ["destination-mode"]);
    assert.deepEqual(destinationIssues(DEFAULT_SETTINGS, exact, "20261130_080900").map(({ code }) => code), ["destination-timestamp"]);
    assert.deepEqual(destinationIssues(separate, destination, "20261130_080900").map(({ code }) => code), ["destination-timestamp"]);
    await assert.rejects(() => resolvedDestination(exact, () => { throw new PathRefusal(PATH_PROBLEM.syntax); }), /unambiguous local path/u);
    assert.deepEqual(destinationIssues(DEFAULT_SETTINGS, { ...exact, path: "/out/.pdf" }).map(({ code }) => code), ["destination-filename"]);
    assert.deepEqual(destinationIssues(DEFAULT_SETTINGS, { ...exact, path: "/out/a.pdf/" }).map(({ code }) => code), ["destination-filename"]);
    assert.deepEqual(destinationIssues(DEFAULT_SETTINGS, { ...exact, path: `/out/${"a".repeat(252)}.pdf` }).map(({ code }) => code), ["destination-filename"]);
});

test("explicit PDF basenames accept the UTF-8 limit and remain exactly as requested", () => {
    const { destinationIssues } = require("../../../src/core/conversion-request.js");
    const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");
    const prefix = `a${"é".repeat(125)}`;
    const file = (name) => ({ kind: "file", path: `/output/${name}` });
    assert.deepEqual(destinationIssues(DEFAULT_SETTINGS, file("a.pdf")), []);
    assert.equal(destinationIssues(DEFAULT_SETTINGS, file("a.pdf\n"))[0].code, "destination-filename");
    assert.deepEqual(destinationIssues(DEFAULT_SETTINGS, file(`${prefix}.PDF`)), []);
    for (const name of [`${prefix}a.pdf`, "photo.pdf.backup"]) {
        assert.deepEqual(destinationIssues(DEFAULT_SETTINGS, file(name)), [{
            code: "destination-filename", stage: "request", params: {}, field: "destination.path",
            message: "Choose a complete PDF filename ending in .pdf.", messageId: "destinationFileRequired"
        }]);
    }
});

test("request-layer issues name each invalid destination and timestamp field", async () => {
    const { destinationIssues, resolvedDestination, requireTimestamp } = require("../../../src/core/conversion-request.js");
    const issueKeys = (issues) => issues.map(({ code, stage, field }) => [code, stage, field]);
    const conflicts = destinationIssues({ mode: "separate" }, { kind: "file", path: "/out" }, "20261130_010203");
    assert.deepEqual(issueKeys(conflicts), [
        ["destination-mode", "request", "destination"], ["destination-filename", "request", "destination.path"],
        ["destination-timestamp", "request", "timestamp"]
    ]);
    assert.deepEqual(destinationIssues({ mode: "combined" }, destination, "20261130_010203"), []);
    await assert.rejects(() => resolvedDestination({ kind: "file", path: "/?" }, () => { throw new PathRefusal(PATH_PROBLEM.syntax); }), (error) => {
        assert.deepEqual(issueKeys(error.issues), [["destination-path", "request", "destination.path"]]);
        return true;
    });
    assert.throws(() => requireTimestamp("20260230_080000"), (error) => {
        assert.deepEqual(issueKeys(error.issues), [["timestamp", "request", "timestamp"]]);
        assert.match(error.message, /YYYYMMDD_HHMMSS/u);
        return true;
    });
});

test("CLI settings refuse arrays and primitives and name invalid overrides by JSON key", () => {
    const { resolveSettings } = require("../../../src/core/conversion-request.js");
    for (const overrides of [[], true, 1, null]) {
        assert.throws(() => resolveSettings({ kind: "beside-sources" }, overrides), (error) => error.issues[0]?.code === "object");
    }
    assert.throws(() => resolveSettings({ kind: "beside-sources" }, { quality: "high" }), /`quality` must be a JSON number/u);
    assert.equal(resolveSettings({ kind: "beside-sources" }, { quality: 25 }).imageMetadata, "strip");
});

test("exact destinations infer mode and reject any explicit mode or invalid overridden layer", async (context) => {
    const file = settingsAt(context);
    const args = ["plan", "--output-dir", "folder", "--settings", file, "--quality", "25", "pic.png"];
    fs.writeFileSync(file, '{"quality":34}');
    assert.equal((await read(args)).settings.mode, "separate");
    fs.writeFileSync(file, '{"quality":"34"}');
    await assert.rejects(() => read(args), /JSON number/u);
    fs.writeFileSync(file, '{"mode":"separate"}');
    await assert.rejects(() => read(args), ({ issues: [issue] }) =>
        issue.code === "destination-mode" && issue.field === "mode" && /explicit destination determines the mode/u.test(issue.message));
});

test("a Stop while observing the destination keeps its cancellation kind", async () => {
    const { resolvedDestination } = require("../../../src/core/conversion-request.js");
    const { UserCanceled } = require("../../../src/core/errors.js");
    const canceled = new UserCanceled();
    await assert.rejects(() => resolvedDestination({ kind: "file", path: "out.pdf" }, () => { throw canceled; }), (error) => error === canceled);
});

test("the destination boundary maps declared path refusals and propagates an adapter defect", async () => {
    const { resolvedDestination } = require("../../../src/core/conversion-request.js");
    const target = { kind: "file", path: "report.pdf" };
    for (const [problem, wording] of [
        [PATH_PROBLEM.missing, /does not exist/u], [PATH_PROBLEM.unreadable, /could not be read/u],
        [PATH_PROBLEM.link, /could not be verified/u], [PATH_PROBLEM.unexaminable, /could not be verified/u]
    ]) {
        await assert.rejects(() => resolvedDestination(target, () => { throw new PathRefusal(problem); }),
            ({ issues: [issue] }) => issue.code === "destination-path" && issue.params.path === "report.pdf" && wording.test(issue.message));
    }
    const fault = new TypeError("broken destination observation");
    await assert.rejects(() => resolvedDestination(target, () => { throw fault; }), (error) => error === fault);
});

test("path observation evidence has stable kinds and retains the native cause", () => {
    assert.deepEqual(PATH_PROBLEM, {
        syntax: "syntax", missing: "missing", unreadable: "unreadable", link: "link", unexaminable: "unexaminable"
    });
    const native = new Error("Permission denied.");
    const problem = new PathRefusal("unreadable", native);
    assert.deepEqual([problem.message, problem.problem, problem.cause], ["unreadable", "unreadable", native]);
});
