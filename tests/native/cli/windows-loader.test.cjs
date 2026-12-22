"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { fixture, image } = require("../../integration/lib/workspace-fixture.cjs");

test("Windows reports the loader status and missing DLL for the selected tool", { skip: process.platform !== "win32" }, (context) => {
    const { root, run } = fixture(context);
    const entries = process.env.PATH.split(";").map((directory) => directory.replace(/^"|"$/gu, ""));
    const bin = entries.find((directory) => directory && fs.existsSync(path.join(directory, "vips.exe")));
    assert.ok(bin, "The native suite requires vips.exe.");
    const isolated = path.join(root, "vips.exe");
    fs.copyFileSync(path.join(bin, "vips.exe"), isolated);
    const env = {
        PATH: entries.filter((directory) => directory.toLowerCase() !== bin.toLowerCase()).join(";"),
        IMAGE_FILES_TO_PDF_VIPS: isolated, IMAGE_FILES_TO_PDF_VIPSHEADER: path.join(bin, "vipsheader.exe")
    };
    const control = spawnSync(isolated, ["--version"], { cwd: root, env: { ...process.env, ...env } });
    assert.equal(control.status, 0xC0000135, "The original executable must reach the Windows DLL loader.");
    const destination = path.join(root, "out.pdf");
    const human = run(["--output", destination, image], { variables: env });
    assert.equal(human.status, 3, human.stdout + human.stderr);
    assert.match(human.stderr, /required Windows DLL could not be found/u);
    assert.match(human.stderr, /ImageFilesToPDF#windows/u);
    const request = path.join(root, "request.json");
    fs.writeFileSync(request, JSON.stringify({ schemaVersion: 2, contract: "image-files-to-pdf/request/destination",
        inputs: [image], destination: { kind: "file", path: destination } }));
    const machine = run(["convert", "--request", request], { operation: "machine", variables: env });
    assert.equal(machine.status, 3, machine.stdout + machine.stderr);
    const { issues } = JSON.parse(machine.stdout);
    const problem = issues.find(({ params }) => params.name === "vips");
    assert.match(problem.message, /required Windows DLL could not be found/u);
    assert.equal(problem.diagnostic.status, 0xC0000135);
    assert.match(problem.diagnostic.message, /required Windows DLL could not be found/u);
});
