"use strict";
const { previewContext } = require("../ports/preview-context.cjs");

/*
 * Which runs remember, and which must not.
 *
 * A configuration file is the whole of what a headless run is told, and it
 * has to mean the same thing every time it is used -- so that branch neither
 * reads what the last run left nor writes anything for the next. An
 * interactive run does both, and saves only what it has validated.
 */

const assert = require("node:assert/strict");
const test = require("node:test");
const { chooseSettings } = require("../../../src/finder/quick-action/settings-form.js");
const { encode } = require("../../../src/finder/quick-action/preferences.js");
const { normalizeSettings } = require("../../../src/core/settings.js");
const { defaultAnswers, answersFromSettings } = require("../../../src/finder/quick-action/settings-model.js");
const { readAnswers } = require("../../../src/finder/quick-action/settings-model.js");
const { boundedDialog } = require("../ports/fake-dialogs.cjs");
const { createFakeApp } = require("../ports/fake-app.cjs");

const LAST_RUN = normalizeSettings({
    paperSize: "Letter",
    orientation: "Landscape", marginPercent: "0",
    mode: "separate", imageMetadata: "preserve",
    background: "#C7DAE8",
    resolutionLimit: 600,
    quality: 80
});

function memoryHolding(text) {
    const state = { wrote: [], reads: 0, opened: 0 };
    const memory = {
        recall() {
            state.reads += 1;

            return text;
        },
        remember(written) {
            state.wrote.push(written);
        }
    };

    return {
        state,
        open: () => {
            state.opened += 1;

            return memory;
        }
    };
}

// A host whose dialogs answer with whatever they are offered first, so what a
// run opens on is what it ends up with.
function acceptingHost() {
    const host = createFakeApp();

    host.chooseFromList = (choices, options) => options.defaultItems;
    host.displayDialog = boundedDialog((message, options) => ({
        textReturned: options.defaultAnswer,
        buttonReturned: options.defaultButton
    }));

    return host;
}

function chooseAndAccept(app, context, options) {
    let remember = null;
    const settings = chooseSettings(app, context, { ...options, onAccept: (save) => { remember = save; } });
    remember(settings);
    return settings;
}

test("an interactive run opens on the last one and remembers this one", () => {
    const memory = memoryHolding(encode(LAST_RUN));
    const settings = chooseAndAccept(acceptingHost(), previewContext(1), { openMemory: memory.open });

    assert.deepEqual(settings, LAST_RUN, "the last run's answers were offered back");
    assert.deepEqual(
        memory.state.wrote,
        [encode(LAST_RUN)],
        "and this run's were written once"
    );
});

test("a run with nothing to remember opens on the compiled defaults", () => {
    const memory = memoryHolding(undefined);
    const settings = chooseAndAccept(acceptingHost(), previewContext(1), { openMemory: memory.open });

    assert.deepEqual(
        settings,
        normalizeSettings(readAnswers(defaultAnswers()).settings)
    );
    assert.equal(memory.state.wrote.length, 1);
});

test("a run with nowhere to remember still gets the form", () => {
    // This is the shape the bug took: nothing to remember became a null where
    // a set of answers belonged, the form could not read it, and a machine
    // that merely could not save its settings was quietly dropped into six
    // sequential dialogs instead. The host below has a working form, so if it
    // is not used the answers never reached it.
    const forgetful = { recall: () => undefined, remember: () => undefined };
    const host = acceptingHost();
    const bridge = { objc: { import: () => true, unwrap: (value) => value }, ns: {} };
    const shown = [];
    const present = (unused, spec) => {
        shown.push(spec);

        return { answers: answersFromSettings(LAST_RUN) };
    };

    const settings = chooseSettings(host, previewContext(1), {
        openMemory: () => forgetful,
        bridge,
        present
    });

    assert.equal(shown.length, 1, "the form was presented");
    assert.deepEqual(settings, LAST_RUN);
    assert.deepEqual(host.listPrompts, [], "and nobody was asked six questions");
});

test("a canceled run leaves the last run's settings alone", () => {
    // Nothing was confirmed, so there is nothing to remember -- and what is
    // already there belongs to the last run that did confirm.
    const memory = memoryHolding(encode(LAST_RUN));
    const host = acceptingHost();

    host.chooseFromList = () => false;

    assert.throws(() => chooseSettings(host, previewContext(1), { openMemory: memory.open }), /Stopped\./u);
    assert.deepEqual(memory.state.wrote, []);
});

test("a remembered color that is no preset is offered back as a color", () => {
    // The stepwise path has a list and a prompt rather than one control, so a
    // custom color has to survive the trip through both of them.
    const memory = memoryHolding(encode(LAST_RUN));
    const host = acceptingHost();
    const asked = [];

    host.chooseFromList = (choices, options) => {
        asked.push(options.defaultItems[0]);

        return options.defaultItems;
    };

    chooseSettings(host, previewContext(1), { openMemory: memory.open });
    assert.ok(
        asked.includes("Custom color..."),
        `the color list opened on ${JSON.stringify(asked)}`
    );
});

test("a refused record offers defaults and Cancel retains its bytes", () => {
    for (const refusal of ["{malformed", '{"version":2}', ""]) {
        const memory = memoryHolding(refusal);
        const host = acceptingHost();
        host.displayDialog = (text) => {
            assert.match(text, /saved PDF settings could not be used/u);
            return { buttonReturned: "Cancel" };
        };
        assert.throws(() => chooseSettings(host, previewContext(1), { bridge: null, openMemory: memory.open }), /Stopped\./u);
        assert.deepEqual(memory.state.wrote, []);
        const confirmed = acceptingHost();
        const prompts = [];
        const { displayDialog } = confirmed;
        confirmed.displayDialog = (text, options) => { prompts.push(text); return displayDialog(text, options); };
        const settings = chooseAndAccept(confirmed, previewContext(1), { bridge: null, openMemory: memory.open });
        assert.match(prompts[0], /current defaults/u);
        assert.deepEqual(memory.state.wrote, [encode(settings)]);
    }
});

test("an unreadable preference offers defaults while retaining its read diagnostic", () => {
    const host = acceptingHost();
    const diagnostics = [{ code: "preferences-read", message: "Fixture read denied." }];
    const context = previewContext(1, [], { diagnostics: [] });
    const read = memoryHolding(undefined);
    const seen = [];
    const { displayDialog } = host;
    host.displayDialog = (text, options) => { seen.push(text); return displayDialog(text, options); };
    chooseAndAccept(host, context, { bridge: null, openMemory: () => ({ ...read.open(), diagnostics }) });
    assert.match(seen[0], /saved PDF settings could not be read/u);
    assert.deepEqual(context.diagnostics, diagnostics);
    assert.equal(read.state.wrote.length, 1);
});

test("an engine refusal highlights the field and opens the attempted settings before accepting new preferences", () => {
    const memory = memoryHolding(encode(LAST_RUN));
    const context = previewContext(1, [], { diagnostics: [] });
    const bridge = { objc: {}, ns: {} };
    const host = acceptingHost();
    let remember = null;
    const attempted = { ...LAST_RUN, quality: 71 };
    const selected = chooseSettings(host, context, { bridge, openMemory: memory.open,
        onAccept: (save) => { remember = save; }, present: () => ({ answers: answersFromSettings(attempted) }) });
    assert.deepEqual(selected, attempted);
    assert.deepEqual(memory.state.wrote, []);

    const problems = [{ field: "quality", message: "The engine refused this quality." }];
    assert.throws(() => chooseSettings(host, context, { bridge, previous: selected, problems,
        openMemory: () => assert.fail("A retry must reuse the in-session draft."),
        present(unused, spec) {
            assert.deepEqual(spec.rows.filter(({ invalid }) => invalid).map(({ key, value }) => [key, value]), [["quality", "71"]]);
            assert.match(spec.fullDetail, /engine refused this quality/u);
            return { canceled: true };
        } }), /Stopped\./u);
    assert.deepEqual(memory.state.wrote, []);

    const accepted = { ...selected, quality: 72 };
    remember(accepted);
    assert.deepEqual(memory.state.wrote, [encode(accepted)]);
    assert.deepEqual(context.diagnostics, []);
});

test("the stepwise retry shows the refusal and retains the draft", () => {
    for (const buttonReturned of ["Correct Settings", "Cancel"]) {
        const host = acceptingHost();
        const { displayDialog } = host;
        const attempted = { ...LAST_RUN, quality: 71 };
        const dialogs = [];
        host.displayDialog = (text, options) => {
            dialogs.push([text, options]);
            return options.buttons.includes("Correct Settings") ? { buttonReturned } : displayDialog(text, options);
        };
        const retry = () => chooseSettings(host, previewContext(1), { bridge: null, previous: attempted,
            problems: [{ field: "quality", message: "Engine quality refusal." }] });
        if (buttonReturned === "Cancel") { assert.throws(retry, /Stopped\./u); }
        else {
            assert.deepEqual(retry(), attempted);
            assert.equal(dialogs.find(([text]) => text.startsWith("JPEG quality"))[1].defaultAnswer, "71");
        }
        assert.equal(dialogs[0][0], "Engine quality refusal.");
        assert.deepEqual(dialogs[0][1].buttons, ["Cancel", "Correct Settings"]);
    }
});

test("the preference refusal alert names the app and never writes when canceled", () => {
    const { createFakeObjC } = require("../ports/fake-objc.cjs");
    const { objc, ns, state } = createFakeObjC({ responses: [1001] });
    const stored = memoryHolding("{corrupt");
    assert.throws(() => chooseSettings(acceptingHost(), previewContext(1), {
        bridge: { objc, ns }, openMemory: stored.open, present: () => assert.fail("The preference notice was canceled.")
    }), /Stopped\./u);
    const [alert] = state.alerts;
    assert.equal(alert.messageText, "Image Files to PDF");
    assert.equal(alert.informativeText, "The saved PDF settings could not be used. Use the current defaults?");
    assert.equal(alert.accessoryView, null);
    assert.deepEqual(alert.buttons, ["Use Defaults", "Cancel"]);
    assert.deepEqual(stored.state.wrote, []);
});

test("acceptance appends new preference diagnostics once", () => {
    const old = { code: "preferences-read", message: "Read failed." };
    const late = { code: "preferences-write", message: "Write failed." };
    const context = previewContext(1, [], { diagnostics: [] });
    const host = acceptingHost();
    let remember = null;
    const values = chooseSettings(host, context, { bridge: null,
        onAccept: (callback) => { remember = callback; },
        openMemory: () => {
            const diagnostics = [old];
            return { recall: () => undefined, diagnostics, remember: () => diagnostics.push(late) };
        }
    });
    assert.deepEqual(context.diagnostics, [old]);
    remember(values);
    assert.deepEqual(context.diagnostics, [old, late]);
});

test("the v3 key offers Cancel or Use Defaults and saves only fresh settings", () => {
    const { marginPercent, ...previous } = LAST_RUN;
    assert.equal(marginPercent, "0");
    const old = encode(previous);
    const records = new Map([["lastSettings.v3", old]]);
    const memory = {
        recall: (key = "lastSettings.v4") => records.get(key),
        remember: (text) => records.set("lastSettings.v4", text)
    };
    const options = { bridge: null, openMemory: () => memory };
    const cancelled = acceptingHost();
    cancelled.displayDialog = (text) => {
        assert.match(text, /Settings saved by an earlier version can't be used/u);
        return { buttonReturned: "Cancel" };
    };
    assert.throws(() => chooseSettings(cancelled, previewContext(1), options), /Stopped\./u);
    assert.deepEqual([...records], [["lastSettings.v3", old]]);
    const accepted = chooseAndAccept(acceptingHost(), previewContext(1), options);
    assert.equal(accepted.marginPercent, "0");
    assert.equal(JSON.parse(records.get("lastSettings.v4")).settings.marginPercent, "0");
    assert.equal(records.get("lastSettings.v3"), old);
});
