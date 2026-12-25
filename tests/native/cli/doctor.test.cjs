"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync, execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const Ajv = require("ajv/dist/2020");
const { area, cli } = require("../../integration/lib/pdf-fixtures.cjs");
const { interruptBeforePublication } = require("../../integration/lib/interrupted-pdf.cjs");
const { fixture } = require("../../integration/lib/workspace-fixture.cjs");

test("Windows doctor distinguishes a helper startup failure from missing scratch", { skip: process.platform !== "win32" }, (context) => {
    const { root, run, witness } = fixture(context);
    const operation = "doctor";
    const schema = run(["schema", "doctor"], { operation: "machine" });
    const validate = new Ajv().compile(JSON.parse(schema.stdout));
    const args = ["--plan", "--destination", root];
    const hook = path.resolve(__dirname, "../faults/windows-helper-not-started.cjs").replaceAll("\\", "/");
    const failing = { TEMP: root, TMP: root, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --require="${hook}"` };
    const failed = run(["--json", ...args], { operation, variables: failing });
    const absent = path.join(root, "missing");
    // Keep compiler scratch available without letting the helper create Node's probe scratch directory.
    const scratch = run(["--json", ...args], { operation, variables: { TEMP: absent, TMP: root } });
    assert.equal(fs.existsSync(absent), false);
    for (const result of [failed, scratch]) {
        assert.equal(result.status, 1, result.stderr + result.stdout);
        assert.equal(result.stderr, "");
        assert.ok(validate(JSON.parse(result.stdout)), JSON.stringify(validate.errors));
        assert.doesNotMatch(result.stdout, /witness|Injected helper startup/u);
    }
    const checksOf = (result) => Object.fromEntries(JSON.parse(result.stdout).checks.map(({ id, status }) => [id, status]));
    assert.deepEqual(checksOf(failed), {
        node: "passed", destination: "passed", "windows-platform": "failed", "probe-scratch": "unconfirmed", vipsheader: "unconfirmed"
    });
    assert.deepEqual(checksOf(scratch), { node: "passed", destination: "passed", "probe-scratch": "failed", vipsheader: "unconfirmed" });
    const paths = run(["--json", "--show-paths", ...args], { operation, variables: failing });
    assert.equal(JSON.parse(paths.stdout).checks.find(({ id }) => id === "destination").path, root);
    assert.ok(!paths.stdout.includes("witness"));
    const human = run(args, { operation, variables: failing });
    assert.match(human.stdout, /windows-platform: failed.*PowerShell helper/u);
    assert.ok(!human.stdout.includes(witness));
});

test("doctor shares setup evidence, redacts paths and leaves abandoned work untouched", { skip: process.platform === "win32" }, (context) => {
    const root = fs.realpathSync(area(context));
    const env = { ...process.env, HOME: root, XDG_STATE_HOME: path.join(root, "state") };
    const run = (args, options = {}) => spawnSync(process.execPath, [cli, ...args], {
        encoding: "utf8", cwd: root, timeout: 30000, ...options, env: { ...env, ...options.env }
    });
    const source = path.join(root, "source.png");
    execFileSync("vips", ["black", source, "32", "24", "--bands", "3"]);
    const intended = path.join(root, "abandoned.pdf");
    const staged = interruptBeforePublication(run, source, intended, env);
    const bytes = fs.readFileSync(staged);
    const script = path.join(root, "version-only");
    fs.writeFileSync(script, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo vips-8.19.0; exit 0; fi\nexit 7\n', { mode: 0o700 });
    const validate = new Ajv().compile(JSON.parse(run(["machine", "schema", "doctor"]).stdout));
    for (const [flags, overrides, status] of [[["--plan"], { IMAGE_FILES_TO_PDF_VIPS: script }, 0], [[], { IMAGE_FILES_TO_PDF_VIPS: script }, 1]]) {
        const result = run(["doctor", "--json", ...flags], { env: overrides });
        assert.equal(result.status, status, result.stdout + result.stderr);
        const report = JSON.parse(result.stdout);
        assert.ok(validate(report), JSON.stringify(validate.errors));
        assert.ok(!result.stdout.includes(root));
        const vips = report.checks.find(({ id }) => id === "vips");
        assert.equal(vips?.status, status === 0 ? undefined : "failed");
        assert.deepEqual(fs.readFileSync(staged), bytes);
        assert.ok(!fs.existsSync(intended));
    }
    const detailed = run(["doctor", "--json", "--plan", "--show-paths", "--destination", root]);
    assert.equal(JSON.parse(detailed.stdout).checks.find(({ id }) => id === "destination").path, root);
});

test("doctor validates settings and destination independently and shows requested paths", (context) => {
    const { root, run } = fixture(context);
    const settings = path.join(root, "settings.json");
    const invoke = (destination, ...flags) => run(["--plan", "--settings", settings, "--destination", destination, ...flags],
        { operation: "doctor" });
    fs.writeFileSync(settings, JSON.stringify({ schemaVersion: 1, settings: { quality: 85 } }));
    const passed = invoke(root, "--json");
    assert.equal(passed.status, 0, passed.stderr + passed.stdout);
    const { healthy, checks } = JSON.parse(passed.stdout);
    assert.equal(healthy, true);
    assert.deepEqual(checks.filter(({ id }) => id === "settings" || id === "destination"),
        [{ id: "settings", status: "passed", remedy: "" }, { id: "destination", status: "passed", remedy: "" }]);
    assert.ok(!passed.stdout.includes(root));

    fs.writeFileSync(settings, JSON.stringify({ schemaVersion: 1, settings: { quality: 101 } }));
    const mixed = invoke(root, "--json");
    assert.equal(mixed.status, 1, mixed.stderr + mixed.stdout);
    assert.deepEqual(JSON.parse(mixed.stdout).checks.slice(1, 3).map(({ id, status }) => [id, status]),
        [["settings", "failed"], ["destination", "passed"]]);

    const failed = invoke(settings, "--show-paths");
    assert.equal(failed.status, 1, failed.stderr + failed.stdout);
    assert.equal(failed.stderr, "");
    for (const line of [`settings: failed. Check the settings file against the settings schema. ${settings}`,
        `destination: failed. Check that the destination directory exists and is readable. ${settings}`]) {
        assert.ok(failed.stdout.split("\n").includes(line), failed.stdout);
    }
});

test("doctor distinguishes invalid arguments, failed output and unavailable runtime", (context) => {
    const { run } = fixture(context);
    const operation = "doctor";
    const args = ["--json", "--plan", "--cicp"];
    const invalid = run(args, { operation });
    assert.equal(invalid.status, 2, invalid.stderr + invalid.stdout);
    assert.deepEqual(JSON.parse(invalid.stdout).checks.map(({ id, status, cause }) => [id, status, cause]), [
        ["node", "passed", undefined], ["arguments", "failed", "cicp-requires-conversion"]
    ]);
    const blocked = run(args, { operation, fault: "stdout-write-throws" });
    assert.equal(blocked.status, 1);
    assert.equal(blocked.stdout, "");
    assert.equal(blocked.stderr, "");
    const runtime = run(["--json"], { operation, fault: "signal-handlers" });
    assert.equal(runtime.status, 1, runtime.stderr + runtime.stdout);
    assert.deepEqual(JSON.parse(runtime.stdout).checks.map(({ id, status }) => [id, status]),
        [["node", "passed"], ["runtime", "unconfirmed"]]);
});

test("doctor reports unconfirmed probes after an unexpected tool lookup failure", {
    skip: process.platform === "win32"
}, (context) => {
    const { run } = fixture(context);
    const variables = { IMAGE_FILES_TO_PDF_VIPSHEADER: fs.realpathSync.native(process.execPath) };
    const args = ["--json", "--plan"];
    const control = run(args, { operation: "doctor", variables });
    assert.equal(control.status, 1, control.stderr + control.stdout);
    assert.equal(JSON.parse(control.stdout).checks.find(({ id }) => id === "vipsheader").status, "failed");
    const fault = run(args, { operation: "doctor", variables, fault: "executable-stat-fails" });
    assert.equal(fault.status, 1, fault.stderr + fault.stdout);
    assert.deepEqual(JSON.parse(fault.stdout).checks.map(({ id, status }) => [id, status]),
        [["node", "passed"], ["probe-scratch", "unconfirmed"], ["vipsheader", "unconfirmed"]]);
});

for (const [command, affected] of [["thumbnail", "probe-scratch"], ["CICP2scRGB", "cicp"]]) {
    test(`doctor reports retained scratch when ${command} exceeds the native output limit`, {
        skip: command === "thumbnail" ? process.platform === "win32" : process.platform !== "darwin"
    }, (context) => {
        const { root, run } = fixture(context);
        const vips = execFileSync("/bin/sh", ["-c", "command -v vips"], { encoding: "utf8" }).trim();
        const script = path.join(root, "noisy-vips");
        const scratch = path.join(root, "scratch");
        fs.mkdirSync(scratch);
        // Run the real tool, except for the selected writer which breaches its output limit.
        fs.writeFileSync(script, `#!/bin/sh\nif [ "$1" = "${command}" ]; then\n  exec /bin/dd if=/dev/zero bs=1048576 count=9\nfi\nexec '${vips.replaceAll("'", "'\\''")}' "$@"\n`,
            { mode: 0o700 });
        const args = ["--json", "--cicp"];
        const control = run(args, { operation: "doctor", variables: { TMPDIR: scratch } });
        if (command === "CICP2scRGB") { assert.equal(control.status, 0, control.stderr + control.stdout); }
        const controlChecks = JSON.parse(control.stdout).checks;
        assert.equal(controlChecks.find(({ id }) => id === "probe-scratch").status, "passed");
        assert.deepEqual(controlChecks.find(({ id }) => id === "cicp").scratchRetained, false);
        assert.deepEqual(fs.readdirSync(scratch), []);

        const limited = run(args, { operation: "doctor", variables: { IMAGE_FILES_TO_PDF_VIPS: script, TMPDIR: scratch } });
        assert.deepEqual([limited.status, limited.stderr], [1, ""], limited.stderr + limited.stdout);
        const { checks } = JSON.parse(limited.stdout);
        assert.deepEqual(checks.find(({ id }) => id === affected), {
            id: affected, status: "unconfirmed", scratchRetained: true,
            remedy: "A probe may still be writing. Leave its private temporary directory in place until the process settles."
        });
        const statusOf = (id) => checks.find((entry) => entry.id === id).status;
        assert.deepEqual([statusOf("vips"), statusOf("cicp")],
            command === "thumbnail" ? ["failed", "unconfirmed"] : ["passed", "unconfirmed"]);
        const retained = fs.readdirSync(scratch);
        assert.equal(retained.length, 1);
        assert.match(retained[0], /^iftp-check-/u);
        assert.ok(fs.existsSync(path.join(scratch, retained[0], "test é.png")));
    });
}
