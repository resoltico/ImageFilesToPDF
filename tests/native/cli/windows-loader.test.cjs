"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { fixture, image } = require("../../integration/lib/workspace-fixture.cjs");

function verifyAvailableDlls(run, executable, destination) {
    const positive = run(["--output", destination, image], { variables: { IMAGE_FILES_TO_PDF_VIPS: executable } });
    assert.equal(positive.status, 0, positive.stdout + positive.stderr);
    assert.ok(fs.existsSync(destination), "The selected tool must resolve its DLLs from the caller's PATH.");
}

test("Windows reports the loader status and missing DLL for the selected tool", { skip: process.platform !== "win32" }, (context) => {
    const { root, run } = fixture(context);
    const entries = process.env.PATH.split(";").map((directory) => directory.replace(/^"|"$/gu, ""));
    const bin = entries.find((directory) => directory && fs.existsSync(path.join(directory, "vips.exe")));
    assert.ok(bin, "The native suite requires vips.exe.");
    const isolated = path.join(root, "vips.exe");
    fs.copyFileSync(path.join(bin, "vips.exe"), isolated);
    verifyAvailableDlls(run, isolated, path.join(root, "out.pdf"));
    const env = {
        PATH: entries.filter((directory) => directory.toLowerCase() !== bin.toLowerCase()).join(";"),
        IMAGE_FILES_TO_PDF_VIPS: isolated, IMAGE_FILES_TO_PDF_VIPSHEADER: path.join(bin, "vipsheader.exe")
    };
    const control = spawnSync(isolated, ["--version"], { cwd: root, env: { ...process.env, ...env } });
    assert.equal(control.status, 0xC0000135, "The original executable must reach the Windows DLL loader.");
    const refused = path.join(root, "refused.pdf");
    const human = run(["--output", refused, image], { variables: env });
    assert.equal(human.status, 3, human.stdout + human.stderr);
    assert.match(human.stderr, /required Windows DLL could not be found/u);
    assert.match(human.stderr, /ImageFilesToPDF#windows/u);
    const request = path.join(root, "request.json");
    fs.writeFileSync(request, JSON.stringify({ schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout",
        inputs: [image], destination: { kind: "file", path: refused } }));
    const machine = run(["convert", "--request", request], { operation: "machine", variables: env });
    assert.equal(machine.status, 3, machine.stdout + machine.stderr);
    const { issues } = JSON.parse(machine.stdout);
    const problem = issues.find(({ params }) => params.name === "vips");
    assert.match(problem.message, /required Windows DLL could not be found/u);
    assert.equal(problem.diagnostic.status, 0xC0000135);
    assert.match(problem.diagnostic.message, /required Windows DLL could not be found/u);
});

test("Windows explains a generic native start failure without guessing its cause", { skip: process.platform !== "win32" }, (context) => {
    const { root, run } = fixture(context);
    const selected = path.join(root, "vips.exe");
    fs.writeFileSync(selected, "This fixture is plain text.");
    const { error } = spawnSync(selected, ["--version"]);
    assert.equal(typeof error?.code, "string", "The invalid image must be refused by the Windows launch API.");
    const variables = { IMAGE_FILES_TO_PDF_VIPS: selected };
    const destination = path.join(root, "out.pdf");
    const human = run(["--output", destination, image], { variables });
    assert.equal(human.status, 3, human.stdout + human.stderr);
    assert.ok(human.stderr.includes(`The launch error code was ${error.code}.`), human.stderr);
    assert.match(human.stderr, /ImageFilesToPDF#windows/u);
    assert.doesNotMatch(human.stderr, /Application Control|Smart App Control/u);
    const request = path.join(root, "request.json");
    fs.writeFileSync(request, JSON.stringify({ schemaVersion: 3, contract: "image-files-to-pdf/request/page-layout",
        inputs: [image], destination: { kind: "file", path: destination } }));
    const machine = run(["convert", "--request", request], { operation: "machine", variables });
    assert.equal(machine.status, 3, machine.stdout + machine.stderr);
    const { issues } = JSON.parse(machine.stdout);
    assert.equal(issues[0].diagnostic.code, error.code);
    assert.equal(issues[0].diagnostic.errno, error.errno);
    assert.ok(issues[0].diagnostic.message.includes(`spawn ${error.code}`));
    assert.ok(issues[0].message.includes(`The launch error code was ${error.code}.`));
    assert.doesNotMatch(issues[0].message, /Application Control|Smart App Control/u);
});
