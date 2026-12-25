"use strict";
const { inspectModule } = require("../ports/inspect-module.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const { runOutcome, failedRun } = require("../../../src/core/outcomes.js");
const { OperationError } = require("../../../src/core/errors.js");

const loaded = {};
test.before(() => {
    Object.assign(loaded,
        require("../../../src/core/run-report.js"),
        inspectModule(require.resolve("../../../src/core/run-report.js"), ["describeRejections"]));
});
const saved = { state: "saved", sources: ["/photos/a.jpg"], pages: 1, embeddedSourceMetadata: 0, issues: [], output: "/photos/a.pdf" };
const recovered = { state: "recovered", sources: ["/photos/b.jpg"], pages: 1, embeddedSourceMetadata: 0, issues: [], recovery: "/Downloads/b.pdf" };

test("saved, recovered and failed report sections are literal shared text", () => {
    assert.equal(loaded.reportText({ ...runOutcome([saved]), elapsedMs: 1000 }),
        "Created 1 PDF.\n\nSaved to:\n/photos/\na.pdf\n\nElapsed: 1 second");
    assert.equal(loaded.reportText(runOutcome([recovered])),
        "Finished with issues.\n1 PDF could not be saved where it was meant to go and was kept elsewhere; the location is below.\n\nSaved elsewhere:\n/Downloads/b.pdf\nThe requested destination was not used.");
    assert.equal(loaded.reportText(runOutcome([recovered, { ...recovered, recovery: "/Downloads/c.pdf" }])),
        "Finished with issues.\n2 PDFs could not be saved where they were meant to go and were kept elsewhere; the location is below.\n\nSaved elsewhere:\n/Downloads/b.pdf\nThe requested destination was not used.\n\n/Downloads/c.pdf\nThe requested destination was not used.");
    assert.equal(loaded.reportText(runOutcome([{ state: "failed", sources: ["/bad.jpg"], pages: 0, issues: [{ code: "damaged", message: "This image is damaged or incomplete." }] }])),
        "Finished with issues.\nNo PDF was created.\n\n1 PDF failed.\n\nCould not convert:\n/bad.jpg: This image is damaged or incomplete.");
});

test("counts, folders and stop wording retain exact layout", () => {
    const result = runOutcome([saved, { ...saved, output: "/photos/c.pdf" }, { ...saved, output: "/other/d.pdf" },
        { state: "not-started", sources: ["/unstarted.jpg"], pages: 0, issues: [] },
        { state: "canceled", sources: ["/stopped.jpg"], pages: 0, issues: [] }]);
    assert.equal(loaded.reportText(result),
        "Stopped.\nCreated 3 PDFs.\n\n2 PDFs not created.\n\nSaved to:\n/photos/\na.pdf\nc.pdf\n\n/other/\nd.pdf");
    assert.equal(loaded.reportText(runOutcome([saved]), false), "Saved to:\n/photos/\na.pdf");
});

test("no-image and refusal wording covers both selection shapes", () => {
    assert.equal(loaded.describeNoImages([]), "No images selected.\n\nSelect image files or folders in Finder, then run the action again.\n\nSupported: JPEG, PNG, HEIC, TIFF, WebP or AVIF.");
    const rejected = [{ name: "bad.gif", path: "", reason: "Unsupported." }];
    assert.equal(loaded.describeNoImages(rejected), "Nothing to convert.\n\nNot included from your selection:\nbad.gif: Unsupported.");
    assert.equal(loaded.describeNoImages(rejected, false), "Not included from your selection:\nbad.gif: Unsupported.");
    assert.equal(loaded.describeRejections(rejected, "Refused:"), "Refused:\nbad.gif: Unsupported.");
});

test("core classifies pre-work request and settings errors as invalid", () => {
    for (const stage of ["request", "settings"]) {
        const issues = [{ code: "invalid", stage, message: "Correct the setting." }];
        const result = failedRun(new OperationError("Correct the setting.", { issues }));
        assert.equal(result.state, "invalid-request");
        assert.equal(loaded.reportText(result), "The request is invalid.\n\nCorrect the setting.");
        assert.equal(loaded.reportText(result, false), "Correct the setting.");
        assert.equal(runOutcome([saved], [], issues).state, "incomplete");
    }
    assert.equal(runOutcome([], [], [{ code: "operation", stage: "setup", message: "Missing tool." }]).state, "setup-failed");
});

test("expected setup refusal has its own literal headline and no conversion heading", () => {
    const result = failedRun(new OperationError("vipsheader could not read the built-in PNG image."));
    assert.equal(result.state, "setup-failed");
    assert.equal(loaded.reportText(result), "Setup failed.\n\nvipsheader could not read the built-in PNG image.");
    assert.equal(loaded.reportText(result, false), "vipsheader could not read the built-in PNG image.");
});

test("a stop with no output has one headline and no duplicate not-created sentence", () => {
    const stopped = { state: "canceled", sources: ["/stop.jpg"], pages: 0, issues: [] };
    const result = runOutcome([stopped, { ...stopped, state: "not-started" }]);
    assert.equal(loaded.reportText(result), "Stopped. No PDF was created.\n\n2 PDFs not created.");
    const kept = runOutcome([recovered], [], [{ code: "canceled", stage: "publication" }]);
    assert.equal(loaded.reportText(kept), "Stopped.\n1 PDF could not be saved where it was meant to go and was kept elsewhere; the location is below.\n\nSaved elsewhere:\n/Downloads/b.pdf\nThe requested destination was not used.");
});

test("recovered paths have one plain cause and failed-only headings preserve other issues", () => {
    const primary = { code: "publication", stage: "publication", message: "Could not use the target.", diagnostic: { message: "  Permission  denied.\nRead only.  " } };
    const cleanup = { code: "cleanup", stage: "cleanup", message: "Temporary work was retained." };
    const kept = { ...recovered, recovery: "/Downloads/a  b.pdf", issues: [primary, cleanup] };
    const fault = { code: "fault", stage: "execution", message: "Run cleanup failed." };
    const text = loaded.reportText(runOutcome([kept, { ...saved, issues: [cleanup] }], [], [fault]));
    assert.ok(text.includes("Saved elsewhere:\n/Downloads/a  b.pdf\nCould not use the target."));
    assert.doesNotMatch(text, /Could not convert:/u);
    assert.match(text, /Other issues:/u);
    assert.match(text, /Temporary work was retained/u); assert.match(text, /Run cleanup failed/u);
    const reasons = { ...recovered, issues: [{ code: "publication", stage: "publication", message: "Generic.", diagnostic: [" ", "Cross-device\nrename is unavailable."] }] };
    assert.match(loaded.reportText(runOutcome([reasons])), /Saved elsewhere:[\s\S]*Generic\./u);
    const stopped = { ...recovered, issues: [{ code: "canceled", stage: "publication", message: "Stopped before saving." }, cleanup] };
    assert.match(loaded.reportText(runOutcome([stopped])), /Saved elsewhere:[\s\S]*Stopped before saving\./u);
    assert.match(loaded.reportText(runOutcome([stopped])), /Other issues:[\s\S]*Temporary work was retained/u);
});

test("recovery prefers the actual publication failure and keeps every other issue", () => {
    const { summarizeRun } = require("../../../src/core/run-summary.js");
    const cleanup = { code: "cleanup", stage: "cleanup", source: "/cleanup/owned.v", message: "Earlier cleanup failed." };
    const canceled = { code: "canceled", stage: "publication", message: "Stopped before publication." };
    const publication = { code: "publication", stage: "publication", message: "Generic publication failure.", diagnostic: { message: "Permission denied.\nCannot create output." } };
    const trailing = { code: "cleanup", stage: "cleanup", message: "Later cleanup failed." };
    const result = runOutcome([{ ...recovered, issues: [cleanup, canceled, publication, trailing] }], [], [{ code: "fault", stage: "cleanup", message: "Run-level problem." }]);
    assert.equal(summarizeRun(result).recoveries[0].cause, publication);
    assert.deepEqual(summarizeRun(result).failures, []);
    assert.equal(loaded.reportText({ ...result, elapsedMs: 2000 }),
        "Stopped.\n1 PDF could not be saved where it was meant to go and was kept elsewhere; the location is below.\n\nSaved elsewhere:\n/Downloads/b.pdf\nGeneric publication failure.\n\nOther issues:\n/cleanup/owned.v: Earlier cleanup failed.\n/photos/b.jpg: Later cleanup failed.\nRun-level problem.\n\nElapsed: 2 seconds");
    const stopped = runOutcome([{ ...recovered, issues: [cleanup, canceled, trailing] }]);
    assert.equal(summarizeRun(stopped).recoveries[0].cause, canceled);
    assert.ok(loaded.reportText(stopped).includes("Saved elsewhere:\n/Downloads/b.pdf\nStopped before publication."));
});


test("failed documents retain separate copyable path lines", () => {
    const failed = ["/first.jpg", "/second.png"].map((path) => ({ state: "failed", sources: [path], pages: 0,
        issues: [{ code: "damaged", stage: "preparation", message: "This image is damaged." }] }));
    assert.equal(loaded.reportText(runOutcome(failed)),
        "Finished with issues.\nNo PDF was created.\n\n2 PDFs failed.\n\nCould not convert:\n/first.jpg: This image is damaged.\n/second.png: This image is damaged.");
});

test("a run with nothing to count reports no counts line", () => {
    const { issueMessage } = require("../../../src/core/messages.js");
    const text = loaded.reportText(runOutcome([], [], [issueMessage("no-images", "selection", "noImagesAdmitted")]), true, (path) => path);
    assert.equal(text, "Nothing to convert.");
});

test("completion formats saved and refused basenames without altering structured evidence", () => {
    const output = "/photos/one\n.pdf";
    const rejected = [{ name: "bad\\u{a}.gif", path: "", reason: "Unsupported." }];
    const result = runOutcome([{ ...saved, output }], rejected);
    const detail = loaded.reportText(result, false);
    assert.match(detail, /\/photos\/\none\\u\{a\}\.pdf/u);
    assert.match(detail, /bad\\\\u\{a\}\.gif: Unsupported/u);
    assert.equal(result.documents[0].output, output);
    assert.deepEqual(result.rejected, rejected);
});

test("human setup reporting uses the catalog parameters while preserving machine data", () => {
    const { setupFailure, setupToolProblem } = require("../../../src/core/setup.js");
    const error = setupFailure([setupToolProblem("tool-missing", "vips", undefined, { cause: "missing" }), setupToolProblem("tool-missing", "vipsheader", undefined, { cause: "missing" })], "darwin");
    const text = loaded.reportText({ ...runOutcome([], [], error.issues), duplicates: [], skipped: [] }, true, undefined, "en-ZA");
    assert.match(text, /Install libvips\./u);
    assert.deepEqual(error.issues.at(-1).params, { platform: "darwin", packages: ["libvips"] });
});

test("the result sections share the reviewed exclusion count and keep diagnostic text separate", () => {
    const refused = [{ path: "/bad.jpg", name: "bad.jpg", reason: "Unsupported." }];
    const result = runOutcome([saved, { ...saved, output: "/photos/again.pdf" }], refused);
    const report = loaded.reportSections({ ...result, reviewed: true }, { fullPaths: true });
    assert.deepEqual(report, [
        { channel: "result", text: "Created 2 PDFs." },
        { channel: "result", text: "1 image not included." },
        { channel: "result", text: "Saved to:\n/photos/a.pdf\n/photos/again.pdf" },
        { channel: "diagnostic", text: "Not included from your selection:\n/bad.jpg: Unsupported." }
    ]);
});

test("plans publish settings and copyable paths separately from their refusals", () => {
    const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");
    const refused = [{ name: "broken.jpg", path: "/broken.jpg", reason: "Damaged." }];
    const view = { operation: "plan", locale: "en-US" };
    const plan = { settings: { ...DEFAULT_SETTINGS, resolutionLimit: 1017 }, destination: { kind: "file", path: "/result.pdf" }, documents: [{ sources: ["/photo.jpg"],
        target: { kind: "exact-file", path: "/result.pdf", occupancy: "available" } }] };
    assert.deepEqual(loaded.reportSections({ plan, issues: [], rejected: refused }, view), [
        { channel: "result", text: ["Plan includes 1 PDF.", "Effective page settings",
            "  Image metadata — strip", "  Paper size — A4", "  Orientation — Portrait",
        "  Minimum margin — 0% (Percent of the shorter page side, applied to each edge)", "  Maximum resolution — 1,017 ppi",
            "  JPEG quality — 82 (JPEG re-encoding only)", "  Page background — #FFFFFF", "Destination", "  PDF files — combined", "Exact PDF destination: /result.pdf",
            "  /photo.jpg"].join("\n") },
        { channel: "diagnostic", text: "Not included from your selection:\n/broken.jpg: Damaged." }
    ]);
    assert.deepEqual(loaded.reportSections({ plan: null, issues: [{ message: "Invalid request." }, { message: "A setting needs correction." }], rejected: [] }, view),
        [{ channel: "diagnostic", text: "Invalid request.\nA setting needs correction." }]);
    const limited = loaded.reportSections({ plan: { ...plan, rasterBudgetLimitedPages: 2 }, issues: [], rejected: [] }, view);
    assert.match(limited[0].text, /100 megapixel raster budget for 2 pages/u);
});

test("the shared result names saved and recovered PDFs with source metadata", () => {
    const documents = [{ ...saved, embeddedSourceMetadata: 1 }, { ...recovered, pages: 2, embeddedSourceMetadata: 2 }];
    const report = loaded.reportSections(runOutcome(documents));
    assert.deepEqual(report.at(-1), { channel: "result", text: [
        "Source image metadata was kept on 1 page of /photos/a.pdf.",
        "Source image metadata was kept on 2 pages of /Downloads/b.pdf."
    ].join("\n") });
});

test("separate human results pair source and PDF and count hidden entries once", () => {
    const outcome = { ...runOutcome([saved]), settings: { mode: "separate" },
        skipped: [{ path: "/photos/.DS_Store", code: "hidden" }, { path: "/photos/._a.jpg", code: "hidden" }] };
    assert.deepEqual(loaded.reportSections(outcome, { fullPaths: true }), [
        { channel: "result", text: "Created 1 PDF." },
        { channel: "result", text: "Saved to:\n/photos/a.jpg → /photos/a.pdf" },
        { channel: "result", text: "2 hidden items skipped." }
    ]);
    assert.equal(outcome.skipped.length, 2);
});

test("a destination refusal before any PDF work gives the reason in the result headline", () => {
    const issue = { code: "output-exists", stage: "publication", message: "A folder already exists at /out.pdf." };
    assert.deepEqual(loaded.reportSections(runOutcome([], [], [issue])), [
        { channel: "result", text: "No PDF was created. A folder already exists at /out.pdf." }
    ]);
});

test("operational destination refusals become the headline and leave independent problems in details", () => {
    const other = { code: "fault", stage: "cleanup", message: "An independent cleanup failed." };
    for (const code of ["destination-changed", "destination-unreadable", "destination-read-only", "destination-denied", "destination-unavailable", "destination-in-use"]) {
        const result = runOutcome([], [], [{ code, stage: "planning", message: "The destination cannot be used." }, other]);
        assert.deepEqual(loaded.reportSections(result), [
            { channel: "result", text: "No PDF was created. The destination cannot be used." },
            { channel: "diagnostic", text: "Other issues:\nAn independent cleanup failed." }
        ]);
    }
});

test("an unconfirmed report still counts each known PDF and pairs a recovered separate PDF with its source", () => {
    const result = { ...runOutcome([saved, recovered], [], [{
        code: "outcome-unconfirmed", message: "The receipt ended early."
    }]), settings: { mode: "separate" } };
    const text = loaded.reportText(result);
    assert.match(text, /^The final PDF results could not be confirmed\./u);
    assert.match(text, /^1 PDF saved; 1 PDF recovered\.$/mu);
    assert.match(text, /^\/photos\/a\.jpg → a\.pdf$/mu);
    assert.match(text, /^\/photos\/b\.jpg → \/Downloads\/b\.pdf$/mu);
});

test("human CLI reports an observed missing destination and preserves stderr-only syntax refusals", () => {
    const view = { operation: "convert", requestHeadline: false, fullPaths: true };
    for (const [code, reason] of [["destination-missing", "The destination folder does not exist: /out."],
        ["destination-not-folder", "The destination is not a folder: /out."]]) {
        const outcome = runOutcome([], [], [{ code, stage: "request", message: reason }]);
        assert.deepEqual(loaded.reportSections(outcome, view), [{ channel: "result", text: `No PDF was created. ${reason}` }]);
    }
    const invalid = runOutcome([], [], [{ code: "destination-filename", stage: "request", message: "Choose a PDF filename." }]);
    assert.deepEqual(loaded.reportSections({ ...invalid, elapsedMs: 2000 }, view),
        [{ channel: "diagnostic", text: "Choose a PDF filename." }]);
});

test("other reports stay visible without an invalid-request headline and published PDFs keep their paths", () => {
    const view = { requestHeadline: false, fullPaths: true };
    const clash = { code: "output-exists", stage: "publication", message: "Another PDF already exists." };
    const result = runOutcome([saved], [], [clash]);
    const sections = loaded.reportSections({ ...result, elapsedMs: 2000 }, view);
    assert.deepEqual(sections, [
        { channel: "result", text: "Finished with issues.\nCreated 1 PDF." },
        { channel: "result", text: "Saved to:\n/photos/a.pdf" },
        { channel: "diagnostic", text: "Other issues:\nAnother PDF already exists." },
        { channel: "result", text: "Elapsed: 2 seconds" }
    ]);
    assert.deepEqual(loaded.reportSections({ plan: null, issues: [clash], rejected: [] }, { ...view, operation: "plan" }),
        [{ channel: "diagnostic", text: clash.message }]);
    const { summarizeRun } = require("../../../src/core/run-summary.js");
    assert.equal(summarizeRun({ ...runOutcome([], [], [clash]), state: "canceled" }).destinationRefusal, undefined);
});

test("human reports show a stable notice for an unreadable recovery record", () => {
    const sections = loaded.reportSections(runOutcome([], [], [], [
        { kind: "workspace-journal-unreadable", path: "/state/adopted", message: "Private diagnostic detail." }
    ]));
    assert.equal(sections.at(-1).text, "Files from an earlier run at /state/adopted could not be checked. Preserve any PDFs you need, then contact support.");
});

test("an interrupted validation notice identifies the retained PDF", () => {
    const sections = loaded.reportSections(runOutcome([], [], [], [
        { kind: "interrupted-validation-pending", path: "/archive/recovered.pdf" }
    ]));
    assert.match(sections.at(-1).text, /\/archive\/recovered\.pdf/u);
});
