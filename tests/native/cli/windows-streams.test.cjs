"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");
const { fixture, image } = require("../../integration/lib/workspace-fixture.cjs");
const { pngFixtures } = require("../../integration/lib/png-fixtures.cjs");

function machinePlan(root, run, inputs, output) {
    const request = path.join(root, "request.json");
    fs.writeFileSync(request, JSON.stringify({ schemaVersion: 2, contract: "image-files-to-pdf/request/destination",
        inputs, destination: { kind: "file", path: output }, allowPartial: true }));
    const result = run(["plan", "--request", request], { cwd: root, operation: "machine" });
    return { ...result, receipt: JSON.parse(result.stdout) };
}

test("Windows distinguishes relative streams from URLs for inputs and destinations", { skip: process.platform !== "win32" }, (context) => {
    const { root, run } = fixture(context);
    const output = path.join(root, "out.pdf");
    const plan = (inputs, destination) => machinePlan(root, run, inputs, destination);
    const selected = plan(["a.png:stream", "./a.png:stream", "album/a.png:stream",
        "https://example.invalid/a.png", pathToFileURL(image).href], output);
    assert.equal(selected.status, 1, selected.stdout + selected.stderr);
    assert.deepEqual(selected.receipt.rejected.map(({ code }) => code).sort(),
        ["alternate-stream", "alternate-stream", "alternate-stream", "remote-url"]);
    assert.deepEqual(selected.receipt.plan.documents[0].sources, [image]);
    const blocked = plan([image], "out.pdf:stream");
    assert.equal(blocked.status, 2, blocked.stdout + blocked.stderr);
    assert.equal(blocked.receipt.issues[0].code, "alternate-stream");
    const file = plan([image], pathToFileURL(output).href);
    assert.equal(file.status, 0, file.stdout + file.stderr);
    const wildcard = run(["--output", output, "a.png:stream*"], { operation: "plan" });
    assert.equal(wildcard.status, 1, wildcard.stdout + wildcard.stderr);
    assert.match(wildcard.stderr, /alternate data stream/u);
});

test("Windows advises how to disambiguate a bare spelling of a real extensionless stream",
    { skip: process.platform !== "win32" }, (context) => {
        const { root, run } = fixture(context);
        const file = path.join(root, "photo");
        const stream = `${file}:thumb.png`;
        const bytes = pngFixtures().still;
        fs.writeFileSync(file, "The stream has separate contents.");
        fs.writeFileSync(stream, bytes);
        assert.deepEqual(fs.readFileSync(`${stream}:$DATA`), bytes);
        const selected = machinePlan(root, run, ["photo:thumb.png", "photo:thumb.png:$DATA", "./photo:thumb.png",
            stream, "https://example.invalid/photo.png", pathToFileURL(image).href], path.join(root, "out.pdf"));
        assert.equal(selected.status, 1, selected.stdout + selected.stderr);
        assert.deepEqual(selected.receipt.rejected.map(({ code }) => code).sort(),
            ["alternate-stream", "alternate-stream", "alternate-stream", "ambiguous-colon-path", "remote-url"]);
        assert.match(selected.receipt.rejected.find(({ code }) => code === "ambiguous-colon-path").reason, /prefix.*\.\//iu);
        assert.deepEqual(selected.receipt.plan.documents[0].sources, [image]);
    });

test("Windows wildcard operands retain the bare-path ambiguity and explicit stream refusal",
    { skip: process.platform !== "win32" }, (context) => {
        const { root, run } = fixture(context);
        const output = path.join(root, "out.pdf");
        const bare = run(["--output", output, "photo:stream*"], { cwd: root, operation: "plan" });
        assert.equal(bare.status, 1, bare.stdout + bare.stderr);
        assert.match(bare.stderr, /prefix.*\.\//iu);
        const prefixed = run(["--output", output, "./photo:stream*"], { cwd: root, operation: "plan" });
        assert.equal(prefixed.status, 1, prefixed.stdout + prefixed.stderr);
        assert.match(prefixed.stderr, /alternate data stream/u);
    });

test("Windows destinations share the refusal for ambiguous bare spellings",
    { skip: process.platform !== "win32" }, (context) => {
        const { root, run } = fixture(context);
        const bare = machinePlan(root, run, [image], "report:stream");
        assert.equal(bare.status, 2, bare.stdout + bare.stderr);
        assert.equal(bare.receipt.issues[0].code, "ambiguous-colon-path");
        assert.match(bare.receipt.issues[0].message, /prefix.*\.\//iu);
        const prefixed = machinePlan(root, run, [image], "./report:stream");
        assert.equal(prefixed.status, 2, prefixed.stdout + prefixed.stderr);
        assert.equal(prefixed.receipt.issues[0].code, "alternate-stream");
    });
