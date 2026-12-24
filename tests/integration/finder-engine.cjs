"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { promisify } = require("node:util");
const { execFile, execFileSync } = require("node:child_process");
const { verifySessionFaults, verifyExactPreview, verifyExplicitConsent, verifyMissingApproval, recoverInterrupted } = require("./lib/finder-outcomes.cjs");
const { shellLiteral } = require("./lib/shell-literal.cjs");
const { build } = require("esbuild");
const root = path.resolve(__dirname, "../..");
function makeFixtures(folder) {
    const home = path.join(folder, "home");
    const temporaryDirectory = path.join(folder, "launch");
    const photos = path.join(folder, "photos");
    const refused = path.join(folder, "refused.txt");
    const ambient = path.join(folder, "ambient");
    const marker = path.join(folder, "ambient-executed");
    fs.mkdirSync(home);
    fs.mkdirSync(temporaryDirectory, { mode: 0o700 });
    fs.mkdirSync(photos);
    fs.mkdirSync(ambient);
    fs.writeFileSync(path.join(ambient, "vips"), `#!/bin/sh\n/bin/touch ${shellLiteral(marker)}\nexit 1\n`, { mode: 0o700 });
    fs.writeFileSync(refused, "This entry cannot convert.");
    const photo = path.join(photos, "visible.png");
    execFileSync("vips", ["black", photo, "64", "48", "--bands", "3"]);
    fs.copyFileSync(photo, path.join(photos, "visible 2.png"));
    fs.copyFileSync(photo, path.join(photos, "visible 3.png"));
    for (const name of ["project.xcodeproj", "song.band", "library.photoslibrary"]) {
        const bundle = path.join(photos, name);
        fs.mkdirSync(bundle);
        fs.copyFileSync(photo, path.join(bundle, "inner.png"));
    }
    return { home, temporaryDirectory, photos, refused, ambient, marker };
}
async function buildHarness(folder, engineBundle, plugins = []) {
    const probe = path.join(folder, "finder-probe.jxa");
    const contents = `
        const { consentEditor } = require("./tests/integration/lib/finder-consent.js");
        const { runQuickAction } = require("./src/finder/quick-action/main.js");
        const { engineSession } = require("./src/finder/quick-action/engine-client.js");
        const { executableMemory } = require("./src/finder/quick-action/executable-choice.js");
        const { answerSettings } = require("./tests/integration/lib/settings-answers.js");
        const { progressText } = require("./src/core/progress.js");
        const { dirname, basename } = require("./src/core/paths.js");
        const { DEFAULT_SETTINGS } = require("./src/core/settings.js");
        const bundle = ${JSON.stringify(engineBundle)};
        function run([temporaryDirectory, photos, refused, configuration]) {
            const { node, alternate, domain, choices = {}, directories, settingsScenario, exactDestination, consent, missingPreview } = JSON.parse(configuration);
            const events = [];
            const progressEvents = [];
            const offers = [];
            const settingsProbe = { forms: 0, lists: 0, prompts: [], confirmed: 0 };
            const previews = [];
            const consentEvents = [];
            let engineReceipt = null;
            let receipt = null;
            const progress = { diagnostics: [], pause() {}, close() {},
                progress(event) {
                    const { wording, detailText } = progressText(event);
                    events.push(wording);
                    progressEvents.push([wording, event.done, detailText]);
                }, stopped() { return false; } };
            const selected = alternate ? { ...bundle, filename: "engine-wrong.cjs", source: alternate } : bundle;
            const ports = {
                application: () => null, openProgress: () => progress,
                review(app, context) { events.push(["review", context.rejected.length]); },
                settings(app, context, exchange) {
                    events.push(["settings", context.count]);
                    return settingsScenario ? answerSettings(settingsScenario, context, settingsProbe, exchange) : DEFAULT_SETTINGS;
                },
                runEngine(items, hooks, chosen) {
                    const preview = missingPreview ? undefined : hooks.preview ?? ((unused, issues) => issues.length === 0);
                    engineReceipt = engineSession(selected, items, { ...hooks, preview }, { chosen: node ? { node, ...chosen } : chosen, directories, temporaryDirectory });
                    return engineReceipt;
                },
                result(app, result) { receipt = result; }
            };
            if (exactDestination) {
                ports.conversionForm = () => ({
                    destination: () => ({ kind: "file", folder: dirname(exactDestination), filename: basename(exactDestination) }),
                    preview(plan, issues) {
                        previews.push({ plan, issues });
                        return issues.length === 0;
                    }
                });
            }
            if (consent) {
                const editor = consentEditor(consent, consentEvents);
                ports.settings = editor.settings;
                ports.conversionForm = () => editor;
            }
            if (domain) {
                ports.executableMemory = () => executableMemory(domain);
                ports.chooseExecutable = (app, name, report) => {
                    offers.push({ name, issues: report.issues });
                    return choices[name];
                };
            }
            const items = consent ? [consent.source] : (settingsScenario ? [photos + "/visible.png"] : [photos, refused]);
            const returned = runQuickAction(items, ports);
            if (returned !== undefined) throw new Error("The Finder handler returned a Shortcuts result.");
            return JSON.stringify({ receipt, events, progressEvents, offers, engineReceipt, settingsProbe, previews, consentEvents });
        }
        module.exports = { run };
    `;
    await build({ stdin: { contents, resolveDir: root }, outfile: probe, bundle: true, platform: "neutral", plugins,
        format: "iife", globalName: "FinderProbe", target: "safari15.4",
        footer: { js: "function run(input) { return FinderProbe.run(input); }" } });
    return probe;
}
function invocation(probe, { home, temporaryDirectory, photos, refused, ambient }, options) {
    const configuration = JSON.stringify({ node: process.execPath, ...options });
    return ["/usr/bin/osascript", ["-l", "JavaScript", probe, temporaryDirectory, photos, refused, configuration],
        { encoding: "utf8", timeout: 45000, env: { ...process.env, HOME: home, PATH: `${ambient}:/usr/bin:/bin:/usr/sbin:/sbin` } }];
}
function invoke(probe, fixture, options = {}) {
    return JSON.parse(execFileSync(...invocation(probe, fixture, options)));
}
function verifyProgress(events, names) {
    const encoding = events.filter(([phase, done]) => phase === "Preparing" && done < names.length);
    assert.deepEqual(encoding, names.map((name, index) => ["Preparing", index, `${index + 1} of 3 — ${name}`]));
    const capturing = events.filter(([phase]) => phase === "Capturing and checking images");
    assert.ok(capturing.length > 0 && capturing.every(([, done, detail]) => detail === `${done} of 3`), JSON.stringify(capturing));
    const pdfPhases = new Set(["Creating PDF", "Validating PDF", "Saving PDF"]);
    assert.ok(!events.some(([phase]) => phase === "Assembling PDF"), "A sole part requires no merge.");
    const pdfEvents = events.filter(([phase]) => pdfPhases.has(phase));
    assert.deepEqual(new Set(pdfEvents.map(([phase]) => phase)), pdfPhases);
    assert.ok(pdfEvents.every(([, , detail]) => detail === ""), JSON.stringify(pdfEvents));
}

function verifyConversion({ receipt, events, progressEvents }) {
    assert.equal(receipt.state, "incomplete", JSON.stringify(receipt));
    const names = ["visible 2.png", "visible 3.png", "visible.png"];
    assert.deepEqual(receipt.documents[0].sources.map((source) => path.basename(source)), names);
    assert.equal(receipt.documents[0].pages, 3);
    assert.deepEqual(events.filter(Array.isArray), [["review", 1], ["settings", 3]]);
    assert.equal(events.at(-1), "Saved");
    verifyProgress(progressEvents, names);
    const [{ output }] = receipt.documents;
    execFileSync("pdfcpu", ["validate", "--conf", "disable", "--mode=strict", output]);
    execFileSync("qpdf", ["--check", output]);
}
function verifyInvocationFiles(probe, fixture, bundle, recoveryTools) {
    const cache = path.join(fixture.home, "Library/Application Support/Image Files to PDF/Engine/Builds");
    const engine = path.join(cache, bundle.filename);
    const old = 'throw new Error("Unowned cached engine was launched.");';
    fs.mkdirSync(cache, { recursive: true });
    fs.writeFileSync(engine, old);
    const stale = path.join(cache, "engine-owned-stale.cjs");
    const linked = path.join(cache, "engine-link.cjs");
    fs.writeFileSync(stale, "Owned stale file.");
    fs.symlinkSync(fixture.refused, linked);
    verifyConversion(invoke(probe, fixture));
    assert.deepEqual(fs.readdirSync(fixture.temporaryDirectory), []);
    verifyConversion(recoverInterrupted(fixture, recoveryTools, () => invoke(probe, fixture, { directories: [recoveryTools] })));
    assert.deepEqual(fs.readdirSync(fixture.temporaryDirectory), []);
    assert.equal(fs.readFileSync(engine, "utf8"), old);
    assert.equal(fs.readFileSync(stale, "utf8"), "Owned stale file.");
    assert.equal(fs.lstatSync(linked).isSymbolicLink(), true);
}

function verifyRejectedRuntimes(probe, fixture) {
    for (const node of (process.env.IFTP_REJECTED_NODE ?? "").split(path.delimiter).filter(Boolean)) {
        const version = execFileSync(node, ["--version"], { encoding: "utf8" }).trim();
        const { receipt: rejected, events: rejectedEvents } = invoke(probe, fixture, { node });
        assert.equal(rejected.state, "setup-failed");
        const issue = rejected.issues.find(({ code }) => code === "runtime-unavailable");
        assert.match(issue.message, /26\.15\.1.*Found .*installation guide .*#macos/su);
        assert.deepEqual(issue.params, { minimum: "26.15.1", found: [{ path: node, version: version.slice(1) }] });
        assert.deepEqual(rejectedEvents, []);
        process.stdout.write(`Finder refused unsupported Node ${version} with its executable path, version and installation guide.\n`);
    }
}

function verifyMissingRuntimes(probe, fixture, folder) {
    const { receipt: missing } = invoke(probe, fixture, { node: null, directories: [path.join(folder, "absent-bin")] });
    assert.equal(missing.state, "setup-failed");
    assert.equal(missing.issues[0].code, "runtime-unavailable");
    assert.match(missing.issues[0].message, /installation guide .*#macos/u);
    assert.deepEqual(missing.issues[0].params, { minimum: "26.15.1", found: [] });
    const silent = path.join(folder, "silent-node");
    fs.writeFileSync(silent, "#!/bin/sh\nexit 2\n", { mode: 0o700 });
    const { receipt: noVersion } = invoke(probe, fixture, { node: silent });
    assert.deepEqual(noVersion.issues[0].params, { name: "node", path: silent });
    assert.deepEqual(noVersion.issues[1].params.found, [{ path: silent }]);
}

function installFixtures(directory) {
    fs.mkdirSync(directory, { recursive: true });
    const executable = (name) => execFileSync("/usr/bin/which", [name], { encoding: "utf8" }).trim();
    const tools = { node: process.execPath, vips: executable("vips"), vipsheader: executable("vipsheader") };
    return Object.fromEntries(Object.entries(tools).map(([name, source]) => {
        const file = path.join(directory, name);
        fs.symlinkSync(source, file);
        return [name, file];
    }));
}

function fixtureSearch(paths, fragments, conventional) {
    const definitions = { SYSTEM_PATHS: paths, SYSTEM_FRAGMENTS: fragments, CONVENTIONAL_DIRECTORIES: conventional };
    return {
        name: "fixture-system-paths",
        setup(bundle) {
            // eslint-disable-next-line require-unicode-regexp -- esbuild uses Go's regular expression engine.
            bundle.onLoad({ filter: /\/core\/executable-search\.js$/ }, (input) => {
                let contents = fs.readFileSync(input.path, "utf8");
                for (const [name, value] of Object.entries(definitions)) {
                    const declaration = new RegExp(`^const ${name} = [^;]+;`, "mu");
                    assert.match(contents, declaration);
                    contents = contents.replace(declaration, () => `const ${name} = ${JSON.stringify(value)};`);
                }
                return { contents };
            });
        }
    };
}

async function discoveryHarness(folder, conventional = []) {
    const paths = path.join(folder, "paths");
    const fragments = path.join(folder, "paths.d");
    fs.mkdirSync(fragments);
    fs.writeFileSync(paths, "~/ignored\nrelative");
    const plugins = [fixtureSearch(paths, fragments, conventional)];
    const { outputFiles } = await build({ entryPoints: [path.join(root, "src/serve/entry.js")],
        bundle: true, platform: "node", format: "cjs", write: false, plugins });
    const source = outputFiles[0].text;
    const digest = createHash("sha256").update(source).digest("hex").slice(0, 12);
    const probe = await buildHarness(folder, { filename: `engine-discovery-${digest}.cjs`, source, identity: "source" }, plugins);
    return { probe, fragments };
}

async function verifySystemDiscovery(folder, fixture) {
    const listed = path.join(folder, "path-file-discovery");
    fs.mkdirSync(listed);
    const { probe, fragments } = await discoveryHarness(listed);
    const directory = path.join(listed, "registered tools");
    installFixtures(directory);
    fs.writeFileSync(path.join(fragments, "20-tools"), directory);
    verifyConversion(invoke(probe, fixture, { node: null }));

    const conventional = path.join(folder, "conventional-discovery");
    const prefix = path.join(conventional, "opt/local/bin");
    installFixtures(prefix);
    const { probe: prefixProbe } = await discoveryHarness(conventional, [prefix]);
    const sentinel = path.join(prefix, "pdfcpu");
    fs.writeFileSync(sentinel, '#!/bin/sh\n: > "$0.invoked"\nexit 99\n', { mode: 0o700 });
    verifyConversion(invoke(prefixProbe, fixture, { node: null }));
    assert.equal(fs.existsSync(`${sentinel}.invoked`), false);
}

function preferenceFile(domain) {
    return path.join(os.homedir(), "Library", "Preferences", `${domain}.plist`);
}

// `defaults delete` empties the domain but leaves its plist; remove the file after cfprefsd has written it.
function removePreferenceDomain(domain) {
    execFileSync("/usr/bin/defaults", ["delete", domain]);
    fs.rmSync(preferenceFile(domain), { force: true });
}

async function verifyChosenDiscovery(folder, fixture, artifactProbe) {
    const chosen = path.join(folder, "chosen-discovery");
    const choices = installFixtures(path.join(chosen, "chosen tools"));
    const { probe } = await discoveryHarness(chosen);
    const domain = `com.resoltico.ImageFilesToPDF.NativeQA.${randomUUID()}`;
    const options = { domain, node: null };
    try {
        const first = invoke(probe, fixture, { ...options, choices });
        verifyConversion(first);
        assert.deepEqual(first.offers.map(({ name }) => name), ["node", "vips", "vipsheader"]);
        const recalled = invoke(probe, fixture, options);
        verifyConversion(recalled);
        assert.deepEqual(recalled.offers, []);
        fs.unlinkSync(choices.vips);
        fs.writeFileSync(choices.vips, `#!/bin/sh\nif [ "$1" = --version ]; then echo vips-8.19.0; exit 0; fi\necho 'VipsOperation: class "icc_transform" not found' >&2\nexit 1\n`, { mode: 0o700 });
        const replacement = installFixtures(path.join(chosen, "replacement tools")).vips;
        const retry = invoke(artifactProbe, fixture, { ...options, choices: { vips: replacement } });
        verifyConversion(retry);
        assert.deepEqual(retry.offers.map(({ name }) => name), ["vips"]);
        const [issue] = retry.offers[0].issues;
        assert.deepEqual(issue.params, { name: "vips", cause: "failed", capability: "icc-color-management", path: choices.vips });
        assert.equal(issue.code, "chosen-executable-invalid");
        assert.match(issue.message, /ICC color management is unavailable.*liblcms2-dev/u);
    } finally {
        removePreferenceDomain(domain);
    }
    assert.equal(fs.existsSync(preferenceFile(domain)), false, "the disposable preference domain leaves no file");
}

function verifySettingsRetries(run, checkSaved) {
    for (const scenario of ["retry-form", "retry-fallback", "retry-cancel"]) {
        const result = run(scenario);
        const { settingsProbe: observed } = result;
        assert.equal(observed.beforeAcceptance, null);
        assert.equal(observed.refusal.value, "101");
        assert.equal(observed.refusal.highlighted, true);
        assert.match(observed.refusal.text, /JPEG quality.*100/u);
        if (scenario === "retry-cancel") {
            assert.equal(result.engineReceipt.state, "canceled");
            assert.equal(observed.writes, undefined);
        } else {
            checkSaved(result);
            assert.equal(observed.writes, 1);
        }
        if (scenario === "retry-fallback") {
            assert.match(observed.fallbackRefusal, /JPEG quality.*100/u);
            assert.equal(observed.prompts.find(({ text }) => /JPEG quality/u.test(text)).opening, "101");
        }
    }
}
function verifyResolutionRetry({ text, opening }) {
    const ungrouped = text.replace(/(?<=\d)[\p{P}\p{Zs}](?=\d)/gu, "");
    assert.match(ungrouped, /^Maximum resolution must be a whole number from 72 to 1017\./u);
    assert.equal(opening, "1018");
}

function verifySettingsFallback(probe, fixture) {
    const run = (settingsScenario) => invoke(probe, fixture, { settingsScenario });
    const expectedSettings = { mode: "separate", imageMetadata: "strip", paperSize: "Letter", orientation: "Landscape", marginPercent: "5",
        resolutionLimit: 360, quality: 74, background: "#8E79E0" };
    const source = path.join(fixture.photos, "visible.png");
    const checkSaved = ({ engineReceipt, settingsProbe }) => {
        assert.ok(Number.isSafeInteger(engineReceipt.elapsedMs));
        assert.equal(engineReceipt.state, "complete");
        assert.equal(engineReceipt.documents.length, 1);
        const [{ state, pages, sources, issues, output }] = engineReceipt.documents;
        assert.deepEqual({ state, pages, sources, issues }, { state: "saved", pages: 1, sources: [source], issues: [] });
        assert.deepEqual(settingsProbe.remembered, expectedSettings);
        const pdf = execFileSync("pdfinfo", [output], { encoding: "utf8" });
        assert.match(pdf, /^Page size:\s+792 x 612 pts/mu);
        fs.unlinkSync(output);
    };
    const form = run("form");
    checkSaved(form);
    assert.deepEqual([form.settingsProbe.forms, form.settingsProbe.lists, form.settingsProbe.confirmed], [1, 0, 0]);
    for (const [scenario, confirmations] of [["valid", 1], ["refused-preferences", 2]]) {
        const dialogs = run(scenario);
        checkSaved(dialogs);
        assert.deepEqual([dialogs.settingsProbe.forms, dialogs.settingsProbe.lists, dialogs.settingsProbe.confirmed], [1, 7, confirmations]);
        assert.equal(dialogs.settingsProbe.prompts.length, 3);
    }
    const corrected = run("corrected");
    checkSaved(corrected);
    assert.deepEqual([corrected.settingsProbe.forms, corrected.settingsProbe.lists, corrected.settingsProbe.confirmed], [1, 7, 1]);
    assert.equal(corrected.settingsProbe.prompts.length, 4);
    verifyResolutionRetry(corrected.settingsProbe.prompts[1]);
    const canceled = run("cancel");
    assert.equal(canceled.receipt, null);
    assert.equal(canceled.engineReceipt.state, "canceled");
    assert.deepEqual(canceled.engineReceipt.documents, []);
    assert.deepEqual(canceled.settingsProbe, { forms: 1, lists: 1, prompts: [], confirmed: 0 });
    assert.equal(fs.existsSync(path.join(fixture.photos, "visible.pdf")), false);
    verifySettingsRetries(run, checkSaved);
}

async function verifyConcurrentIdentities(directory, probe, fixture) {
    const identity = "different-paired-build";
    const { outputFiles } = await build({ entryPoints: [path.join(root, "src/serve/entry.js")],
        bundle: true, platform: "node", format: "cjs", write: false,
        define: { "globalThis.iftpWireIdentity": JSON.stringify(identity) } });
    const first = fs.mkdtempSync(path.join(directory, "second-pair-"));
    const second = { filename: "engine-concurrent-pair.cjs", identity, source: outputFiles[0].text };
    const other = await buildHarness(first, second);
    const launch = promisify(execFile);
    const results = await Promise.all([probe, probe, other].map(async (file) =>
        JSON.parse((await launch(...invocation(file, fixture, {}))).stdout)));
    results.forEach(verifyConversion);
    assert.equal(new Set(results.map(({ receipt }) => receipt.documents[0].output)).size, results.length);
    assert.deepEqual(fs.readdirSync(fixture.temporaryDirectory), []);
}
async function main() {
    const { embeddedEngineIn } = await import("../../tools/embedded-engine.mjs");
    const artifact = fs.readFileSync(process.env.IFTP_TEST_FINDER ?? path.join(root, "dist/Image-Files-to-PDF.jxa"), "utf8");
    assert.doesNotMatch(artifact, /pdfcpu/iu);
    const bundle = embeddedEngineIn(artifact, 2022);
    assert.ok(bundle);
    const digest = createHash("sha256").update(bundle.source).digest("hex");
    assert.match(bundle.filename, new RegExp(`-${digest.slice(0, 12)}\\.cjs$`, "u"));
    using work = fs.mkdtempDisposableSync(path.join(fs.realpathSync(os.tmpdir()), "iftp-finder-probe-"));
    const fixture = makeFixtures(work.path);
    const probe = await buildHarness(work.path, { filename: bundle.filename, source: bundle.source, identity: bundle.identity });
    const recoveryTools = path.join(work.path, "recovery-tools");
    installFixtures(recoveryTools);
    verifyInvocationFiles(probe, fixture, bundle, recoveryTools);
    verifyExactPreview(invoke, probe, fixture);
    verifyExplicitConsent(invoke, probe, fixture);
    verifyMissingApproval(invoke, probe, fixture);
    await verifyConcurrentIdentities(work.path, probe, fixture);
    verifyMissingRuntimes(probe, fixture, work.path);
    verifyRejectedRuntimes(probe, fixture);
    await verifySystemDiscovery(work.path, fixture);
    await verifyChosenDiscovery(work.path, fixture, probe);
    verifySettingsFallback(probe, fixture);
    verifySessionFaults(invoke, { probe, fixture, bundle, work: work.path });
    assert.equal(fs.existsSync(fixture.marker), false);
    process.stdout.write("Finder osascript engine, package parity, invocation ownership, runtime, system path files, conventional discovery and remembered executable checks passed.\n");
}
main().catch((error) => { process.stderr.write(`${error.stack}\n`); process.exitCode = 1; });
