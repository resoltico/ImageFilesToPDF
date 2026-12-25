"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

async function writeWindowsFixture(directory, version, pixels) {
    const compiler = path.join(process.env.SystemRoot, "Microsoft.NET/Framework/v4.0.30319/csc.exe");
    const source = path.join(directory, "fixture.cs");
    await fs.writeFile(source, `using System;
class Fixture {
    static int Main(string[] args) {
        if (String.Join(" ", args) == "version") Console.WriteLine("version: v${version}");
        else if (String.Join(" ", args) == "--conf disable config inspect --json")
            Console.WriteLine(@"{""limits"":{""maxImagePixels"":${pixels}}}");
        else return 2;
        return 0;
    }
}
`);
    execFileSync(compiler, ["/nologo", "/out:pdfcpu.exe", source], { cwd: directory });
}

async function checkPrerequisite(version, pixels) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ImageFilesToPDF-prerequisite-"));
    const source = `#!${process.execPath}
const assert = require("node:assert/strict");
if (process.argv[2] === "version") {
    console.log(${JSON.stringify(`version: v${version}`)});
} else {
    assert.deepEqual(process.argv.slice(2), ["--conf", "disable", "config", "inspect", "--json"]);
    console.log(JSON.stringify({limits: {maxImagePixels: ${pixels}}}));
}
`;

    try {
        if (process.platform === "win32") { await writeWindowsFixture(directory, version, pixels); }
        else { await fs.writeFile(path.join(directory, "pdfcpu"), source, { mode: 0o700 }); }

        return spawnSync(process.execPath, [path.resolve(__dirname, "../../../tools/check-pdfcpu.mjs")], {
            env: { ...process.env, PATH: [directory, process.env.PATH].join(path.delimiter) },
            encoding: "utf8"
        });
    } finally {
        await fs.rm(directory, { recursive: true, force: true });
    }
}

test("the QA prerequisite accepts stable releases covering the page raster budget", async () => {
    for (const [version, pixels] of [["0.16.4", 100000000], ["0.16.12", 100000001]]) {
        const result = await checkPrerequisite(version, pixels);
        assert.equal(result.status, 0, result.stderr);
        assert.ok(result.stdout.includes(`Stateless image pixel limit: ${pixels}`));
    }
});

test("the QA prerequisite rejects older and unstable releases", async () => {
    for (const version of ["0.16.3", "0.17.0-rc.1"]) {
        const result = await checkPrerequisite(version, 100000000);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /Version 0\.16\.4 or later is required/u);
    }
});

test("the QA prerequisite rejects a validator that cannot cover the page raster budget", async () => {
    const result = await checkPrerequisite("0.16.4", 99999999);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /stateless image pixel limit must cover/u);
});
