"use strict";

/*
 * fast-check's settings while a mutation campaign runs, and only then.
 *
 * The ordinary unit and fuzz gates configure their own seed and case counts.
 *
 * A campaign is different. It runs the suite once per mutant, thousands of
 * times, and a mutant that one seed kills and another does not would make the
 * score a matter of luck. So under it the seed is fixed and the count is kept
 * small: the same inputs against every mutant, at a cost multiplied by all of
 * them. Stryker's tap runner loads this with `-r`; see stryker.config.mjs.
 */

const { strictEqual } = require("node:assert");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { after } = require("node:test");
const fc = require("fast-check");

strictEqual(process.versions.node, readFileSync(path.join(__dirname, "../../.node-version"), "utf8").trim(),
    "The mutation test worker Node version differs from the repository pin.");

fc.configureGlobal({ seed: 20260916, numRuns: 25 });

// Initialize Node's test harness even when a baseline file declares no tests.
if (process.env.STRYKER_DRY_RUN === "true") { after(() => undefined); }
