"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { conversionForm } = require("../../../src/finder/quick-action/conversion-form.js");
const { defaultAnswers } = require("../../../src/finder/quick-action/settings-model.js");
const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");

const exact = { kind: "file", path: "/case/annex.pdf" };
const automatic = { kind: "beside-sources", mode: "combined" };
const separateAutomatic = { ...automatic, mode: "separate" };
const makePlan = (destination, settings = DEFAULT_SETTINGS) => ({
    destination, settings,
    documents: [{ target: { kind: { file: "exact-file", directory: "exact-directory" }[destination.kind] ?? "automatic",
        path: destination.path ?? "/input/photo.pdf", occupancy: "available" }, sources: ["/input/photo.png"] }]
});
const step = (action, changes = {}, modeChanged = false) => ({ action, answers: { ...defaultAnswers(), ...changes }, modeChanged });

function form({ actions, choices = [] }) {
    const displays = [];
    const choosers = [];
    const feedback = [];
    let opened = 0;
    const port = conversionForm({ displayDialog: () => ({ buttonReturned: "Beside Sources" }) }, () => {
        opened += 1;
        return {
            show(note, label, onEdit, corrections) {
                displays.push({ note, label });
                feedback.push(corrections);
                const next = actions.shift();
                next?.observe?.(onEdit);
                return next && { primary: label, ...next };
            },
            choose(settings, draft) { choosers.push({ mode: settings.mode, draft }); return choices.shift(); }
        };
    });
    return { port, displays, choosers, feedback, opened: () => opened };
}

test("the conversion form keeps the same controls through exact selection, chooser cancellation, preview and consent", () => {
    const { port, displays, choosers, feedback, opened } = form({
        actions: [step("choose"), step("choose"), step("submit")], choices: [exact, null]
    });
    const first = port.present({}, {});
    assert.deepEqual(first.destination, exact);
    assert.deepEqual(port.destination(first.settings), exact);
    assert.equal(port.preview(makePlan(exact), []), true);
    assert.equal(opened(), 1);
    assert.deepEqual(choosers, [{ mode: "combined", draft: automatic }, { mode: "combined", draft: exact }]);
    assert.deepEqual(displays.map(({ label }) => label), ["Preview", "Create", "Create"]);
    assert.deepEqual(feedback.map(({ filenameVisible }) => filenameVisible), [false, true, true]);
    assert.ok(displays.slice(1).every(({ note }) => note.includes("Exact PDF destination: /case/annex.pdf\n/input/photo.png")));
});

test("changed settings or mode require another engine preview before Create", () => {
    const directory = { kind: "directory", path: "/elsewhere" };
    const separate = { ...DEFAULT_SETTINGS, mode: "separate", quality: 17 };
    const { port, choosers, displays } = form({
        actions: [step("choose"), step("choose", { mode: "separate", quality: "17" }, true),
            step("submit", { mode: "separate", quality: "17" })], choices: [exact, directory]
    });
    port.present({}, {});
    assert.equal(port.preview(makePlan(exact), []), false);
    assert.deepEqual(choosers[1], { mode: "separate", draft: separateAutomatic });
    assert.deepEqual(port.present({}, {}).destination, directory);
    assert.equal(port.preview(makePlan(directory, separate), []), true);
    assert.match(displays.at(-1).note, /Destination: \/elsewhere/u);
    assert.doesNotMatch(displays.at(-1).note, /annex\.pdf/u);
});

test("occupied preview stays on Preview and reports the active issue", () => {
    const { port, displays } = form({ actions: [step("choose"), step("choose", { filename: "ignored.pdf" }), step("submit", { filename: "ignored.pdf" })], choices: [exact, automatic] });
    port.present({}, {});
    assert.equal(port.preview(makePlan(exact), [{ code: "output-exists", message: "That exact target is occupied." }]), false);
    assert.equal(displays.at(-1).label, "Preview");
    assert.match(displays.at(-1).note, /That exact target is occupied/u);
    assert.deepEqual(port.present({}, {}).destination, automatic);
    assert.equal(port.preview(makePlan(automatic), []), true);
});

test("field validation keeps the draft alive, and native unavailability falls back", () => {
    const { port, displays } = form({ actions: [step("submit", { quality: "800" }), step("submit"), null] });
    assert.equal(port.present({}, {}).settings.quality, 82);
    assert.match(displays[1].note, /JPEG quality.*100/u);
    assert.throws(() => port.preview(makePlan(automatic), []), /Stopped\./u);
    assert.equal(port.present({}, {}), null);
    assert.deepEqual(port.destination(DEFAULT_SETTINGS), automatic);
});

test("drafts with extra fields require a new preview", () => {
    const { inspectModule } = require("../ports/inspect-module.cjs");
    const { sameDraft } = inspectModule(require.resolve("../../../src/finder/quick-action/conversion-form.js"), ["sameDraft"]);
    assert.equal(sameDraft({ mode: "combined" }, { mode: "combined", quality: 82 }), false);
});
function nativeAdapter(responses) {
    const { inspectModule } = require("../ports/inspect-module.cjs");
    const { openDraft } = inspectModule(require.resolve("../../../src/finder/quick-action/conversion-form.js"), ["openDraft"]);
    const written = [];
    const property = (key, label = key) => {
        let current = "";
        return Object.defineProperty({}, key, { get: () => current, set: (value) => { current = value; written.push([label, value]); } });
    };
    const details = property("string");
    const primary = property("title");
    const destinationControl = property("title", "destinationTitle");
    let shown = null;
    let unchangedEdit = false;
    let committed = defaultAnswers();
    const highlighting = [];
    const visibility = [];
    const reads = [];
    const fakeModal = (unused, spec) => {
        shown = spec;
        return { built: { details: { documentView: details }, controls: { destination: destinationControl } },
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
    return { native, shown, details, primary, destinationControl, written, highlighting, reads, visibility,
        setCommitted(answers) { committed = answers; }, enableUnchangedEdit() { unchangedEdit = true; } };
}

test("the native form adapter puts destination in the labelled settings row", () => {
    const { native, shown, details, primary, destinationControl, visibility } = nativeAdapter([1000, 1002, 1001, 2000, -1001]);
    assert.deepEqual(native.choose(DEFAULT_SETTINGS, automatic), { kind: "file", folder: "/case" });
    assert.deepEqual(shown.buttons, ["Preview", "Cancel"]);
    assert.deepEqual(shown.rows, [
        { key: "quality" },
        { key: "destination", kind: "action", label: "Destination:", value: "Beside Sources…", response: 1002, hint: "Choose where to save the combined PDF." },
        { key: "filename", kind: "text", label: "PDF filename:", value: "Images.pdf", hint: "Include .pdf." }
    ]);
    assert.equal(shown.detail, "Choose the settings and destination, then preview.");
    const unchanged = native.show("Engine checked the exact path", "Create", undefined, { filenameVisible: true, destinationKind: "file" });
    assert.equal(destinationControl.title, "Selected PDF…");
    assert.deepEqual(visibility, [["filename", true]]);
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
test("feedback focuses on an invalid submit and leaves focus alone after an invalid chooser action", () => {
    const { port, feedback, choosers } = form({ actions: [
        step("choose", { quality: "900" }), step("submit", { quality: "900" }), step("submit")
    ] });
    const prior = [{ field: "quality", message: "Engine quality issue." }];
    assert.equal(port.present({}, {}, prior).settings.quality, 82);
    assert.deepEqual(feedback.map(({ focusInvalid }) => focusInvalid), [true, false, true]);
    assert.deepEqual(feedback[0].problems, prior);
    assert.match(feedback[1].problems[0].message, /quality.*100/u);
    assert.deepEqual(feedback[2].problems, feedback[1].problems);
    assert.deepEqual(choosers, []);
});
test("a chooser dismissal keeps issues until the underlying draft changes", () => {
    for (const edited of [false, true]) {
        const draft = edited ? { quality: "40" } : {};
        const issues = [{ code: "output-exists", message: "The chosen output is occupied." }];
        const live = (onEdit) => {
            assert.deepEqual(onEdit(defaultAnswers(), false, false).problems, issues);
        };
        const { port, feedback, displays } = form({ actions: [
            step("choose"), { ...step("choose", draft), edited, observe: live }, step("submit", draft)
        ], choices: [exact, null] });
        port.present({}, {});
        assert.equal(port.preview(makePlan(exact), issues), false);
        assert.equal(feedback.at(-1).focusInvalid, false);
        assert.deepEqual(feedback.at(-1).problems, edited ? undefined : issues);
        assert.equal(displays.at(-1).note.includes(issues[0].message), !edited);
    }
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
    assert.deepEqual(written, [["string", "No change"], ["title", "Create"], ["destinationTitle", "Beside Sources…"]]);
});

test("live edits invalidate preview even when settings normalize to the same value", () => {
    const first = (onEdit) => {
        assert.deepEqual(onEdit({ ...defaultAnswers(), quality: "17" }, false, true), { label: "Preview", note: "Destination: Beside Sources", problems: undefined, destinationKind: "beside-sources" });
    };
    const observe = (onEdit) => {
        const check = (quality, edited = true) => onEdit({ ...defaultAnswers(), quality }, false, edited);
        assert.equal(check("82", false).label, "Create");
        assert.match(check("82", false).note, /\/input\/photo\.png/u);
        assert.equal(check("082").label, "Preview");
        assert.equal(check("82").label, "Preview");
        const edited = check("17");
        assert.equal(edited.label, "Preview");
        assert.match(edited.note, /previous preview is stale/u);
        assert.doesNotMatch(edited.note, /\/input\/photo\.png/u);
        assert.match(check("999").note, /JPEG quality.*100/u);
        assert.equal(onEdit(defaultAnswers(), true).label, "Preview");
    };
    const { port } = form({ actions: [{ ...step("submit"), observe: first }, { ...step("submit", { quality: "17" }), observe }] });
    port.present({}, {});
    assert.equal(port.preview(makePlan(automatic), []), false);
    assert.equal(port.present({}, {}).settings.quality, 17);
});

test("an occupied automatic name appears alongside a nonblocking Finder preview", () => {
    const { port, displays } = form({ actions: [step("submit"), step("submit")] });
    port.present({}, {});
    const path = "/case/Café\n.pdf";
    const plan = makePlan(automatic);
    Object.assign(plan.documents[0].target, { path, occupancy: "occupied" });
    assert.equal(port.preview(plan, []), true);
    assert.equal(displays.at(-1).label, "Create");
    assert.match(displays.at(-1).note, /Café\\u\{a\}\.pdf\nThis path is currently occupied/u);
});

test("the detected mode can invalidate approval even when the native change notice is absent", () => {
    const { port, displays } = form({
        actions: [step("choose"), step("submit", { mode: "separate" })], choices: [exact]
    });
    port.present({}, {});
    assert.equal(displays[0].note, "Destination: Beside Sources");
    assert.equal(port.preview(makePlan(exact), []), false);
    assert.equal(displays[1].note, "Destination: /case/annex.pdf\n\nImage metadata will be stripped.\n\nMinimum margin: 0% (None).\n\nExact PDF destination: /case/annex.pdf\n/input/photo.png");
    assert.deepEqual(port.present({}, {}).destination, separateAutomatic);
});

test("a native mode change clears an exact draft even if the user switches back before accepting", () => {
    const { port } = form({ actions: [step("choose"), step("submit", {}, true)], choices: [exact] });
    port.present({}, {});
    assert.equal(port.preview(makePlan(exact), []), false);
    assert.deepEqual(port.present({}, {}).destination, automatic);
});

test("typing an invalid value on an approved preview immediately removes Create", () => {
    const invalid = { ...step("submit"), observe(feedback) {
        const response = feedback({ ...defaultAnswers(), quality: "bad" }, false, false);
        assert.equal(response.label, "Preview");
        assert.equal(response.problems[0].field, "quality");
    } };
    const { port } = form({ actions: [step("submit"), invalid] });
    port.present({}, {});
    assert.equal(port.preview(makePlan(automatic), []), true);
});

test("the inline filename changes exact intent and does not become a page setting", () => {
    const chooser = { kind: "file", folder: "/case" };
    const plan = makePlan({ kind: "file", path: "/case/Exact.PDF" });
    const { mode, ...settings } = plan.settings;
    plan.settings = { ...settings, mode };
    const { port } = form({ actions: [
        step("choose", { filename: "Exact.PDF" }),
        step("submit", { filename: "Other.pdf" }),
        step("submit", { filename: "Other.pdf" })
    ], choices: [chooser] });
    const first = port.present({}, {});
    assert.deepEqual(first.destination, { ...chooser, filename: "Exact.PDF" });
    assert.equal(Object.hasOwn(first.answers, "filename"), false);
    assert.equal(port.preview(plan, []), false);
    const revised = port.present({}, {});
    assert.deepEqual(revised.destination, { ...chooser, filename: "Other.pdf" });
    assert.equal(Object.hasOwn(revised.settings, "filename"), false);
    assert.equal(port.preview(makePlan({ kind: "file", path: "/case/Other.pdf" }, { ...settings, mode }), []), true);
});

test("editing only the margin after Preview requires new consent and keeps the exact destination", () => {
    const margin = step("submit", { marginPercent: "5" });
    const { port } = form({ actions: [step("choose"), margin, margin], choices: [exact] });
    port.present({}, {});
    assert.equal(port.preview(makePlan(exact), []), false);
    assert.partialDeepStrictEqual(port.present({}, {}), { settings: { marginPercent: "5" }, destination: exact });
    assert.equal(port.preview(makePlan(exact, { ...DEFAULT_SETTINGS, marginPercent: "5" }), []), true);
});
test("changing mode while choosing then canceling clears the previous path and preview", () => {
    const { port, displays } = form({
        actions: [step("choose"), step("choose", { mode: "separate" }, true), step("submit", { mode: "separate" })],
        choices: [exact, null]
    });
    port.present({}, {});
    assert.equal(port.preview(makePlan(exact), []), false);
    assert.deepEqual(port.present({}, {}).destination, separateAutomatic);
    assert.equal(displays.at(-1).label, "Preview");
    assert.doesNotMatch(displays.at(-1).note, /annex\.pdf/u);
});

test("the stepwise fallback can confirm the engine preview when the form is unavailable", () => {
    const details = [];
    const port = conversionForm({ displayDialog(note) { details.push(note); return { buttonReturned: "Create" }; } }, () => ({ show: () => null }));
    assert.equal(port.present({}, {}), null);
    const selection = { skipped: [{ path: "/case/note.txt", code: "unsupported-format" }] };
    const plan = makePlan(automatic);
    plan.documents[0].target.occupancy = "unknown";
    assert.equal(port.preview(plan, [], selection), true);
    assert.match(details.join("\n"), /Occupancy could not be verified/u);
    assert.match(details.join("\n"), /Skipped \/case\/note\.txt/u);
});

for (const action of ["automatic", "choose"]) {
    test(`reselecting the same ${action} destination leaves consent with the Create button`, () => {
        const destination = action === "automatic" ? automatic : exact;
        const { port, displays } = form({
            actions: [step(action), ...(action === "automatic" ? [step("submit")] : []), step(action), step("submit")],
            choices: [exact, { ...exact }]
        });
        port.present({}, {});
        assert.equal(port.preview(makePlan(destination), []), true);
        assert.deepEqual(displays.slice(-2).map(({ label }) => label), ["Create", "Create"]);
    });
}

test("a primary click while the native control says Preview cannot create", () => {
    const { port } = form({ actions: [step("submit"), { ...step("submit"), primary: "Preview" }, step("submit")] });
    port.present({}, {});
    assert.equal(port.preview(makePlan(automatic), []), false);
    assert.deepEqual(port.present({}, {}).destination, automatic);
    assert.equal(port.preview(makePlan(automatic), []), true);
});

test("a different exact path replaces the draft and keeps the previous Create approval from carrying over", () => {
    const different = { kind: "file", path: "/case/new.pdf" };
    const { port, displays } = form({
        actions: [step("choose"), step("choose"), step("submit")], choices: [exact, different]
    });
    port.present({}, {});
    assert.equal(port.preview(makePlan(exact), []), false);
    assert.deepEqual(port.present({}, {}).destination, different);
    assert.equal(port.preview(makePlan(different), []), true);
    assert.match(displays.at(-1).note, /Destination: \/case\/new\.pdf/u);
});

test("Preview text and issues disappear when validation invalidates the displayed draft", () => {
    const { port, displays } = form({ actions: [step("submit"), step("submit", { quality: "999" }), step("submit")] });
    port.present({}, {});
    assert.equal(port.preview(makePlan(automatic), []), false);
    assert.equal(displays.at(-1).label, "Preview");
    assert.equal(displays.at(-1).note, "Destination: Beside Sources\n\nJPEG quality must be a whole number from 1 to 100.");
});

test("initial request issues are visible and approval is absent until a preview arrives", () => {
    const { port, displays } = form({ actions: [step("submit")] });
    const result = port.present({}, {}, [{ message: "Choose an unoccupied target." }]);
    assert.equal(result.create, false);
    assert.deepEqual(displays, [{ note: "Destination: Beside Sources\n\nChoose an unoccupied target.", label: "Preview" }]);
});

test("a missing issue list does not make a preview ready to create", () => {
    const { port, displays } = form({ actions: [step("submit"), step("submit")] });
    port.present({}, {});
    assert.equal(port.preview(makePlan(automatic)), false);
    assert.equal(displays.at(-1).label, "Preview");
});
