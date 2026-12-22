"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");
const { fixture, image } = require("../../integration/lib/workspace-fixture.cjs");

test("Windows distinguishes relative streams from URLs for inputs and destinations", { skip: process.platform !== "win32" }, (context) => {
    const { root, run } = fixture(context);
    const output = path.join(root, "out.pdf");
    const request = path.join(root, "request.json");
    function plan(inputs, destination) {
        fs.writeFileSync(request, JSON.stringify({ schemaVersion: 2, contract: "image-files-to-pdf/request/destination",
            inputs, destination: { kind: "file", path: destination }, allowPartial: true }));
        const result = run(["plan", "--request", request], { operation: "machine" });
        return { ...result, receipt: JSON.parse(result.stdout) };
    }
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
