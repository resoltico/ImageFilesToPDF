/* Qualify the independent pdfcpu validator before running native QA. */
import { execFileSync } from "node:child_process";
import { MAX_EMBEDDED_PIXELS } from "../src/core/limits.js";

const MINIMUM_PDFCPU_VERSION = "0.16.4";

function supportsVersion(output) {
    const match = /^version: v?(?<version>\d+\.\d+\.\d+)[ \t]*$/mu.exec(output);
    if (!match) { return false; }
    const actual = match.groups.version.split(".").map(Number);
    for (const [index, minimum] of MINIMUM_PDFCPU_VERSION.split(".").map(Number).entries()) {
        if (actual[index] !== minimum) { return actual[index] > minimum; }
    }
    return true;
}

const version = execFileSync("pdfcpu", ["version"], { encoding: "utf8" });
process.stdout.write(version);

if (!supportsVersion(version)) {
    throw new Error(`Version ${MINIMUM_PDFCPU_VERSION} or later is required for independent pdfcpu validation; use a stable release.`);
}

const configuration = JSON.parse(execFileSync("pdfcpu", [
    "--conf", "disable", "config", "inspect", "--json"
], { encoding: "utf8" }));

const maximum = configuration.limits?.maxImagePixels;
if (!Number.isSafeInteger(maximum) || maximum < MAX_EMBEDDED_PIXELS) {
    throw new Error(`The pdfcpu stateless image pixel limit must cover the ${MAX_EMBEDDED_PIXELS}-pixel page budget.`);
}

console.log(`Stateless image pixel limit: ${maximum}`);
