"use strict";
const { inspectModule } = require("../ports/inspect-module.cjs");

/*
 * What a run remembers of the last one.
 *
 * The record is settings, not answers, and what comes back out of it has been
 * on disk where anything could have edited it. So the whole of this file is
 * one question asked two ways: does a record made here come back as the same
 * settings, and does anything else come back as nothing at all.
 */

const assert = require("node:assert/strict");
const test = require("node:test");
const { encode } = require("../../../src/finder/quick-action/preferences.js");
const { DOMAIN, KEY, decodePreference } = inspectModule(require.resolve("../../../src/finder/quick-action/preferences.js"), ["DOMAIN", "KEY", "decodePreference"]);
const { answersFromSettings } = require("../../../src/finder/quick-action/settings-model.js");
const { normalizeSettings } = require("../../../src/core/settings.js");

const PAPERS = ["A4", "Letter"];
const ORIENTATIONS = ["Portrait", "Landscape"];
const MODES = ["combined", "separate"];
const COLORS = ["#FFFFFF", "#000000", "#8E79E0", "#204486", "#C7DAE8", "#7F7F7F"];
const NUMBERS = [[72, 1], [300, 92], [1017, 100], [600, 50]];

function combinations(choices) {
    return choices.reduce(
        (rows, values) => rows.flatMap(
            (row) => values.map((value) => [...row, value])
        ),
        [[]]
    );
}

function everySettings() {
    const rows = combinations([PAPERS, ORIENTATIONS, MODES, ["preserve", "strip"], COLORS, NUMBERS, ["0", "5"]]);

    return rows.map(([paperSize, orientation, mode, imageMetadata, background, numbers, marginPercent]) =>
        normalizeSettings({
            paperSize,
            orientation,
            marginPercent,
            mode,
            imageMetadata,
            background,
            resolutionLimit: numbers[0],
            quality: numbers[1]
        }));
}

test("a remembered run comes back as the settings it was", () => {
    // The one invariant worth stating: what is written, read back and
    // answered is what was written. Every combination, because the way this
    // breaks is one setting quietly failing to survive the round while the
    // other five prove nothing.
    const all = everySettings();

    assert.equal(all.length, 768, "every combination of these values, not one of them");

    for (const settings of all) {
        const decoded = decodePreference(encode(settings));

        assert.equal(decoded.state, "valid", `nothing came back for ${JSON.stringify(settings)}`);
        assert.deepEqual(
            decoded.settings,
            settings,
            `did not survive the round: ${JSON.stringify(settings)}`
        );
    }
});

test("what comes back is answers the form could have been given", () => {
    const settings = normalizeSettings({
        paperSize: "Letter",
        orientation: "Landscape", marginPercent: "5",
        mode: "separate", imageMetadata: "preserve",
        background: "#C7DAE8",
        resolutionLimit: 600,
        quality: 80
    });

    assert.deepEqual(answersFromSettings(decodePreference(encode(settings)).settings), {
        paperSize: "Letter",
        orientation: "Landscape", marginPercent: "5",
        mode: "separate", imageMetadata: "preserve",
        background: "#C7DAE8",
        resolutionLimit: "600",
        quality: "80"
    });
});

test("corrupt and incompatible settings are visibly distinguishable from absence", () => {
    // It has been on disk, where anything can edit it. A run opens on the
    // compiled defaults rather than on whatever was found there.
    const settings = normalizeSettings({
        paperSize: "A4",
        orientation: "Portrait", marginPercent: "0",
        mode: "combined", imageMetadata: "preserve",
        background: "#FFFFFF",
        resolutionLimit: 300,
        quality: 92
    });

    for (const refused of [
        "",
        "not json at all",
        "false",
        "0",
        "[]",
        "{}",
        JSON.stringify({ settings }),
        JSON.stringify({ resolutionLimit: 99999 }),
        JSON.stringify({ ...settings, background: "puce" }),
        JSON.stringify({ ...settings, paperSize: "Legal" })
    ]) {
        assert.deepEqual(decodePreference(refused), { state: "refused" }, refused);
    }
});

test("the version is in the name of the key, so an older run cannot reach it", () => {
    // A record this version cannot read is one it must not overwrite either,
    // and a number inside the record cannot stop that: by the time it is read
    // the run is already pointed at the key it is about to write. People keep
    // more than one copy of this action pasted about, at more than one
    // version, so this is the ordinary case rather than a remote one.
    assert.match(KEY, /\.v5$/u);
    assert.equal(DOMAIN, "com.resoltico.ImageFilesToPDF");
    assert.equal(KEY, "lastSettings.v5");
});

test("the stored preference rejects duplicate grouping fields and all per-run paths", () => {
    const { mode, ...settings } = require("../../../src/core/settings.js").DEFAULT_SETTINGS;
    const valid = { grouping: mode, settings };
    const { recallSettings } = require("../../../src/finder/quick-action/preferences.js");
    for (const rejected of [{ ...valid, path: "/out/result.pdf" }, { ...valid, settings: { ...settings, mode } }, { ...valid, grouping: undefined }]) {
        assert.deepEqual(recallSettings({ recall: () => JSON.stringify(rejected) }), { state: "refused" });
    }
    const before = { recall: (key) => key === "lastSettings.v3" ? JSON.stringify({ ...settings, mode }) : undefined };
    assert.deepEqual(recallSettings(before), { state: "older" });
});
