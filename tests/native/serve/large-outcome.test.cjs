"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");
const { serve } = require("../../../src/serve/serve.js");
const { serverFrames, paired } = require("../../unit/ports/terminal-fixture.cjs");

test("the serving engine and paired Finder can report a path list larger than the former whole-result limit", async () => {
    const component = `/${"long-name-".repeat(24)}`;
    const prefix = `/selections${component.repeat(15)}`;
    const count = 10000;
    assert.ok(count * prefix.length > 33554432);
    const documents = Array.from({ length: count }, (unused, index) => {
        const path = `${prefix}/photo-${index}`;
        return { state: "saved", sources: [`${path}.png`], target: { kind: "automatic", path: `${path}.pdf` }, embeddedSourceMetadata: 0, output: `${path}.pdf`, pages: 1, issues: [] };
    });
    const receipt = { state: "complete", settings: DEFAULT_SETTINGS, documents, rejected: [], duplicates: [], skipped: [], issues: [], diagnostics: [] };
    const { status, written } = await serverFrames(serve, receipt);
    assert.equal(status, 0);
    assert.deepEqual(paired(written, status)(), receipt);
});
