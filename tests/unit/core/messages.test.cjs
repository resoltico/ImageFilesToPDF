"use strict";
const { inspectModule } = require("../ports/inspect-module.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const { message } = require("../../../src/core/messages.js");
const { MESSAGES } = inspectModule(require.resolve("../../../src/core/messages.js"), ["MESSAGES"]);

test("every catalog form supplies visible wording and replaces its declared placeholders", () => {
    for (const [id, forms] of Object.entries(MESSAGES)) {
        const templates = typeof forms === "string" ? [[null, forms]] : [[1, forms.one], [2, forms.other]];
        for (const [count, template] of templates) {
            assert.match(template, /\S/u, id);
            const names = Array.from(template.matchAll(/\{(?<name>[A-Za-z]\w*)\}/gu), ({ groups }) => groups.name);
            const params = Object.fromEntries(names.map((name) => [name, name === "count" ? count : `<${name}>`]));
            const rendered = message(id, params);
            assert.doesNotMatch(rendered, /[{}]/u, id);
            for (const value of Object.values(params)) { assert.ok(rendered.includes(String(value)), id); }
        }
    }
});

test("parameter values are inserted literally without cascading substitution", () => {
    assert.equal(message("fileIssue", { path: "{reason}", reason: "$&" }), "{reason}: $&");
});

test("the publication failure names where the PDF went", () => {
    const { publicationFailureDetails } = require("../../../src/core/messages.js");
    const text = publicationFailureDetails(["Permission denied."], "/Users/u/Downloads/photo.pdf");
    assert.ok(text.endsWith(message("publicationWhereabouts", { path: "/Users/u/Downloads/photo.pdf" })), text);
    assert.match(text, /\/Users\/u\/Downloads\/photo\.pdf/u);
});

test("supported English is still required when locale negotiation finds no match", (context) => {
    const { renderingLocale } = require("../../../src/core/messages.js");
    context.mock.method(Intl.NumberFormat, "supportedLocalesOf", () => []);
    assert.equal(renderingLocale("en-ZA"), "en-US");
});

test("a folder message uses the selected path renderer", () => {
    assert.match(message("publicationWhereabouts", { path: "/private/result.pdf" }, (path) => `display:${path}`), /display:\/private/u);
    assert.match(message("destinationUnavailable", { path: "/out" }, (path) => `display:${path}`), /display:\/out/u);
});
