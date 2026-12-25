"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { inspectModule } = require("../ports/inspect-module.cjs");
const { defaultAnswers } = require("../../../src/finder/quick-action/settings-model.js");
const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");

function nativeAdapter(responses) {
    const { openDraft } = inspectModule(require.resolve("../../../src/finder/quick-action/conversion-form.js"), ["openDraft"]);
    const written = [];
    const property = (key, label = key) => {
        let current = "";
        return Object.defineProperty({}, key, { get: () => current, set: (value) => { current = value; written.push([label, value]); } });
    };
    const details = property("string");
    const primary = property("title");
    const destinationControl = property("title", "destinationTitle");
    destinationControl.setAccessibilityHelp = (value) => {
        destinationControl.accessibilityHelp = value;
        written.push(["destinationHelp", value]);
    };
    const filename = property("stringValue", "filename");
    let shown = null;
    let unchangedEdit = false;
    let committed = defaultAnswers();
    const highlighting = [];
    const visibility = [];
    const reads = [];
    const fakeModal = (unused, spec) => {
        shown = spec;
        return { built: { details: { documentView: details }, controls: { destination: destinationControl, filename } },
            alert: { buttons: { objectAtIndex: (index) => [primary, {}][index] } },
            run(changed) {
                const response = responses.shift();
                if (unchangedEdit) { changed({ ...defaultAnswers(), quality: "082" }); }
                if (response === 1002) {
                    changed({ ...defaultAnswers(), mode: "separate" });
                    changed(defaultAnswers());
                }
                return response;
            },
            answers(commit = true) { reads.push(commit); return commit ? committed : defaultAnswers(); },
            setRowVisible(field, visible) { visibility.push([field, visible]); },
            showProblems(problems, focusInvalid) { highlighting.push({ problems, focusInvalid }); } };
    };
    const ns = Object.assign((value) => value, {
        NSOpenPanel: { openPanel: { runModal: 1, URL: { path: "/case" } } }, NSModalResponseOK: 1
    });
    const app = { displayDialog: () => ({ buttonReturned: "Save to…" }) };
    const native = openDraft({ ns, objc: { unwrap: (value) => value } }, { rows: [{ key: "quality" }], selectionDetails: {} }, app, fakeModal);
    return { native, shown, details, primary, destinationControl, filename, written, highlighting, reads, visibility,
        setCommitted(answers) { committed = answers; }, enableUnchangedEdit() { unchangedEdit = true; } };
}

test("the native form adapter puts destination in the labelled settings row", () => {
    const { native, shown, details, primary, destinationControl, visibility, written } = nativeAdapter([1000, 1002, 1001, 2000, -1001]);
    const automatic = { kind: "beside-sources", mode: "combined" };
    assert.deepEqual(native.choose(DEFAULT_SETTINGS, automatic), { kind: "file", folder: "/case" });
    assert.deepEqual(shown.buttons, ["Preview", "Cancel"]);
    assert.deepEqual(shown.rows, [
        { key: "quality" },
        { key: "destination", kind: "action", label: "Destination:", value: "Beside Sources…", response: 1002, hint: "Choose where to save the combined PDF." },
        { key: "filename", kind: "text", label: "PDF filename:", value: "Images.pdf", hint: "Include .pdf." }
    ]);
    assert.equal(shown.detail, "Choose the settings and destination, then preview.");
    const unchanged = native.show("Engine checked the exact path", "Create", undefined, { destinationKind: "file" });
    assert.equal(destinationControl.title, "Selected PDF…");
    assert.deepEqual(visibility, [["customWidthMicrometres", false], ["customHeightMicrometres", false], ["physicalPpi", false], ["filename", true]]);
    assert.equal(unchanged.action, "submit");
    assert.equal(unchanged.modeChanged, false);
    assert.equal(unchanged.edited, false);
    assert.equal(details.string, "Engine checked the exact path");
    assert.deepEqual([primary.title, primary.enabled], ["Create", true]);
    const observed = [];
    assert.deepEqual(native.show("Review", "Create", (answers, invalidated) => {
        observed.push([answers.mode, invalidated]);
        return { note: "The draft changed.", label: "Preview", destinationKind: "beside-sources" };
    }, { destinationKind: "file" }), { action: "choose", primary: "Preview", answers: defaultAnswers(), modeChanged: true, edited: true });
    assert.deepEqual(observed, [["separate", true], ["combined", true]]);
    assert.equal(details.string, "The draft changed.");
    assert.equal(destinationControl.title, "Beside Sources…");
    assert.deepEqual(visibility.filter(([field]) => field === "filename").map(([, visible]) => visible), [true, true, false, false]);
    assert.deepEqual(written.filter(([field]) => field === "destinationHelp"), [
        ["destinationHelp", "Choose where to save the combined PDF."],
        ["destinationHelp", "Choose where to save the separate PDFs."],
        ["destinationHelp", "Choose where to save the combined PDF."]
    ]);
    assert.throws(() => native.show("", "Preview"), /Stopped\./u);
    assert.throws(() => native.show("", "Preview"), /Stopped\./u);
    assert.equal(native.show("", "Preview"), null);
});

test("the native adapter forwards initial and live errors and detects a committed edit without notification", () => {
    const { native, highlighting, reads, primary, destinationControl, setCommitted } = nativeAdapter([1002, 1000]);
    const prior = [{ key: "quality", message: "Initial quality issue." }, { code: "output-exists", message: "General issue." }];
    const current = [{ field: "mode", message: "Live mode issue." }];
    const first = native.show("Review", "Preview", () => {
        assert.equal(primary.enabled, false);
        return { label: "Preview", note: "Live", problems: current, destinationKind: "beside-sources" };
    },
        { problems: prior, focusInvalid: true });
    assert.equal(first.edited, true);
    assert.equal(primary.enabled, false);
    assert.deepEqual(highlighting, [
        { problems: prior, focusInvalid: true },
        { problems: current, focusInvalid: undefined },
        { problems: current, focusInvalid: undefined }
    ]);
    setCommitted({ ...defaultAnswers(), quality: "082" });
    const committed = native.show("Review", "Create", undefined, { destinationKind: "directory" });
    assert.deepEqual(reads, [false, true, false, true]);
    assert.deepEqual([committed.edited, destinationControl.title], [true, "Selected folder…"]);
});

test("a live mode switch resets the abandoned filename once, even when the user switches back", () => {
    const { native, filename, written, enableUnchangedEdit } = nativeAdapter([1002]);
    filename.stringValue = "Abandoned.pdf";
    enableUnchangedEdit();
    const names = [];
    native.show("Review", "Create", (answers) => {
        names.push([answers.mode, filename.stringValue]);
        return { label: "Preview", note: "Edited draft", destinationKind: "beside-sources" };
    }, { destinationKind: "file" });
    assert.deepEqual(names, [["combined", "Abandoned.pdf"], ["separate", "Images.pdf"], ["combined", "Images.pdf"]]);
    assert.deepEqual(written.filter(([field]) => field === "filename"), [["filename", "Abandoned.pdf"], ["filename", "Images.pdf"]]);
});

test("a same-mode edit that preserves preview text and action does not redraw the native details", () => {
    const { native, primary, written, enableUnchangedEdit } = nativeAdapter([1000]);
    enableUnchangedEdit();
    const same = native.show("No change", "Create", (answers, invalidated) => {
        assert.equal(answers.quality, "082");
        assert.equal(primary.enabled, true);
        assert.equal(invalidated, false);
        return { note: "No change", label: "Create", destinationKind: "beside-sources" };
    }, { problems: [{ code: "output-exists", message: "General issue." }] });
    assert.equal(same.modeChanged, false);
    assert.equal(same.edited, true);
    assert.deepEqual(written, [["string", "No change"], ["title", "Create"], ["destinationTitle", "Beside Sources…"],
        ["destinationHelp", "Choose where to save the combined PDF."]]);
});
