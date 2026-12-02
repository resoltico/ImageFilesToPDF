"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { conversionForm } = require("../../../src/finder/quick-action/conversion-form.js");
const { defaultAnswers } = require("../../../src/finder/quick-action/settings-model.js");
const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");

const exact = { kind: "file", path: "/case/annex.pdf" };
const automatic = { kind: "beside-sources" };
const makePlan = (destination, settings = DEFAULT_SETTINGS) => ({
    destination, settings, provisionalNames: false,
    documents: [{ intended: destination.path ?? "/input/photo.pdf", sources: ["/input/photo.png"] }]
});
const step = (action, changes = {}, modeChanged = false) => ({ action, answers: { ...defaultAnswers(), ...changes }, modeChanged });

function form({ actions, choices = [] }) {
    const displays = [];
    const choosers = [];
    let opened = 0;
    const port = conversionForm({ displayDialog: () => ({ buttonReturned: "Beside Sources" }) }, () => {
        opened += 1;
        return {
            show(note, label, onEdit) {
                displays.push({ note, label });
                const next = actions.shift();
                next?.observe?.(onEdit);
                return next && { primary: label, ...next };
            },
            choose(settings, draft) { choosers.push({ mode: settings.mode, draft }); return choices.shift(); }
        };
    });
    return { port, displays, choosers, opened: () => opened };
}

test("the conversion form keeps the same controls through exact selection, chooser cancellation, preview and consent", () => {
    const { port, displays, choosers, opened } = form({
        actions: [step("choose"), step("choose"), step("submit")], choices: [exact, null]
    });
    const first = port.present({}, {});
    assert.deepEqual(first.destination, exact);
    assert.deepEqual(port.destination(first.settings), exact);
    assert.equal(port.preview(makePlan(exact), []), true);
    assert.equal(opened(), 1);
    assert.deepEqual(choosers, [{ mode: "combined", draft: automatic }, { mode: "combined", draft: exact }]);
    assert.deepEqual(displays.map(({ label }) => label), ["Preview", "Create", "Create"]);
    assert.ok(displays.slice(1).every(({ note }) => note.includes("/case/annex.pdf\n/input/photo.png")));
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
    assert.deepEqual(choosers[1], { mode: "separate", draft: automatic });
    assert.deepEqual(port.present({}, {}).destination, directory);
    assert.equal(port.preview(makePlan(directory, separate), []), true);
    assert.match(displays.at(-1).note, /Destination: \/elsewhere/u);
    assert.doesNotMatch(displays.at(-1).note, /annex\.pdf/u);
});

test("occupied preview stays on Preview and reports the active issue", () => {
    const { port, displays } = form({ actions: [step("choose"), step("automatic"), step("submit")], choices: [exact] });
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
    assert.throws(() => port.preview(makePlan(automatic), []), /User canceled/u);
    assert.equal(port.present({}, {}), null);
    assert.deepEqual(port.destination(DEFAULT_SETTINGS), automatic);
});

function nativeAdapter(responses) {
    const { inspectModule } = require("../ports/inspect-module.cjs");
    const { openDraft } = inspectModule(require.resolve("../../../src/finder/quick-action/conversion-form.js"), ["openDraft"]);
    const written = [];
    const property = (key) => {
        let current = "";
        return Object.defineProperty({}, key, { get: () => current, set: (value) => { current = value; written.push([key, value]); } });
    };
    const details = property("string");
    const primary = property("title");
    let shown = null;
    let unchangedEdit = false;
    const fakeModal = (unused, spec) => {
        shown = spec;
        return { built: { details: { documentView: details } },
            alert: { buttons: { objectAtIndex: (index) => { assert.equal(index, 0); return primary; } } },
            run(changed) {
                const response = responses.shift();
                if (unchangedEdit) { changed({ ...defaultAnswers(), quality: "082" }); }
                if (response === 1002) {
                    changed({ ...defaultAnswers(), mode: "separate" });
                    changed(defaultAnswers());
                }
                return response;
            },
            answers: defaultAnswers };
    };
    const ns = Object.assign((value) => value, {
        NSSavePanel: { savePanel: { runModal: 1, URL: { path: exact.path } } }, NSModalResponseOK: 1
    });
    const native = openDraft({ ns, objc: { unwrap: (value) => value } }, {}, fakeModal);
    return { native, shown, details, primary, written, enableUnchangedEdit() { unchangedEdit = true; } };
}

test("the native form adapter keeps footer actions, preview text and mode invalidation on one alert", () => {
    const { native, shown, details, primary } = nativeAdapter([1000, 1002, 1003, 1001, 2000, -1001]);
    assert.deepEqual(native.choose(DEFAULT_SETTINGS, automatic), exact);
    assert.deepEqual(shown.buttons, ["Preview", "Cancel", "Save to…", "Beside Sources"]);
    assert.equal(shown.detail, "Choose the settings and destination, then preview.");
    const unchanged = native.show("Engine checked the exact path", "Create");
    assert.equal(unchanged.action, "submit");
    assert.equal(unchanged.modeChanged, false);
    assert.equal(details.string, "Engine checked the exact path");
    assert.equal(primary.title, "Create");
    const observed = [];
    assert.deepEqual(native.show("Review", "Create", (answers, invalidated) => {
        observed.push([answers.mode, invalidated]);
        return { note: "The draft changed.", label: "Preview" };
    }), { action: "choose", primary: "Preview", answers: defaultAnswers(), modeChanged: true });
    assert.deepEqual(observed, [["separate", true], ["combined", true]]);
    assert.equal(details.string, "The draft changed.");
    assert.equal(native.show("", "Preview").action, "automatic");
    assert.throws(() => native.show("", "Preview"), /User canceled/u);
    assert.throws(() => native.show("", "Preview"), /User canceled/u);
    assert.equal(native.show("", "Preview"), null);
});

test("a same-mode edit that preserves preview text and action does not redraw the native details", () => {
    const { native, written, enableUnchangedEdit } = nativeAdapter([1000]);
    enableUnchangedEdit();
    const same = native.show("No change", "Create", (answers, invalidated) => {
        assert.equal(answers.quality, "082");
        assert.equal(invalidated, false);
        return { note: "No change", label: "Create" };
    });
    assert.equal(same.modeChanged, false);
    assert.deepEqual(written, [["string", "No change"], ["title", "Create"]]);
});

test("live canonical changes replace the accepted preview with feedback while a numeric non-change keeps it", () => {
    const first = (onEdit) => {
        assert.deepEqual(onEdit({ ...defaultAnswers(), quality: "17" }, false), { label: "Preview", note: "Destination: Beside Sources" });
    };
    const observe = (onEdit) => {
        const check = (quality) => onEdit({ ...defaultAnswers(), quality }, false);
        assert.equal(check("082").label, "Create");
        assert.match(check("082").note, /\/input\/photo\.png/u);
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

test("an occupied provisional name appears alongside a nonblocking Finder preview", () => {
    const { port, displays } = form({ actions: [step("submit"), step("submit")] });
    port.present({}, {});
    const path = "/case/Café\n.pdf";
    const plan = { ...makePlan(exact), provisionalNames: true };
    assert.equal(port.preview(plan, [], {}, [{ code: "provisional-output-occupied", params: { path } }]), true);
    assert.equal(displays.at(-1).label, "Create");
    assert.match(displays.at(-1).note, /currently occupied: \/case\/Café\\u\{a\}\.pdf\./u);
});

test("the detected mode can invalidate approval even when the native change notice is absent", () => {
    const { port, displays } = form({
        actions: [step("choose"), step("submit", { mode: "separate" })], choices: [exact]
    });
    port.present({}, {});
    assert.equal(displays[0].note, "Destination: Beside Sources");
    assert.equal(port.preview(makePlan(exact), []), false);
    assert.equal(displays[1].note, "Destination: /case/annex.pdf\n\nEligible JPEGs will keep their image metadata.\n\n/case/annex.pdf\n/input/photo.png");
    assert.deepEqual(port.present({}, {}).destination, automatic);
});

test("a native mode change clears an exact draft even if the user switches back before accepting", () => {
    const { port } = form({ actions: [step("choose"), step("submit", {}, true)], choices: [exact] });
    port.present({}, {});
    assert.equal(port.preview(makePlan(exact), []), false);
    assert.deepEqual(port.present({}, {}).destination, automatic);
});

test("editing another setting after preview requires a second, matching consent", () => {
    const { port } = form({ actions: [step("submit"), step("submit", { quality: "17" }), step("submit", { quality: "17" })] });
    port.present({}, {});
    assert.equal(port.preview(makePlan(automatic), []), false);
    assert.equal(port.present({}, {}).settings.quality, 17);
    assert.equal(port.preview(makePlan(automatic, { ...DEFAULT_SETTINGS, quality: 17 }), []), true);
});

test("changing mode while choosing then canceling clears the previous path and preview", () => {
    const { port, displays } = form({
        actions: [step("choose"), step("choose", { mode: "separate" }, true), step("submit", { mode: "separate" })],
        choices: [exact, null]
    });
    port.present({}, {});
    assert.equal(port.preview(makePlan(exact), []), false);
    assert.deepEqual(port.present({}, {}).destination, automatic);
    assert.equal(displays.at(-1).label, "Preview");
    assert.doesNotMatch(displays.at(-1).note, /annex\.pdf/u);
});

test("the stepwise fallback can confirm the engine preview when the form is unavailable", () => {
    const details = [];
    const port = conversionForm({ displayDialog(note) { details.push(note); return { buttonReturned: "Create" }; } }, () => ({ show: () => null }));
    assert.equal(port.present({}, {}), null);
    const selection = { skipped: [{ path: "/case/note.txt", code: "unsupported-format" }] };
    const diagnostics = [{ code: "provisional-output-occupied", params: { path: "/case/other.pdf" } }];
    assert.equal(port.preview(makePlan(automatic), [], selection, diagnostics), true);
    assert.match(details.join("\n"), /currently occupied: \/case\/other\.pdf/u);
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
