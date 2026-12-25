"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { chooseDestination, confirmPreview } = require("../../../src/finder/quick-action/save-destination.js");
const { conversionForm } = require("../../../src/finder/quick-action/conversion-form.js");
const { DEFAULT_SETTINGS } = require("../../../src/core/settings.js");
const { createFakeObjC } = require("../ports/fake-objc.cjs");

function app(...actions) {
    const dialogs = [];
    return {
        dialogs,
        displayDialog(text, options) {
            assert.ok(actions.length, "an unexpected dialog would wait for another response");
            dialogs.push({ text, options });
            const action = actions.shift();
            return typeof action === "string" ? { buttonReturned: action } : action;
        }
    };
}

function bridge({ openPanel }) {
    return { objc: { unwrap: (value) => value }, ns: {
        NSOpenPanel: { openPanel },
        NSURL: { fileURLWithPath: (value) => value }, NSModalResponseOK: 1
    } };
}

test("combined and separate send a native chosen path with the mode's destination kind", () => {
    const file = { runModal: 1, URL: { path: "/case" } };
    const combined = app("Save to…", { buttonReturned: "Continue", textReturned: "Exact File.PDF" });
    const result = chooseDestination(combined, { mode: "combined" }, { folder: "/case", filename: "draft.pdf" }, { bridge: bridge({ openPanel: file }) });
    assert.deepEqual(result, { kind: "file", folder: "/case", filename: "Exact File.PDF" });
    assert.equal(file.directoryURL, "/case");
    assert.equal(file.canCreateDirectories, false);
    assert.equal(file.title, "Save to…");
    assert.equal(file.message, "Choose an existing folder for the PDFs.");
    assert.deepEqual(combined.dialogs[1].options, {
        withTitle: "Image Files to PDF", defaultAnswer: "draft.pdf", buttons: ["Continue", "Cancel"],
        defaultButton: "Continue", cancelButton: "Cancel"
    });
    const first = app("Save to…", { buttonReturned: "Continue", textReturned: "First.pdf" });
    chooseDestination(first, { mode: "combined" }, null, { bridge: bridge({ openPanel: file }) });
    assert.equal(first.dialogs[1].options.defaultAnswer, "Images.pdf");
    assert.deepEqual(combined.dialogs[0], {
        text: "Choose where to save the combined PDF.",
        options: { withTitle: "Image Files to PDF", buttons: ["Beside Sources", "Save to…", "Cancel"],
            defaultButton: "Save to…", cancelButton: "Cancel" }
    });
    const directory = { runModal: 1, URL: { path: "/case/converted" } };
    const separate = app("Save to…");
    const directoryResult = chooseDestination(separate, { mode: "separate" }, { path: "/case" }, { bridge: bridge({ openPanel: directory }) });
    assert.deepEqual(directoryResult, { kind: "directory", path: "/case/converted" });
    assert.equal(directory.canChooseDirectories, true);
    assert.equal(directory.canChooseFiles, false);
    assert.equal(directory.allowsMultipleSelection, false);
    assert.equal(directory.canCreateDirectories, false);
    assert.equal(directory.directoryURL, "/case");
    assert.equal(directory.message, "Choose an existing folder for the PDFs.");
    assert.equal(separate.dialogs[0].text, "Choose where to save the separate PDFs.");
});

test("chooser cancellation returns to destination choices and Cancel ends the job", () => {
    const panel = { runModal: 0 };
    const scripted = app("Save to…", "Beside Sources");
    assert.deepEqual(chooseDestination(scripted, { mode: "combined" }, null, { bridge: bridge({ openPanel: panel }) }), { kind: "beside-sources", mode: "combined" });
    assert.equal(scripted.dialogs.length, 2);
    assert.equal(scripted.dialogs[0].options.defaultButton, "Beside Sources");
    assert.equal(panel.directoryURL, undefined);
    const fallback = app("Cancel");
    assert.throws(() => chooseDestination(fallback, { mode: "separate" }, { path: "/out" }, { bridge: null }), /Stopped\./u);
    assert.deepEqual(fallback.dialogs[0].options, {
        withTitle: "Image Files to PDF", buttons: ["Beside Sources", "Cancel"], defaultButton: "Beside Sources", cancelButton: "Cancel"
    });
    assert.throws(() => chooseDestination(app("Cancel"), { mode: "combined" }, null, { bridge: bridge({}) }), /Stopped\./u);
    assert.throws(() => chooseDestination(app("Save to…"), { mode: "combined" }, null, { bridge: null }), /Stopped\./u);
    for (const path of ["", 42]) {
        const openPanel = { runModal: 1, URL: { path } };
        assert.throws(() => chooseDestination(app("Save to…"), { mode: "separate" }, null, { bridge: bridge({ openPanel }) }), /local path/u);
    }
});

test("Finder preview uses engine-provided intent and gates Create on issues", () => {
    const plan = { settings: { imageMetadata: "strip", marginPercent: "0" },
        documents: [{ target: { kind: "exact-directory", path: "/out/Fresh.pdf", occupancy: "available" }, sources: ["/in/one.png", "/in/two.png"] }] };
    const consent = app("Create");
    assert.equal(confirmPreview(consent, plan, []), true);
    assert.equal(consent.dialogs[0].text.replace("check\ns", "checks").replace("Downlo\nads", "Downloads"),
        "Image metadata will be stripped.\n\nMinimum margin: 0% (None).\n\nEstimated PDF in the selected folder: /out/Fresh.pdf\n/in/one.png\n/in/two.png\n\nIn /out/, existing names get a number. If saving fails, the PDF goes to Downloads.");
    const edit = app("Change Settings or Destination");
    assert.equal(confirmPreview(edit, { ...plan, settings: { imageMetadata: "preserve", marginPercent: "5" } },
        [{ code: "output-exists", message: "That destination is occupied." }]), false);
    assert.deepEqual(edit.dialogs[0].options.buttons, ["Cancel", "Change Settings or Destination"]);
    assert.equal(edit.dialogs[0].text.replace("check\ns", "checks").replace("Downlo\nads", "Downloads"),
        "That destination is occupied.\nChoose a different PDF filename or folder.\n\nEligible JPEGs will keep their image metadata.\n\nMinimum margin: 5%.\n\nEstimated PDF in the selected folder: /out/Fresh.pdf\n/in/one.png\n/in/two.png\n\nIn /out/, existing names get a number. If saving fails, the PDF goes to Downloads.");
    assert.throws(() => confirmPreview(app("Cancel"), plan, []), /Stopped\./u);
});

test("a known exact collision appears once and names the next action", () => {
    const occupied = { kind: "exact-file", path: "/out/Busy.pdf", occupancy: "occupied" };
    const plan = { settings: { imageMetadata: "strip", marginPercent: "0" }, documents: [{ target: occupied, sources: ["/in/a.png"] }] };
    const edit = app("Change Settings or Destination");
    const refusal = { code: "output-exists", message: "The requested PDF destination is occupied: /out/Busy.pdf." };
    assert.equal(confirmPreview(edit, plan, [refusal]), false);
    assert.equal(edit.dialogs[0].text.split(occupied.path).length, 2);
    assert.match(edit.dialogs[0].text, /Choose a different PDF filename or folder/u);
    assert.ok(edit.dialogs[0].text.startsWith(refusal.message));
    assert.equal(edit.dialogs[0].text.trim().split("\n\n").at(-1), "/in/a.png");
    const review = app("Change Settings or Destination");
    assert.equal(confirmPreview(review, plan, [{ code: "invalid-destination", message: "Choose a local folder." }]), false);
    assert.match(review.dialogs[0].text, /^Choose a local folder\./u);
});

test("the native confirmation reports the exact document count before offering Create", () => {
    const host = { ObjC: globalThis.ObjC, $: globalThis.$ };
    for (const count of [1, 2]) {
        const fixture = createFakeObjC({ responses: [1000] });
        Object.assign(globalThis, { ObjC: fixture.objc, $: fixture.ns });
        try {
            const documents = Array.from({ length: count }, (unused, index) => ({ target: { kind: "exact-file", path: `/out/${index}.pdf`, occupancy: "available" }, sources: [`/in/${index}.png`] }));
            assert.equal(confirmPreview({}, { documents, settings: { imageMetadata: "strip", marginPercent: "0" } }, []), true);
            assert.equal(fixture.state.alerts[0].informativeText, count === 1 ? "Review 1 PDF before saving." : "Review 2 PDFs before saving.");
        } finally { Object.assign(globalThis, host); }
    }
});

test("preview renders engine diagnostic wording and still offers consent when it has no blocking issue", () => {
    const consent = app("Create");
    const plan = { settings: { imageMetadata: "strip", marginPercent: "0" }, documents: [] };
    const diagnostics = [{ message: "Occupancy could not be verified." }, { message: "" }, { message: "Check the selected directory." }];
    assert.equal(confirmPreview(consent, plan, [], { diagnostics }), true);
    assert.equal(consent.dialogs[0].text, "Image metadata will be stripped.\n\nMinimum margin: 0% (None).\n\nOccupancy could not be verified.\n\nCheck the selected directory.");
});

test("the stepwise destination draft survives revision in the same mode and clears on a mode change", () => {
    const host = createFakeObjC();
    host.ns.NSOpenPanel = { openPanel: { runModal: 1, URL: { path: "/case" } } };
    host.ns.NSModalResponseOK = 1;
    host.ns.NSURL = { fileURLWithPath: (path) => path };
    const prior = { ObjC: globalThis.ObjC, $: globalThis.$ };
    const defaults = [];
    const dialog = {
        displayDialog(_note, { defaultButton }) {
            if (defaultButton === "Continue") { return { textReturned: "annex.pdf" }; }
            defaults.push(defaultButton);
            return { buttonReturned: defaults.length <= 2 ? "Save to…" : "Beside Sources" };
        }
    };
    Object.assign(globalThis, { ObjC: host.objc, $: host.ns });
    const draft = { kind: "file", folder: "/case", filename: "annex.pdf" };
    try {
        const editor = conversionForm(dialog);
        assert.deepEqual(editor.destination(DEFAULT_SETTINGS), draft);
        assert.deepEqual(editor.destination(DEFAULT_SETTINGS), draft);
        assert.deepEqual(editor.destination({ ...DEFAULT_SETTINGS, mode: "separate" }), { kind: "beside-sources", mode: "separate" });
        assert.deepEqual(defaults, ["Beside Sources", "Save to…", "Beside Sources"]);
    } finally { Object.assign(globalThis, prior); }
});

test("a dismissed destination dialog stays in the form while faults propagate", () => {
    const { inspectModule } = require("../ports/inspect-module.cjs");
    const { chooseDraft } = inspectModule(require.resolve("../../../src/finder/quick-action/conversion-form.js"), ["chooseDraft"]);
    const dismiss = { displayDialog: () => ({ buttonReturned: "Cancel" }) };
    assert.equal(chooseDraft(dismiss, {}, DEFAULT_SETTINGS, { kind: "beside-sources", mode: "combined" }), null);
    const fault = new TypeError("Destination dialog failed.");
    const broken = { displayDialog() { throw fault; } };
    assert.throws(() => chooseDraft(broken, {}, DEFAULT_SETTINGS, { kind: "beside-sources", mode: "combined" }), (error) => error === fault);
});
