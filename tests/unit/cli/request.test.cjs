"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { PathRefusal, PATH_PROBLEM } = require("../../../src/core/path-refusal.js");
const { pathToFileURL } = require("node:url");
const { temporaryDirectory } = require("../fixture-temporary.cjs");

function read(args) {
    const { cliInvocation } = require("../../../src/cli/request.js");
    const { parseArgs } = require("../../../src/cli/grammar.js");
    return cliInvocation(parseArgs(args), new AbortController().signal);
}
const destination = { kind: "beside-sources", mode: "combined" };

function settingsAt(context) {
    const folder = temporaryDirectory("iftp-request-test-");
    context.after(() => folder[Symbol.dispose]());
    return path.join(folder.path, "settings with ü.json");
}

test("human settings layer defaults, a file URL and individual flags", async (context) => {
    const file = settingsAt(context);
    fs.writeFileSync(file, '\uFEFF{"schemaVersion":1,"settings":{"quality":64,"imageMetadata":"preserve"}}');
    const args = ["plan", "--settings", pathToFileURL(file).href, "--quality", "92", "--paper-size", "Letter",
        "--beside-sources", "--timestamp", "20261130_010203", "--", "-front.jpg"];
    const request = await read(args);
    assert.deepEqual(request.inputItems, ["-front.jpg"]);
    assert.deepEqual(request.settings, { imageMetadata: "preserve", paperSize: "Letter", orientation: "Portrait", marginPercent: "0",
        resolutionLimit: 300, quality: 92, background: "#FFFFFF" });
    assert.equal(request.destination.timestamp, "20261130_010203");
    assert.equal(request.order, "natural");
    assert.equal(request.recursive, false);
    assert.deepEqual(request.destination, { ...destination, timestamp: "20261130_010203" });
    for (const contents of ['{"quality":"high"}', '{"timestamp":"20261130_010203"}', '{"background":64}', '{"unknown":true}']) {
        fs.writeFileSync(file, `{"schemaVersion":1,"settings":${contents}}`);
        await assert.rejects(() => read(args), (error) => error.issues[0].stage === "settings");
    }
});

test("machine and human transports normalize equivalent requests", async (context) => {
    const file = settingsAt(context);
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: ["one.jpg", "two.jpg"],
        destination: { kind: "file", path: "case/out.pdf" }, order: "given", allowPartial: true }));
    const human = await read(["convert", "--output", "case/out.pdf", "--order", "given", "--allow-partial", "one.jpg", "two.jpg"]);
    assert.deepEqual(await read(["machine", "convert", "--request", file]), { ...human, verifiedPathText: true });
});

test("machine request reports field errors collectively where validated together", async (context) => {
    const file = settingsAt(context);
    const original = { schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout", inputs: ["one.jpg"], destination };
    for (const [override, code] of [[{ inputs: [] }, "request-inputs"], [{ order: "unknown" }, "request-order"],
        [{ recursive: "false" }, "request-type"], [{ settings: null }, "object"], [{ destination: { ...destination, timestamp: "20260230_010203" } }, "timestamp"],
        [{ destination: { ...destination, path: "out.pdf" } }, "request-field"]]) {
        fs.writeFileSync(file, JSON.stringify({ ...original, ...override }));
        await assert.rejects(() => read(["machine", "plan", "--request", file]), (error) => error.issues[0].code === code);
    }
});

test("usage shows the supported settings and defaults", () => {
    const { usage } = require("../../../src/cli/request.js");
    assert.equal(usage().split("\n").filter((line) => line.startsWith("  --mode ")).length, 1);
    assert.match(usage(), /--image-metadata preserve\|strip \(default strip\)/u);
    assert.match(usage(), /--resolution-limit 72–1017 \(default 300\)/u);
    assert.match(usage(), /--output .*--order given front\.jpg \.\/-rear\.jpg/u);
    assert.throws(() => read(["--wrong"]), /Run image-files-to-pdf --help/u);
});

test("exact Finder drafts validate one filename component at the engine", async () => {
    const { destinationIssues, resolvedDestination } = require("../../../src/core/conversion-request.js");
    const folder = "/case";
    const file = (filename) => ({ kind: "file", folder, filename });
    for (const name of ["bad/path.pdf", "bad\nname.pdf", ".pdf", "name"]) {
        await assert.rejects(() => resolvedDestination(file(name), (value) => value, true), ({ issues: [issue] }) =>
            issue.code === "destination-filename" && issue.field === "filename");
    }
    await assert.rejects(() => resolvedDestination(file(`${"a".repeat(252)}.pdf`), (value) => value, true),
        ({ issues: [issue] }) => issue.code === "name-too-long" && issue.field === "filename");
    const filename = "literal %2F e\u0301.PDF";
    assert.deepEqual(await resolvedDestination(file(filename), (value) => value, true), { kind: "file", path: `${folder}/${filename}` });
    assert.equal(destinationIssues({ kind: "file", path: "/out/a.pdf/" })[0].code, "destination-filename");
});

test("explicit PDF basenames accept the UTF-8 limit and remain exactly as requested", () => {
    const { destinationIssues } = require("../../../src/core/conversion-request.js");
    const prefix = `a${"é".repeat(125)}`;
    const file = (name) => ({ kind: "file", path: `/output/${name}` });
    assert.deepEqual(destinationIssues(file("a.pdf")), []);
    assert.equal(destinationIssues(file("a.pdf\n"))[0].code, "destination-filename");
    assert.deepEqual(destinationIssues(file(`${prefix}.PDF`)), []);
    assert.equal(destinationIssues(file(`${prefix}a.pdf`))[0].code, "name-too-long");
    assert.equal(destinationIssues(file("photo.pdf.backup"))[0].code, "destination-filename");
    assert.deepEqual(destinationIssues(file(`${"資".repeat(251)}.pdf`), (name) => name.length), []);
    assert.equal(destinationIssues(file(`${"資".repeat(252)}.pdf`), (name) => name.length)[0].code, "name-too-long");
});

test("timestamp requires combined automatic placement and a valid civil date", () => {
    const { requireDestination } = require("../../../src/core/conversion-request.js");
    assert.throws(() => requireDestination({ ...destination, mode: "separate", timestamp: "20261130_010203" }),
        ({ issues: [issue] }) => issue.code === "destination-timestamp");
    assert.throws(() => requireDestination({ ...destination, timestamp: "20260230_080000" }),
        ({ issues: [issue] }) => issue.code === "timestamp" && issue.stage === "request" && issue.field === "destination.timestamp");
});

test("exact destinations infer mode and reject any explicit mode or invalid overridden layer", async (context) => {
    const file = settingsAt(context);
    const args = ["plan", "--output-dir", "folder", "--settings", file, "--quality", "25", "pic.png"];
    fs.writeFileSync(file, '{"schemaVersion":1,"settings":{"quality":34}}');
    assert.deepEqual((await read(args)).destination, { kind: "directory", path: "folder" });
    fs.writeFileSync(file, '{"schemaVersion":1,"settings":{"quality":"34"}}');
    await assert.rejects(() => read(args), /JSON number/u);
    fs.writeFileSync(file, '{"schemaVersion":1,"settings":{"mode":"separate"}}');
    await assert.rejects(() => read(args), ({ issues: [issue] }) =>
        issue.code === "unknown" && issue.field === "mode" && issue.message === `In settings file ${file}: "mode" is not a recognized setting.`);
    fs.writeFileSync(file, '{"schemaVersion":1,"settings":{}}');
    await assert.rejects(() => read([...args, "--mode", "separate"]), /explicit destination determines the mode/u);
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
    for (const [problem, code, stage, wording] of [
        [PATH_PROBLEM.syntax, "destination-path", "request", /unambiguous local path/u],
        [PATH_PROBLEM.missing, "destination-missing", "request", /does not exist/u],
        [PATH_PROBLEM.notDirectory, "destination-not-folder", "request", /not a folder/u],
        [PATH_PROBLEM.invalidCharacters, "invalid-path-characters", "request", /characters a file or folder/u],
        [PATH_PROBLEM.ambiguousColon, "ambiguous-colon-path", "request", /Prefix a local path with \.\//u],
        [PATH_PROBLEM.unreadable, "destination-unreadable", "planning", /could not be read/u],
        [PATH_PROBLEM.notWritable, "destination-denied", "planning", /permission to save/u],
        [PATH_PROBLEM.link, "destination-path", "request", /could not be verified/u],
        [PATH_PROBLEM.unexaminable, "destination-unavailable", "planning", /could not be verified/u]
    ]) {
        await assert.rejects(() => resolvedDestination(target, () => { throw new PathRefusal(problem); }),
            ({ issues: [issue] }) => issue.code === code && issue.stage === stage &&
                issue.field === (stage === "request" ? "destination.path" : undefined) &&
                issue.params.path === "report.pdf" && wording.test(issue.message));
    }
    const fault = new TypeError("broken destination observation");
    await assert.rejects(() => resolvedDestination(target, () => { throw fault; }), (error) => error === fault);
});

test("the destination boundary distinguishes raw filename text from a valid machine path", async () => {
    const { modeFor, validDestination, requireDestination, resolvedDestination } = require("../../../src/core/conversion-request.js");
    const file = (folder, filename) => ({ kind: "file", folder, filename });
    assert.equal(modeFor(undefined), undefined);
    assert.equal(modeFor({ kind: "unknown" }), undefined);
    assert.equal(modeFor({ kind: "file", path: "out.PDF" }), "combined");
    assert.equal(modeFor({ kind: "directory", path: "/out" }), "separate");
    assert.equal(modeFor({ kind: "beside-sources", mode: "separate" }), "separate");
    assert.equal(validDestination(file("/out", ""), true), true);
    for (const draft of [file("", "report.pdf"), file(9, "report.pdf"), file("/out", 9), file("/out", undefined)]) {
        assert.equal(validDestination(draft, true), false);
    }
    for (const input of ["", 9, null, undefined]) {
        assert.throws(() => requireDestination({ kind: "file", path: input }), (error) =>
            error.issues[0].code === "destination-path" && error.issues[0].field === "destination.path");
    }
    await assert.rejects(() => resolvedDestination(file("/out", ""), (value) => value, true),
        (error) => error.issues[0].code === "destination-filename" && error.issues[0].field === "filename");
    assert.deepEqual(await resolvedDestination(file("/out///", "annex.PDF"), (value) => value, true),
        { kind: "file", path: "/out/annex.PDF" });
});

test("help and an attached flag value use the CLI grammar's own instructions", () => {
    const { parseArgs } = require("../../../src/cli/grammar.js");
    const { usage } = require("../../../src/cli/request.js");
    assert.equal(parseArgs(["help"]).kind, "help");
    assert.equal(parseArgs(["plan", "--help"]).kind, "help");
    assert.equal(parseArgs(["plan", "--output=x.pdf", "photo.png"]).problem,
        "Write --output and its value as separate arguments.");
    assert.doesNotMatch(usage(), /also accepted in settings/u);
    assert.match(usage(), /--background RRGGBB or #RRGGBB \(default #FFFFFF\)/u);
});

test("settings envelope and parse errors identify their file", async (context) => {
    const file = settingsAt(context);
    for (const [text, code, detail] of [
        ['{"quality":34}', "settings-envelope", /Wrap the page settings/u],
        ['{"schemaVersion":1}', "settings-envelope", /Wrap the page settings/u],
        ['{"schemaVersion":2,"settings":{}}', "settings-version", /Use settings file schema version 1/u],
        ['{"schemaVersion":1,"settings":{},"paperSize":"A4"}', "settings-field", /Unknown settings file field "paperSize"/u],
        ['{"schemaVersion":1,"settings":{"quality":1,"qualit\\u0079":2}}', "duplicate-key", /Duplicate JSON key "quality"/u]
    ]) {
        fs.writeFileSync(file, text);
        await assert.rejects(() => read(["plan", "--output", "result.pdf", "--settings", file, "photo.png"]),
            ({ issues: [issue] }) => issue.code === code && issue.message.startsWith(`In settings file ${file}: `) && detail.test(issue.message));
        assert.equal(fs.readFileSync(file, "utf8"), text);
    }
});

test("decimal millimetre flags replace both file dimensions without rounding", async (context) => {
    const file = settingsAt(context);
    fs.writeFileSync(file, '{"schemaVersion":1,"settings":{"paperSize":"Custom","customWidthMicrometres":100000,"customHeightMicrometres":150000}}');
    const args = ["plan", "--output", "target.pdf", "--settings", file, "photo.png"];
    const request = await read([...args, "--custom-width-mm", "25.001", "--custom-height-mm", "1000"]);
    assert.equal(request.settings.customWidthMicrometres, 25001);
    assert.equal(request.settings.customHeightMicrometres, 1000000);
    await assert.rejects(() => read([...args, "--custom-width-mm", "25.001"]), /Supply both custom paper dimensions/u);
    await assert.rejects(() => read([...args, "--custom-width-mm", "25.0001", "--custom-height-mm", "1000"]), /at most three decimal places/u);
});
