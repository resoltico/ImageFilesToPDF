"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { displayPath, visibleText } = require("../../../src/core/display-path.js");
const { issueMessage, message, renderTemplate } = require("../../../src/core/messages.js");
const { planDiagnosticLines, provisionalOccupancy } = require("../../../src/core/plan-diagnostics.js");

test("path encoding preserves ordinary spelling and distinguishes controls from escape text", () => {
    assert.equal(displayPath("C:\\Photos\\Front.png"), "C:\\Photos\\Front.png");
    assert.equal(displayPath("/x/new\nline.png"), "/x/new\\u{a}line.png");
    assert.equal(displayPath("/x/new\\u{a}line.png"), "/x/new\\\\u{a}line.png");
    assert.equal(displayPath("/x/new\\\nline.png"), "/x/new\\\\\\u{a}line.png");
    assert.equal(displayPath("\\\\u{a}"), "\\\\\\\\u{a}");
    assert.equal(displayPath("a\r\u2028\u2029\u202e\u2068\u2069\u001b\ud800b"),
        "a\\u{d}\\u{2028}\\u{2029}\\u{202e}\\u{2068}\\u{2069}\\u{1b}\\u{d800}b");
    assert.equal(visibleText("raw\n\\u{a}"), "raw\\u{a}\\\\u{a}");
    assert.equal(visibleText("raw\u202e\\u{202e}"), "raw\\u{202e}\\\\u{202e}");
});

test("message paths are isolated before interpolation and structured values stay raw", () => {
    const path = "/in/دفتر-אב\n.pdf";
    assert.equal(displayPath(path), "\u2068/in/دفتر-אב\\u{a}.pdf\u2069");
    const issue = issueMessage("output-exists", "publication", "outputExists", { path });
    assert.deepEqual(issue.params, { path });
    assert.equal(issue.message, "The requested PDF destination is occupied: \u2068/in/دفتر-אב\\u{a}.pdf\u2069.");
    assert.equal(message("validationUnconfirmed", { path }), "Validation was not confirmed; the candidate PDF remains here:\n\u2068/in/دفتر-אב\\u{a}.pdf\u2069");
    assert.equal(message("destinationComparisonUnavailableAtPath", { folder: "/tmp/a\n" }),
        "Output names could not be compared in this destination: /tmp/a\\u{a}");
    assert.equal(message("destinationDirectoryUnverified", { directory: "/tmp/a\n" }),
        "The destination directory could not be verified: /tmp/a\\u{a}");
    assert.equal(message("selectionDuplicate", { path: "/other", admitted: "/tmp/a\n" }), "Duplicate /other (using /tmp/a\\u{a}).");
    assert.equal(message("fileIssue", { path: "C:/a", reason: "Occupied." }, (value) => value.replaceAll("/", "\\")), "C:\\a: Occupied.");
    assert.equal(renderTemplate("{label} {count}", { label: "PDFs", count: 2 }), "PDFs 2");
});

test("copyable Unicode paths retain their spelling unless their bidi class requires isolation", () => {
    for (const path of ["/case/été.pdf", "/case/e\u0301te\u0301.pdf", "/case/写真-ελληνικά.pdf", "C:\\Photos\\été.pdf", "/case/emoji-😀.pdf"]) {
        assert.equal(displayPath(path), path);
    }
    for (const path of ["/case/שלום.pdf", "/case/دفتر.pdf", "/case/١٢.pdf", "/case/\u{10900}.pdf"]) {
        assert.equal(displayPath(path), `\u2068${path}\u2069`);
    }
});

test("only known planning diagnostics are rendered, with path encoding at the insertion", () => {
    assert.deepEqual(planDiagnosticLines(), []);
    const diagnostic = provisionalOccupancy("C:/case/\u202e.pdf", true);
    const missingCheck = provisionalOccupancy("C:/case/file.pdf", false);
    const native = (value) => displayPath(value.replaceAll("/", "\\"));
    assert.deepEqual(planDiagnosticLines([diagnostic, { code: "workspace-retained" }, missingCheck], native), [
        "The provisional PDF destination is currently occupied: C:\\case\\\\\\u{202e}.pdf. Conversion will check the final name.",
        "The provisional PDF destination could not be checked: C:\\case\\file.pdf. Conversion will check the final name."
    ]);
});
