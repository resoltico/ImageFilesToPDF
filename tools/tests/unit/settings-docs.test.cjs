"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const table = ["| `imageMetadata` | Image metadata |", "| `paperSize` | Paper size |", "| `orientation` | Orientation |",
    "| `marginPercent` | Minimum margin |", "| `resolutionLimit` | Maximum resolution |", "| `quality` | JPEG quality |", "| `background` | Page background |",
    "| `fitMode` | Image placement |", "| `customWidthMicrometres` | Custom paper width |",
    "| `customHeightMicrometres` | Custom paper height |", "| `physicalPpi` | Actual size density |"];

test("settings documentation rejects missing and reordered rows", async () => {
    const { checkSettingsTable } = await import("../../../tools/lint/settings-docs.mjs");
    assert.doesNotThrow(() => checkSettingsTable("guide", table.join("\n")));
    assert.throws(() => checkSettingsTable("guide", table.slice(1).join("\n")), /must include/u);
    assert.throws(() => checkSettingsTable("guide", [table[1], table[0], ...table.slice(2)].join("\n")), /order must match/u);
});
