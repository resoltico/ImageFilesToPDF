"use strict";

const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");
const { spawnSync, execFileSync } = require("node:child_process");
const { pngFixtures } = require("../../integration/lib/png-fixtures.cjs");

const CLI = path.resolve(process.env.IFTP_TEST_CLI ?? path.resolve(__dirname, "../../../dist/Image-Files-to-PDF.cjs"));
const TIMEOUT = 30000;

function area(context) {
    const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "iftp-human-")));
    const cleanup = [];
    context.after(() => {
        try { cleanup.forEach((action) => action()); }
        finally { fs.rmSync(scratch, { recursive: true, force: true }); }
    });
    const root = path.join(scratch, "case");
    const home = path.join(scratch, "home");
    fs.mkdirSync(root);
    fs.mkdirSync(home);
    const env = { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home,
        XDG_STATE_HOME: home, XDG_CONFIG_HOME: home };
    return { root, home, env, cleanup };
}

function cli(env, ...args) {
    const preload = env.IFTP_TEST_FAULT ? ["--require", path.resolve(__dirname, "../faults/preload.cjs")] : [];
    const run = spawnSync(process.execPath, [...preload, CLI, ...args], { env, encoding: "utf8", timeout: TIMEOUT });
    assert.ifError(run.error);
    assert.equal(run.signal, null);
    return run;
}

function image(directory, name) {
    const file = path.join(directory, name);
    fs.writeFileSync(file, pngFixtures().still);
    return file;
}

function machinePlan(root, env, inputs, destination) {
    const request = path.join(root, "request.json");
    fs.writeFileSync(request, JSON.stringify({ schemaVersion: 2, contract: "image-files-to-pdf/request/destination",
        inputs, destination, allowPartial: true }));
    const run = cli(env, "machine", "plan", "--request", request);
    return { ...run, receipt: JSON.parse(run.stdout) };
}

function denyDirectoryRight(directory, right, cleanup) {
    const user = execFileSync(path.join(process.env.SystemRoot, "System32/whoami.exe"), ["/user", "/fo", "csv", "/nh"], { encoding: "utf8" });
    const [sid] = /S-1-[\d-]+/u.exec(user);
    execFileSync("icacls.exe", [directory, "/deny", `*${sid}:(${right})`]);
    cleanup.push(() => execFileSync("icacls.exe", [directory, "/remove:d", `*${sid}`]));
}

test("Windows wildcard enumeration denial refuses one operand", { skip: process.platform !== "win32" }, (context) => {
    const { root, env, cleanup } = area(context);
    const source = image(root, "page.png");
    const blocked = fs.mkdtempSync(path.join(root, "blocked-"));
    denyDirectoryRight(blocked, "RD", cleanup);
    const run = cli(env, "plan", "--output", path.join(root, "out.pdf"), "--allow-partial", path.join(blocked, "*.png"), source);
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stderr, /permission denied/iu);
    assert.ok(run.stdout.includes(source), run.stdout);
});

test("Windows validates wildcard literals before listing", { skip: process.platform !== "win32" }, (context) => {
    const { root, env } = area(context);
    for (const [pattern, reason] of [["bad:*", /alternate data stream/iu], [`${"x".repeat(255)}*.png`, /filesystem name limit/iu]]) {
        const run = cli(env, "plan", "--output", path.join(root, "out.pdf"), path.join(root, pattern));
        assert.equal(run.status, 1, run.stdout + run.stderr);
        assert.match(run.stderr, reason);
    }
    const folderPattern = cli(env, "plan", "--output", path.join(root, "out.pdf"), `${path.join(root, "p*")}\\`);
    assert.equal(folderPattern.status, 1, folderPattern.stdout + folderPattern.stderr);
    assert.match(folderPattern.stderr, /Wildcards are only allowed in the last path component/u);
});

test("Windows reports the non-directory blocking source and destination traversal", { skip: process.platform !== "win32" }, (context) => {
    const { root, env } = area(context);
    const source = image(root, "page.png");
    const good = { kind: "file", path: path.join(root, "out.pdf") };
    const input = path.join(source, "child", "photo.png");
    const run = machinePlan(root, env, [input, source], good);
    assert.equal(run.status, 1);
    assert.equal(run.receipt.rejected[0].code, "not-a-folder", JSON.stringify(run.receipt.rejected));
    assert.ok(run.receipt.rejected[0].reason.includes(`${source}.`));
    for (const tail of [["out.pdf"], ["child", "out.pdf"]]) {
        const bad = path.join(source, ...tail);
        const plan = machinePlan(root, env, [source], { kind: "file", path: bad });
        assert.equal(plan.status, 2);
        assert.equal(plan.receipt.issues[0].code, "destination-not-folder");
        assert.ok(plan.receipt.issues[0].message.includes(`${source}.`), plan.stdout);
        const human = cli(env, "plan", "--output", bad, source);
        assert.ok(human.stderr.includes(`${source}.`), human.stderr);
    }
});

test("Windows refuses unpaired UTF-16 names and keeps the actual replacement character", { skip: process.platform !== "win32" }, (context) => {
    const { root, env } = area(context);
    const album = fs.mkdtempSync(path.join(root, "album-"));
    const source = image(album, "good.png");
    const replacement = image(album, "\uFFFD.png");
    const script = "$file = [string][char]0xd800 + '.png'; " +
        "$path = '\\\\?\\' + [IO.Path]::Combine($env:IFTP_TEST_ALBUM, $file); " +
        "if ($env:IFTP_TEST_DELETE) { [IO.File]::Delete($path) } else { [IO.File]::Copy($env:IFTP_TEST_SOURCE, $path) }";
    const powershell = path.join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
    const args = ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")];
    const fixture = { ...env, IFTP_TEST_ALBUM: album, IFTP_TEST_SOURCE: source };
    execFileSync(powershell, args, { env: fixture });
    try {
        const run = machinePlan(root, env, [album], { kind: "file", path: path.join(root, "out.pdf") });
        assert.equal(run.status, 1, run.stdout + run.stderr);
        assert.deepEqual(run.receipt.rejected.map(({ code, name }) => [code, name]), [["unrepresentable-name", "0xeda0802e706e67"]]);
        assert.deepEqual(run.receipt.plan.documents[0].sources, [source, replacement]);
        const wildcard = cli(env, "plan", "--allow-partial", "--output", path.join(root, "out.pdf"), path.join(album, "*.png"));
        assert.equal(wildcard.status, 1, wildcard.stdout + wildcard.stderr);
        assert.match(wildcard.stderr, /0xeda0802e706e67/u);
        assert.ok(wildcard.stdout.includes(replacement), wildcard.stdout);
    } finally { execFileSync(powershell, args, { env: { ...fixture, IFTP_TEST_DELETE: "1" } }); }
});

test("Windows automatic targets in distinct folders stay in the plan after an add-file denial", { skip: process.platform !== "win32" }, (context) => {
    const { root, env, cleanup } = area(context);
    const writable = image(root, "writable.png");
    const blocked = fs.mkdtempSync(path.join(root, "blocked-"));
    const denied = image(blocked, "denied.png");
    denyDirectoryRight(blocked, "WD", cleanup);
    const run = machinePlan(root, env, [denied, writable], { kind: "beside-sources", mode: "separate" });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.deepEqual(run.receipt.plan.documents.map(({ sources }) => sources[0]).sort(), [denied, writable].sort());
});

test("Windows recovers the denied automatic target and saves its writable sibling", { skip: process.platform !== "win32" }, (context) => {
    const { root, home, env, cleanup } = area(context);
    const downloads = path.join(home, "Downloads");
    fs.mkdirSync(downloads);
    const blocked = fs.mkdtempSync(path.join(root, "blocked-"));
    const denied = image(blocked, "denied.png");
    const writable = image(root, "writable.png");
    denyDirectoryRight(blocked, "WD", cleanup);
    const request = path.join(root, "request.json");
    fs.writeFileSync(request, JSON.stringify({ schemaVersion: 2, contract: "image-files-to-pdf/request/destination",
        inputs: [denied, writable], destination: { kind: "beside-sources", mode: "separate" } }));
    const run = cli({ ...env, IFTP_TEST_FAULT: "windows-fixture-downloads" }, "machine", "convert", "--request", request);
    assert.equal(run.status, 1, run.stdout + run.stderr);
    const { documents } = JSON.parse(run.stdout);
    assert.equal(documents.length, 2, run.stdout);
    const results = new Map(documents.map((record) => [record.sources[0], record]));
    const recovery = path.join(downloads, "denied.pdf");
    const saved = path.join(root, "writable.pdf");
    assert.deepEqual([results.get(denied).state, results.get(denied).recovery], ["recovered", recovery]);
    assert.deepEqual([results.get(writable).state, results.get(writable).output], ["saved", saved]);
    assert.deepEqual(fs.readdirSync(blocked), ["denied.png"]);
    for (const pdf of [recovery, saved]) { execFileSync("qpdf", ["--check", pdf], { stdio: "pipe" }); }
});

test("Windows compiles the helper with ASCII and non-ASCII TEMP paths", { skip: process.platform !== "win32" }, (context) => {
    const { root, env } = area(context);
    const source = image(root, "page.png");
    for (const name of ["ascii", "tēmp", "資料"]) {
        const temp = fs.mkdtempSync(path.join(root, name));
        const run = cli({ ...env, TEMP: temp, TMP: temp }, "plan", "--output", path.join(root, "out.pdf"), source);
        assert.equal(run.status, 0, `${name}\n${run.stdout}${run.stderr}`);
        assert.deepEqual(fs.readdirSync(temp), []);
    }
});

test("Windows folder selection refuses each odd name and still plans the good image", {
    skip: process.platform !== "win32" && "Requires NTFS path spelling."
}, (context) => {
    const { root, env } = area(context);
    const album = path.join(root, "album");
    fs.mkdirSync(album);
    const source = image(album, "good.png");
    const names = [["CON.png", "reserved-device-name"], ["LPT1 .png", "reserved-device-name"],
        ["CON .png", "reserved-device-name"], ["x.png.", "trailing-dot-or-space"], ["x.png ", "trailing-dot-or-space"]];
    const request = path.join(root, "request.json");
    const destination = path.join(root, "output.pdf");
    const specification = { schemaVersion: 2, contract: "image-files-to-pdf/request/destination", inputs: [album],
        destination: { kind: "file", path: destination } };
    const oddPaths = names.map(([name]) => path.toNamespacedPath(path.join(album, name)));
    try {
        for (const odd of oddPaths) { fs.writeFileSync(odd, pngFixtures().still); }
        fs.writeFileSync(request, JSON.stringify(specification));
        const strict = cli(env, "machine", "convert", "--request", request);
        assert.equal(strict.status, 1, strict.stdout + strict.stderr);
        assert.equal(fs.existsSync(destination), false);
        fs.writeFileSync(request, JSON.stringify({ ...specification, allowPartial: true }));
        const partial = cli(env, "machine", "plan", "--request", request);
        assert.equal(partial.status, 1, partial.stdout + partial.stderr);
        const { rejected, plan } = JSON.parse(partial.stdout);
        assert.deepEqual(rejected.map(({ name, code }) => [name, code]).sort(), [...names].sort());
        assert.deepEqual(plan.documents[0].sources, [source]);
    } finally { for (const odd of oddPaths) { fs.rmSync(odd, { force: true }); } }
});

test("Windows plans long Unicode names and identifies invalid or missing path components", {
    skip: process.platform !== "win32" && "Requires Windows path spelling and length rules."
}, (context) => {
    const { root, env } = area(context);
    const source = image(root, "page.png");
    const leaf = `${"資".repeat(120)}.pdf`;
    const good = cli(env, "plan", "--output", path.join(root, leaf), source);
    assert.equal(good.status, 0, good.stderr);
    assert.ok(good.stdout.includes(leaf));
    const tooLong = cli(env, "plan", "--output", path.join(root, `${"資".repeat(252)}.pdf`), source);
    assert.equal(tooLong.status, 2, tooLong.stdout + tooLong.stderr);
    assert.match(tooLong.stderr, /exceeds the filesystem name limit/u);
    const absent = path.join(root, "missing");
    const missing = cli(env, "plan", "--output", path.join(absent, "nested", "page.pdf"), source);
    assert.equal(missing.status, 2, missing.stdout + missing.stderr);
    assert.ok(missing.stderr.includes(`${absent}.`), missing.stderr);
    const drive = [..."ZYXWVUTSRQPONMLKJIHGFEDCBA"].map((letter) => `${letter}:\\`).find((candidate) => !fs.existsSync(candidate));
    assert.ok(drive, "Requires at least one unused drive letter.");
    const offline = cli(env, "plan", "--output", path.join(drive, "nested", "page.pdf"), source);
    assert.equal(offline.status, 2, offline.stdout + offline.stderr);
    assert.ok(offline.stderr.includes(`${drive}.`), offline.stderr);
});

test("Windows denies a destination lacking add-file permission before preparation", {
    skip: process.platform !== "win32" && "Requires NTFS access control."
}, (context) => {
    const { root, env } = area(context);
    const source = image(root, "page.png");
    const blocked = path.join(root, "blocked");
    fs.mkdirSync(blocked);
    const user = execFileSync(path.join(process.env.SystemRoot, "System32/whoami.exe"), ["/user", "/fo", "csv", "/nh"], { encoding: "utf8" });
    const [sid] = /S-1-[\d-]+/u.exec(user);
    execFileSync("icacls.exe", [blocked, "/deny", `*${sid}:(WD)`]);
    try {
        for (const verb of ["plan", "convert"]) {
            const run = cli(env, verb, "--output-dir", blocked, source);
            assert.equal(run.status, 1, run.stdout + run.stderr);
            assert.match(run.stdout + run.stderr, /permission to save/iu);
            assert.doesNotMatch(run.stdout, /PDFs? (?:created|recovered)/u);
            assert.deepEqual(fs.readdirSync(blocked), []);
        }
    } finally { execFileSync("icacls.exe", [blocked, "/remove:d", `*${sid}`]); }
});

test("Windows expands only final-component wildcards and skips hidden matches", {
    skip: process.platform !== "win32" && "Exercises native Windows argument gathering."
}, (context) => {
    const { root, env } = area(context);
    const photoA = image(root, "photo[1]A.PNG");
    const photoB = image(root, "photo[1]b.png");
    const other = image(root, "photo1.png");
    const hidden = image(root, "photo[1]hidden.png");
    execFileSync(path.join(process.env.SystemRoot, "System32/attrib.exe"), ["+h", hidden]);
    const target = path.join(root, "out.pdf");
    const prefix = ["plan", "--output", target];
    const selected = cli(env, ...prefix, "--order", "given", other, path.join(root, "photo[1]?.png"));
    assert.equal(selected.status, 0, selected.stdout + selected.stderr);
    const order = [other, photoA, photoB].map((file) => selected.stdout.indexOf(file));
    assert.ok(order[0] >= 0 && order[0] < order[1] && order[1] < order[2], selected.stdout);
    assert.doesNotMatch(selected.stdout, /hidden\.png/u);
    const all = cli(env, ...prefix, path.join(root, "*.png"));
    assert.equal(all.status, 0, all.stdout + all.stderr);
    for (const file of [photoA, photoB, other]) { assert.ok(all.stdout.includes(file), all.stdout); }
    assert.doesNotMatch(all.stdout, /hidden\.png/u);
    const none = cli(env, ...prefix, path.join(root, "none*.png"));
    assert.equal(none.status, 1, none.stdout + none.stderr);
    assert.equal(none.stdout, "");
    assert.match(none.stderr, /No visible entries matched.*none\*\.png/u);
    const nested = cli(env, ...prefix, path.join(root, "p*", "input.png"));
    assert.equal(nested.status, 1, nested.stdout + nested.stderr);
    assert.match(nested.stderr, /Wildcards are only allowed in the last path component/u);
});

test("Windows machine requests treat wildcards as literal path characters", {
    skip: process.platform !== "win32" && "Exercises the Windows machine argument contract."
}, (context) => {
    const { root, env } = area(context);
    image(root, "photo.png");
    const target = path.join(root, "out.pdf");
    const request = path.join(root, "request.json");
    fs.writeFileSync(request, JSON.stringify({ schemaVersion: 2, contract: "image-files-to-pdf/request/destination",
        inputs: [path.join(root, "*.png")], destination: { kind: "file", path: target } }));
    const machine = cli(env, "machine", "plan", "--request", request);
    assert.equal(machine.status, 1, machine.stdout + machine.stderr);
    assert.equal(JSON.parse(machine.stdout).rejected[0].code, "forbidden-character");
});

test("the built CLI reports an automatic collision before it publishes under the verified numbered name", (context) => {
    const { root, env } = area(context);
    const source = image(root, "page.png");
    const held = path.join(root, "page.pdf");
    const numbered = path.join(root, "page 2.pdf");
    fs.writeFileSync(held, "occupied");
    const request = path.join(root, "request.json");
    fs.writeFileSync(request, JSON.stringify({ schemaVersion: 2, contract: "image-files-to-pdf/request/destination", inputs: [source], destination: { kind: "beside-sources", mode: "combined" } }));
    const preview = cli(env, "machine", "plan", "--request", request);
    assert.equal(preview.status, 0, preview.stderr);
    assert.deepEqual(JSON.parse(preview.stdout).plan.documents[0].target, { kind: "automatic", path: held, occupancy: "occupied", claimHint: "unknown" });
    assert.ok(!fs.existsSync(numbered));
    const converted = cli(env, "machine", "convert", "--request", request);
    assert.equal(converted.status, 0, converted.stdout + converted.stderr);
    assert.equal(JSON.parse(converted.stdout).documents[0].output, numbered);
    assert.equal(fs.readFileSync(held, "utf8"), "occupied");
    execFileSync("qpdf", ["--check", numbered]);
});

test("source and destination ancestor links resolve while a selected source link is refused", (context) => {
    const { root, env } = area(context);
    const physical = path.join(root, "photos");
    const output = path.join(root, "output");
    const inputAlias = path.join(root, "photos-alias");
    const outputAlias = path.join(root, "output-alias");
    for (const directory of [physical, output]) { fs.mkdirSync(directory); }
    const type = process.platform === "win32" ? "junction" : "dir";
    fs.symlinkSync(physical, inputAlias, type);
    fs.symlinkSync(output, outputAlias, type);
    const source = image(physical, "photo.png");
    const request = path.join(root, "request.json");
    const specification = { schemaVersion: 2, contract: "image-files-to-pdf/request/destination",
        destination: { kind: "directory", path: outputAlias }, inputs: [path.join(inputAlias, "photo.png")] };
    fs.writeFileSync(request, JSON.stringify(specification));
    const plan = cli(env, "machine", "plan", "--request", request);
    assert.equal(plan.status, 0, plan.stdout + plan.stderr);
    const [estimated] = JSON.parse(plan.stdout).plan.documents;
    assert.deepEqual([path.normalize(estimated.sources[0]), path.normalize(estimated.target.path)], [source, path.join(output, "photo.pdf")]);
    const saved = cli(env, "machine", "convert", "--request", request);
    assert.equal(saved.status, 0, saved.stdout + saved.stderr);
    assert.equal(path.normalize(JSON.parse(saved.stdout).documents[0].output), path.join(output, "photo.pdf"));
    fs.writeFileSync(request, JSON.stringify({ ...specification, inputs: [inputAlias, "invalid\0.png"] }));
    const refused = cli(env, "machine", "plan", "--request", request);
    assert.equal(refused.status, 1, refused.stdout + refused.stderr);
    assert.deepEqual(JSON.parse(refused.stdout).rejected.map(({ code }) => code).sort(), ["invalid-path-characters", "link"]);
});

test("valid replacement-character names round-trip through directory, file URL and strict JSON inputs", (context) => {
    const { root, env } = area(context);
    const album = path.join(root, "album");
    fs.mkdirSync(album);
    const source = image(album, "photo-\uFFFD.png");
    const destination = path.join(root, "output-\uFFFD.pdf");
    const request = path.join(root, "request.json");
    for (const input of [album, pathToFileURL(source).href, source]) {
        fs.writeFileSync(request, JSON.stringify({ schemaVersion: 2, contract: "image-files-to-pdf/request/destination", inputs: [input], destination: { kind: "file", path: destination } }));
        const run = cli(env, "machine", "plan", "--request", request);
        assert.equal(run.status, 0, run.stdout + run.stderr);
        assert.deepEqual(JSON.parse(run.stdout).plan.documents[0], {
            sources: [source], target: { kind: "exact-file", path: destination, occupancy: "available", claimHint: "unknown" }
        });
    }
    const ambiguous = cli(env, "plan", "--beside-sources", source);
    assert.equal(ambiguous.status, 1, ambiguous.stdout + ambiguous.stderr);
    assert.match(ambiguous.stderr, /lossy filename text/u);
    const run = cli(env, "convert", "--output", pathToFileURL(destination).href, pathToFileURL(source).href);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.ok(fs.readdirSync(root).includes("output-\uFFFD.pdf"));
    execFileSync("qpdf", ["--check", destination]);
});

test("Linux refuses undecodable siblings visibly and partial conversion selects only verified names", { skip: process.platform !== "linux" }, (context) => {
    const { root, env } = area(context);
    const album = path.join(root, "album");
    fs.mkdirSync(album);
    const source = image(album, "photo-\uFFFD.png");
    const undecodable = Buffer.concat([Buffer.from(`${album}/photo-`), Buffer.from([255]), Buffer.from(".png")]);
    fs.writeFileSync(undecodable, pngFixtures().still);
    try {
        const destination = path.join(album, "output.pdf");
        const request = path.join(root, "request.json");
        const value = { schemaVersion: 2, contract: "image-files-to-pdf/request/destination", inputs: [album], destination: { kind: "file", path: destination } };
        fs.writeFileSync(request, JSON.stringify(value));
        const strict = cli(env, "machine", "convert", "--request", request);
        assert.equal(strict.status, 1, strict.stdout + strict.stderr);
        const refusal = [{ code: "unrepresentable-name", stage: "selection", path: album, name: "0x70686f746f2dff2e706e67",
            reason: "This directory entry cannot be represented as a path. Stored name bytes: 0x70686f746f2dff2e706e67." }];
        assert.deepEqual(JSON.parse(strict.stdout).rejected, refusal);
        assert.ok(!fs.existsSync(destination));
        fs.writeFileSync(request, JSON.stringify({ ...value, allowPartial: true }));
        const partial = cli(env, "machine", "convert", "--request", request);
        assert.equal(partial.status, 1, partial.stdout + partial.stderr);
        const receipt = JSON.parse(partial.stdout);
        assert.deepEqual(receipt.rejected, refusal);
        assert.deepEqual(receipt.documents[0].sources, [source]);
        assert.equal(receipt.documents[0].output, destination);
        execFileSync("qpdf", ["--check", destination]);
    } finally { fs.unlinkSync(undecodable); }
});
