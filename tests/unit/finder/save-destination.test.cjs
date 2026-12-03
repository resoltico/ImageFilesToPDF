"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { chooseDestination, confirmPreview } = require("../../../src/finder/quick-action/save-destination.js");
const { createFakeObjC } = require("../ports/fake-objc.cjs");

function app(...actions) {
    const dialogs = [];
    return {
        dialogs,
        displayDialog(text, options) {
            assert.ok(actions.length, "an unexpected dialog would wait for another response");
            dialogs.push({ text, options });
            return { buttonReturned: actions.shift() };
        }
    };
}

function bridge({ savePanel, openPanel }) {
    return { objc: { unwrap: (value) => value }, ns: {
        NSSavePanel: { savePanel }, NSOpenPanel: { openPanel },
        NSURL: { fileURLWithPath: (value) => value }, NSModalResponseOK: 1
    } };
}

test("combined and separate send a native chosen path with the mode's destination kind", () => {
    const file = { runModal: 1, URL: { path: "/case/Exact File.pdf" } };
    const combined = app("Save to…");
    const result = chooseDestination(combined, { mode: "combined" }, { path: "/case/draft.pdf" }, bridge({ savePanel: file }));
    assert.deepEqual(result, { kind: "file", path: "/case/Exact File.pdf" });
    assert.equal(file.nameFieldStringValue, "draft.pdf");
    assert.equal(file.directoryURL, "/case/");
    assert.deepEqual(file.allowedFileTypes, ["pdf"]);
    assert.equal(file.allowsOtherFileTypes, false);
    assert.equal(file.canCreateDirectories, false);
    assert.equal(file.title, "Save to…");
    assert.equal(file.message, "Choose a new PDF filename. Existing entries are protected.");
    assert.deepEqual(combined.dialogs[0], {
        text: "Choose where to save the combined PDF.",
        options: { withTitle: "Image Files to PDF", buttons: ["Beside Sources", "Save to…", "Cancel"],
            defaultButton: "Save to…", cancelButton: "Cancel" }
    });
    const directory = { runModal: 1, URL: { path: "/case/converted" } };
    const separate = app("Save to…");
    const directoryResult = chooseDestination(separate, { mode: "separate" }, { path: "/case" }, bridge({ openPanel: directory }));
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
    assert.deepEqual(chooseDestination(scripted, { mode: "combined" }, null, bridge({ savePanel: panel })), { kind: "beside-sources" });
    assert.equal(panel.nameFieldStringValue, "Images.pdf");
    assert.equal(scripted.dialogs.length, 2);
    assert.equal(scripted.dialogs[0].options.defaultButton, "Beside Sources");
    assert.equal(panel.directoryURL, undefined);
    const fallback = app("Cancel");
    assert.throws(() => chooseDestination(fallback, { mode: "separate" }, { path: "/out" }, null), /User canceled/u);
    assert.deepEqual(fallback.dialogs[0].options, {
        withTitle: "Image Files to PDF", buttons: ["Beside Sources", "Cancel"], defaultButton: "Beside Sources", cancelButton: "Cancel"
    });
    assert.throws(() => chooseDestination(app("Cancel"), { mode: "combined" }, null, bridge({})), /User canceled/u);
    assert.throws(() => chooseDestination(app("Save to…"), { mode: "combined" }, null, null), /User canceled/u);
    for (const path of ["", 42]) {
        const openPanel = { runModal: 1, URL: { path } };
        assert.throws(() => chooseDestination(app("Save to…"), { mode: "separate" }, null, bridge({ openPanel })), /local path/u);
    }
});

test("Finder preview uses engine-provided intent and gates Create on issues", () => {
    const plan = { settings: { imageMetadata: "strip" },
        documents: [{ target: { kind: "exact-directory", path: "/out/Fresh.pdf", occupancy: "available" }, sources: ["/in/one.png", "/in/two.png"] }] };
    const consent = app("Create");
    assert.equal(confirmPreview(consent, plan, []), true);
    assert.equal(consent.dialogs[0].text.replace("check\ns", "checks"), "Image metadata will be stripped.\n\nPDF name estimated in the selected directory: /out/Fresh.pdf. Conversion checks filename equivalence.\n/in/one.png\n/in/two.png");
    const edit = app("Change Settings or Destination");
    assert.equal(confirmPreview(edit, { ...plan, settings: { imageMetadata: "preserve" } },
        [{ message: "That destination is occupied." }]), false);
    assert.deepEqual(edit.dialogs[0].options.buttons, ["Cancel", "Change Settings or Destination"]);
    assert.equal(edit.dialogs[0].text.replace("check\ns", "checks"), "Eligible JPEGs will keep their image metadata.\n\nPDF name estimated in the selected directory: /out/Fresh.pdf. Conversion checks filename equivalence.\n/in/one.png\n/in/two.png\n\nThat destination is occupied.");
    assert.throws(() => confirmPreview(app("Cancel"), plan, []), /User canceled/u);
});

test("the native confirmation reports the exact document count before offering Create", () => {
    const host = { ObjC: globalThis.ObjC, $: globalThis.$ };
    for (const count of [1, 2]) {
        const fixture = createFakeObjC({ responses: [1000] });
        Object.assign(globalThis, { ObjC: fixture.objc, $: fixture.ns });
        try {
            const documents = Array.from({ length: count }, (unused, index) => ({ target: { kind: "exact-file", path: `/out/${index}.pdf`, occupancy: "available" }, sources: [`/in/${index}.png`] }));
            assert.equal(confirmPreview({}, { documents, settings: { imageMetadata: "strip" } }, []), true);
            assert.equal(fixture.state.alerts[0].informativeText, count === 1 ? "Review 1 PDF before saving." : "Review 2 PDFs before saving.");
        } finally { Object.assign(globalThis, host); }
    }
});

test("preview renders engine diagnostic wording and still offers consent when it has no blocking issue", () => {
    const consent = app("Create");
    const plan = { settings: { imageMetadata: "strip" }, documents: [] };
    const diagnostics = [{ message: "Occupancy could not be verified." }, { message: "" }, { message: "Check the selected directory." }];
    assert.equal(confirmPreview(consent, plan, [], { diagnostics }), true);
    assert.equal(consent.dialogs[0].text, "Image metadata will be stripped.\n\nOccupancy could not be verified.\n\nCheck the selected directory.");
});
