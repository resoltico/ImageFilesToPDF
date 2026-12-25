"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate } = require("node:timers/promises");
const { checkRequiredTools } = require("../../../src/backend/tool-check.js");
const { UserCanceled } = require("../../../src/core/errors.js");
const { failedRun } = require("../../../src/core/outcomes.js");
const { windowsPlatformProblem } = require("../../../src/core/setup.js");
const { displayPath } = require("../../../src/core/display-path.js");
const ICC_MISSING = 'VipsOperation: class "icc_transform" not found';

function standardProbe([, action]) {
    return { status: 0, stdout: action === "--version" ? "vips-8.19.0" : "1" };
}

function fixture({ platform = "darwin", locate, run, sample, checkpoint } = {}) {
    const argv = [], budgets = [], checked = [], opened = [];
    const result = {
        platform, checkpoint: checkpoint ?? (() => undefined),
        locate(name) { checked.push(name); return locate ? locate(name) : { file: `/tools/${name}` }; },
        run(args, options) {
            argv.push(args);
            budgets.push(options?.timeoutMs);
            if (run) { return run(args); }
            return standardProbe(args);
        },
        withSample(inspect) { opened.push(true); return inspect(sample ?? { input: "/form/é.png", output: "/form/output.png", thumbnailUsable: () => true }); }
    };
    return { argv, opened, checked, budgets, result };
}

test("setup probes every required tool with the real input and flags before passing it to conversion", async () => {
    const { argv, opened, checked, budgets, result } = fixture();
    const observed = [];
    result.observe = ({ name, origin, status }) => observed.push([name, origin, status]);
    assert.deepEqual(await checkRequiredTools(result), { vips: "/tools/vips", vipsheader: "/tools/vipsheader" });
    assert.deepEqual(observed.toSorted(), [["vips", "discovery", "passed"], ["vipsheader", "discovery", "passed"]]);
    assert.deepEqual(checked, ["vips", "vipsheader"]);
    assert.equal(opened.length, 2);
    assert.deepEqual(budgets, [15000, 15000, 15000, 15000]);
    assert.deepEqual(argv, [
        ["/tools/vips", "--version"], ["/tools/vipsheader", "--version"],
        ["/tools/vips", "thumbnail", "/form/é.png", "/form/output.png", "10", "--size=down", "--output-profile", "srgb", "--fail-on=warning"],
        ["/tools/vipsheader", "-f", "width", "/form/é.png"]
    ]);
});
test("provenance reports only observed probes and separates selection from qualification", async () => {
    const selected = [];
    const { result } = fixture({
        locate: (name) => ({ file: `/chosen/${name}`, override: name === "vips" ? { path: "/chosen/vips" }
            : { variable: "IMAGE_FILES_TO_PDF_VIPSHEADER", value: "/chosen/vipsheader" } }),
        run: (args) => args[0].endsWith("vips") && args[1] !== "--version" ? { status: 8 } : standardProbe(args)
    });
    result.observe = (observation) => selected.push(observation);
    await checkRequiredTools(result, "inspection");
    assert.deepEqual(selected, [{ name: "vipsheader", origin: "override", version: "8.19.0", status: "passed" }]);
    await assert.rejects(() => checkRequiredTools(result, "conversion"));
    assert.deepEqual(selected.find(({ name }) => name === "vips"), { name: "vips", origin: "finder", version: "8.19.0", status: "failed" });
});
test("missing setup tools are reported together with the selected platform hint", async () => {
    for (const [platform, section] of [["darwin", "macos"], ["linux", "linux"], ["win32", "windows"]]) {
        const { argv, opened, result } = fixture({ platform, locate: () => ({ file: null }) });
        await assert.rejects(() => checkRequiredTools(result), (error) => {
            const outcome = failedRun(error);
            assert.equal(outcome.state, "setup-failed");
            assert.deepEqual(outcome.issues.map(({ code }) => code), ["tool-missing", "tool-missing", "install-hint"]);
            assert.deepEqual(outcome.issues.slice(0, 2).map(({ params }) => params), [{ name: "vips", cause: "missing" }, { name: "vipsheader", cause: "missing" }]);
            assert.deepEqual(outcome.issues[2].params, { platform, packages: ["libvips"] });
            assert.equal(outcome.issues[2].message,
                `Install libvips. See the installation guide (https://github.com/resoltico/ImageFilesToPDF#${section}).`);
            return true;
        });
        assert.deepEqual([argv, opened], [[], []]);
    }
});

test("explicit overrides do not fall back and native stderr stays diagnostic", async () => {
    const { checked, result } = fixture({
        locate: (name) => ({ file: name === "vips" ? null : `/tools/${name}`, override: { variable: `IMAGE_FILES_TO_PDF_${name.toUpperCase()}`, value: `/overrides/${name}` } }),
        run: () => ({ status: 1, stderr: "native diagnostic" })
    });
    await assert.rejects(() => checkRequiredTools(result), (error) => {
        assert.deepEqual(checked, ["vips", "vipsheader"]);
        assert.deepEqual(error.issues.map(({ code }) => code), ["override-invalid", "tool-unusable"]);
        assert.match(error.issues[0].message, /IMAGE_FILES_TO_PDF_VIPS="\/overrides\/vips"/u);
        assert.equal(error.issues[0].params.value, "/overrides/vips");
        assert.equal(error.issues[1].diagnostic.message, "native diagnostic");
        assert.equal(error.issues[1].params.cause, "failed");
        assert.doesNotMatch(error.message, /native diagnostic|installation guide/u);
        return true;
    });
});

test("startup failures keep their classification and report native evidence before any DLL fallback", async () => {
    const dll = { status: 0xC0000135, launchProblem: "missing-dll", settlement: "settled" };
    for (const [native, diagnostic, wording] of [
        [{ status: null }, "", /could not be started/u],
        [{ status: null, error: "spawn UNKNOWN", launchDiagnostic: { code: "UNKNOWN", errno: -4094 } }, "spawn UNKNOWN", /launch error code was UNKNOWN/u],
        [dll, "vips could not be started because a required Windows DLL could not be found.", /required Windows DLL/u],
        [{ ...dll, stderr: ICC_MISSING }, ICC_MISSING, /required Windows DLL/u]
    ]) {
        const { result } = fixture({ platform: "win32", run: (args) => args[1] === "thumbnail"
            ? { ...native, started: false } : standardProbe(args) });
        await assert.rejects(() => checkRequiredTools(result), ({ issues: [issue, hint], issues }) => {
            assert.deepEqual(issues.map(({ code }) => code), ["tool-unusable", "install-hint"]);
            const { status, launchDiagnostic } = native;
            assert.equal(issue.params.cause, "not-started");
            assert.ok(!Object.hasOwn(issue.params, "capability"));
            assert.match(issue.message, wording);
            assert.match(issue.message, /\/tools\/vips/u);
            assert.match(hint.message, /ImageFilesToPDF#windows/u);
            assert.deepEqual(issue.diagnostic, { tool: "vips", path: "/tools/vips", status, ...launchDiagnostic, message: diagnostic });
            return true;
        });
    }
});

test("an unavailable Windows helper produces one setup issue while retaining native evidence", () => {
    const diagnostic = { message: "PowerShell could not write its compiled assembly." };
    const outcome = failedRun(windowsPlatformProblem(diagnostic));
    assert.equal(outcome.state, "setup-failed");
    assert.deepEqual(outcome.issues.map(({ code }) => code), ["windows-platform"]);
    assert.deepEqual(outcome.issues[0].params, {});
    assert.equal(outcome.issues[0].diagnostic, diagnostic);
    assert.match(outcome.issues[0].message, /Windows PowerShell.*TEMP/u);
});

test("zero status without the required capability gives a setup problem for each backend", async () => {
    const { result } = fixture({
        run: (args) => args[1] === "--version" ? standardProbe(args) : { status: 0, stdout: "unexpected" },
        sample: { input: "/form/test.png", output: "/form/output.png", thumbnailUsable: () => false }
    });
    await assert.rejects(() => checkRequiredTools(result), ({ issues }) => {
        assert.deepEqual(issues.map(({ code }) => code), ["tool-unusable", "tool-unusable"]);
        assert.deepEqual(issues.map(({ params }) => params.cause), ["unrecognized-output", "unrecognized-output"]);
        return true;
    });
});

test("Stop is observed after a native setup probe settles", async () => {
    let settled = false;
    const { result, checked } = fixture({
        async run() { await Promise.resolve(); settled = true; return { status: 1 }; },
        checkpoint() { if (settled) { throw new UserCanceled(); } }
    });
    await assert.rejects(() => checkRequiredTools(result), UserCanceled);
    assert.deepEqual(checked, ["vips", "vipsheader"]);
});

test("a platform without its own installation section points to the overview", async () => {
    for (const [platform, guide] of [["freebsd", "#installing-the-tools"], ["linux", "#linux"]]) {
        const { result } = fixture({ platform, locate: () => ({ file: null }) });
        const issues = await checkRequiredTools(result).then(() => assert.fail("setup must fail"), (error) => error.issues);
        assert.deepEqual(issues.map(({ code }) => code), ["tool-missing", "tool-missing", "install-hint"]);
        assert.deepEqual(issues[2].params, { platform, packages: ["libvips"] });
        assert.ok(issues[2].message.endsWith(`ImageFilesToPDF${guide}).`), issues[2].message);
    }
});

test("setup requires status, native error and feature evidence independently", async () => {
    const cases = [
        [{ status: 1, stdout: "1" }, "vipsheader", "failed"],
        [{ status: 0, error: "spawn reported an error", stdout: "1" }, "vipsheader", "failed"],
        [{ status: 0, stdout: "16" }, "vipsheader", "unrecognized-output"],
        [{ status: 0, stdout: "1", settlement: "uncertain" }, "vipsheader", "failed"],
        [{ status: 0, error: "Backend failed to settle." }, "vips", "failed"],
        [{ status: null, cause: "timeout" }, "vips", "timed-out"]
    ];
    for (const [failed, tool, cause] of cases) {
        const { result } = fixture({
            run: (args) => args[1] !== "--version" && args[0].endsWith(`/${tool}`) ? failed : standardProbe(args)
        });
        await assert.rejects(() => checkRequiredTools(result), ({ issues }) =>
            issues.length === 1 && issues[0].code === "tool-unusable" && issues[0].params.name === tool && issues[0].params.cause === cause);
    }
});

test("setup checks Stop before executable discovery", async () => {
    const { result, checked, argv } = fixture({ checkpoint() { throw new UserCanceled(); } });
    await assert.rejects(() => checkRequiredTools(result), UserCanceled);
    assert.deepEqual([checked, argv], [[], []]);
});

test("one missing automatic tool gives one hint for precisely that package", async () => {
    const { result } = fixture({ locate: (name) => ({ file: name === "vips" ? null : `/tools/${name}` }) });
    await assert.rejects(() => checkRequiredTools(result), ({ issues }) => {
        assert.deepEqual(issues, [
            { code: "tool-missing", stage: "setup", params: { name: "vips", cause: "missing" }, message: "vips could not be found.", messageId: "toolMissing" },
            { code: "install-hint", stage: "setup", params: { platform: "darwin", packages: ["libvips"] },
                message: "Install libvips. See the installation guide (https://github.com/resoltico/ImageFilesToPDF#macos).", messageId: "toolInstall",
                messageParams: { packages: "libvips", guide: "https://github.com/resoltico/ImageFilesToPDF#macos" } }
        ]);
        return true;
    });
});

test("vips is judged by its output file and vipsheader by its answer", async () => {
    // vips prints nothing useful; only the file it writes shows it worked.
    const answers = { vipsheader: "1", vips: "" };
    const quietVips = fixture({ run: (args) => (args[1] === "--version" ? standardProbe(args) : { status: 0, stdout: answers[args[0].split("/").pop()] }) });
    assert.equal((await checkRequiredTools(quietVips.result)).vips, "/tools/vips");
    const invalidThumbnail = fixture({
        sample: { input: "/sample/input.png", output: "/sample/output.png", thumbnailUsable: () => Promise.resolve(false) }
    });
    await assert.rejects(() => checkRequiredTools(invalidThumbnail.result), ({ issues: [issue] }) =>
        issue.params.name === "vips" && issue.params.cause === "unrecognized-output");
    const wrongAnswer = fixture({ run: (args) => (args[0].endsWith("/vipsheader") && args[1] !== "--version" ? { status: 0, stdout: "2" } : standardProbe(args)) });
    await assert.rejects(() => checkRequiredTools(wrongAnswer.result), (error) => {
        assert.deepEqual(failedRun(error).issues.map(({ params }) => params.name).filter(Boolean), ["vipsheader"]);
        return true;
    });
});

test("setup starts all probes before observing Stop or reporting diagnostics", async () => {
    const events = [], probes = new Map();
    const { result, argv, opened } = fixture({
        run([program, action]) {
            if (action !== "--version") { return { status: 0, stdout: "1" }; }
            const pending = Promise.withResolvers();
            probes.set(program, pending);
            return pending.promise;
        },
        checkpoint() { events.push("checkpoint"); }
    });
    let done = false;
    const pending = checkRequiredTools(result).catch((error) => error).finally(() => { done = true; });
    await Promise.resolve();
    assert.deepEqual(argv, [["/tools/vips", "--version"], ["/tools/vipsheader", "--version"]]);
    probes.get("/tools/vipsheader").resolve({ status: 1 });
    await setImmediate();
    assert.equal(done, false);
    probes.get("/tools/vips").resolve({ status: 1 });
    const error = await pending;
    assert.deepEqual(opened, [], "failed version probes must not open setup samples");
    assert.deepEqual(error.issues.map((issue) => issue.params.name), ["vips", "vipsheader"]);
    assert.deepEqual(events, ["checkpoint", "checkpoint"]);
});

test("advisory planning qualifies only its image header capability", async () => {
    const { result, checked, argv, opened } = fixture({ locate: (name) => ({ file: name === "vipsheader" ? "/tools/vipsheader" : null }) });
    assert.deepEqual(await checkRequiredTools(result, "inspection"), { vipsheader: "/tools/vipsheader" });
    assert.deepEqual(checked, ["vipsheader"]);
    assert.deepEqual(argv, [["/tools/vipsheader", "--version"], ["/tools/vipsheader", "-f", "width", "/form/é.png"]]);
    assert.equal(opened.length, 1);
    await assert.rejects(() => checkRequiredTools(result), ({ issues }) =>
        issues[0].params.name === "vips" && issues[1].code === "install-hint");
});

test("only an uncertain writer retains the private setup sample", async () => {
    for (const [supportRetention, settlement, expected] of [[true, "uncertain", [0]], [false, "uncertain", []], [true, "settled", []]]) {
        const reported = [], retained = [];
        const { result } = fixture({
            run: (args) => args[1] === "--version"
                ? standardProbe(args)
                : { status: 1, error: "Native probe failed.", settlement }
        });
        let sampleIndex = 0;
        result.withSample = (inspect) => {
            const index = sampleIndex;
            sampleIndex += 1;
            return inspect({ input: "/sample/input.png", output: "/sample/output.png", thumbnailUsable: () => assert.fail("A failed writer has no qualified output."),
                ...(supportRetention ? { retain: () => retained.push(index) } : {}) });
        };
        result.observe = ({ name }, unused, scratchRetained) => reported.push([name, scratchRetained]);
        await assert.rejects(() => checkRequiredTools(result), ({ issues }) =>
            issues[0].params.name === "vips" && issues[1].params.name === "vipsheader");
        assert.deepEqual(retained, expected);
        assert.deepEqual(reported, [["vips", expected.length > 0 ? true : undefined], ["vipsheader", undefined]]);
    }
});
test("an unexpected probe fault escapes setup only after the remaining probes settle", async () => {
    const commandFault = new Error("The tool probe adapter failed.");
    const remaining = Promise.withResolvers();
    const observations = [];
    const { result } = fixture({ run([tool, action]) {
        if (tool.endsWith("/vips")) { throw commandFault; }
        if (action === "--version") { return remaining.promise; }
        return { status: 0, stdout: "1" };
    } });
    result.observe = (tool) => observations.push(tool);
    let completed = false;
    const pending = checkRequiredTools(result).catch((error) => { completed = true; return error; });
    await Promise.resolve();
    assert.equal(completed, false);
    remaining.resolve({ status: 0, stdout: "vips-8.19.0" });
    assert.equal(await pending, commandFault);
    assert.deepEqual(observations[0], { name: "vips", origin: "discovery", version: null, status: "unconfirmed" });
});
test("advisory header inspection requires a version banner and a successful command independently", async () => {
    const valid = "vips-12.18.25\n";
    for (const stdout of [valid, "vips-8.19.0-build\n"]) {
        const successful = fixture({ run: ([, action]) => ({ status: 0, stdout: action === "--version" ? stdout : "1" }) });
        assert.deepEqual(await checkRequiredTools(successful.result, "inspection"), { vipsheader: "/tools/vipsheader" });
    }
    for (const response of [
        { status: 1, stdout: valid },
        { status: 0, stdout: valid, error: "spawn failed" },
        { status: 0, stdout: `unexpected ${valid}` },
        { status: 0, stdout: "vips-8.18.x" },
        { status: 0, stdout: "vips-8.19.0unexpected" }
    ]) {
        const { result, opened } = fixture({ run: () => response });
        await assert.rejects(() => checkRequiredTools(result, "inspection"), ({ issues }) =>
            issues[0].code === "tool-unusable" && issues[0].params.name === "vipsheader");
        assert.deepEqual(opened, []);
    }
});

test("a confirmed ICC refusal preserves the setup contract and renders the selected path safely", async () => {
    const path = "/tools/é-\u202e-\u05d0-\n/vips";
    for (const [override, code, location, rendered] of [
        [undefined, "tool-unusable", { path }, displayPath(path)],
        [{ path }, "chosen-executable-invalid", { path }, displayPath(path)],
        [{ variable: "IMAGE_FILES_TO_PDF_VIPS", value: path }, "tool-unusable", { variable: "IMAGE_FILES_TO_PDF_VIPS", value: path }, displayPath(JSON.stringify(path))]
    ]) {
        const lineEnding = override?.path ? "\r\n" : "\n";
        const stderr = `first line${lineEnding}${ICC_MISSING}${lineEnding}`;
        const { result } = fixture({
            locate: (name) => name === "vips" ? { file: path, override } : { file: `/tools/${name}` },
            run: (args) => args[1] === "thumbnail" ? { status: 1, stderr, settlement: "settled" } : standardProbe(args)
        });
        await assert.rejects(() => checkRequiredTools(result), ({ issues: [issue] }) => {
            assert.equal(issue.code, code);
            assert.equal(issue.stage, "setup");
            assert.deepEqual(issue.params, { name: "vips", cause: "failed", capability: "icc-color-management", ...location });
            assert.deepEqual(issue.diagnostic, { tool: "vips", path, status: 1, message: stderr });
            assert.ok(issue.message.includes(rendered), issue.message);
            assert.ok(issue.message.endsWith("ICC color management is unavailable. Install or select an ICC-capable libvips build. If building on Debian, install liblcms2-dev and configure Meson with -Dlcms=enabled."));
            assert.doesNotMatch(issue.message, /VipsOperation|\u202e|\n/u);
            return true;
        });
    }
});

test("only the exact settled nonzero thumbnail failure establishes missing ICC support", async () => {
    const native = { status: 1, stderr: `${ICC_MISSING}\n`, settlement: "settled" };
    for (const [verb, changes, cause] of [
        ["thumbnail", { stderr: `prefix ${ICC_MISSING}` }, "failed"],
        ["thumbnail", { stderr: "", stdout: ICC_MISSING }, "failed"],
        ["thumbnail", { status: null }, "failed"],
        ["thumbnail", { status: 1.5 }, "failed"],
        ["thumbnail", { status: 0, error: "spawn failed" }, "failed"],
        ["thumbnail", { error: "launch failed" }, "failed"],
        ["thumbnail", { settlement: "uncertain" }, "failed"],
        ["thumbnail", { cause: "timeout" }, "timed-out"],
        ["thumbnail", { cause: "canceled" }, "failed"],
        ["--version", {}, "failed"]
    ]) {
        const { result } = fixture({ run: (args) =>
            args[0] === "/tools/vips" && args[1] === verb ? { ...native, ...changes } : standardProbe(args) });
        await assert.rejects(() => checkRequiredTools(result), ({ issues: [issue] }) => {
            assert.deepEqual(issue.params, { name: "vips", cause });
            assert.doesNotMatch(issue.message, /ICC/u);
            return true;
        });
    }
});

test("the ICC diagnostic line from a successful thumbnail or from the header reader does not establish missing ICC", async () => {
    const success = fixture({ run: (args) => args[1] === "thumbnail"
        ? { status: 0, settlement: "settled", stderr: ICC_MISSING } : standardProbe(args) });
    assert.equal((await checkRequiredTools(success.result)).vips, "/tools/vips");
    const header = fixture({ run: (args) => args[1] === "-f"
        ? { status: 1, settlement: "settled", stderr: ICC_MISSING } : standardProbe(args) });
    await assert.rejects(() => checkRequiredTools(header.result, "inspection"), ({ issues: [issue] }) =>
        issue.params.name === "vipsheader" && issue.params.cause === "failed" && !Object.hasOwn(issue.params, "capability"));
});

test("advisory planning distinguishes a header sample timeout from Stop", async () => {
    const timeout = fixture({ run: (args) => args[1] === "-f"
        ? { status: null, cause: "timeout", settlement: "uncertain" } : standardProbe(args) });
    await assert.rejects(() => checkRequiredTools(timeout.result, "inspection"), ({ issues: [issue] }) =>
        issue.code === "tool-unusable" && issue.params.name === "vipsheader" && issue.params.cause === "timed-out");
    let stopped = false;
    const canceled = fixture({
        run(args) {
            if (args[1] === "--version") { return standardProbe(args); }
            stopped = true;
            return { status: null, cause: "canceled", settlement: "uncertain" };
        },
        checkpoint() { if (stopped) { throw new UserCanceled(); } }
    });
    await assert.rejects(() => checkRequiredTools(canceled.result, "inspection"), UserCanceled);
    assert.equal(canceled.opened.length, 1);
});

test("setup refuses below-floor libvips tools before opening samples", async () => {
    for (const [capability, oldTool] of [["inspection", "vipsheader"], [undefined, "vips"], [undefined, "vipsheader"]]) {
        const { result, argv } = fixture({ run: ([tool, action]) => {
            if (action === "--version") {
                return { status: 0, stdout: tool.endsWith(`/${oldTool}`) ? "vips-8.18.8" : "vips-8.19.0" };
            }
            return { status: 0, stdout: "1" };
        } });
        await assert.rejects(() => checkRequiredTools(result, capability), ({ issues }) =>
            issues[0].code === "tool-unusable" && issues[0].params.name === oldTool &&
            issues[0].message.includes("8.19.0"));
        assert.deepEqual(argv.filter(([tool]) => tool.endsWith(`/${oldTool}`)), [[`/tools/${oldTool}`, "--version"]]);
    }
});
