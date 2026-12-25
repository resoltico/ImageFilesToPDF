/*
 * Mutation testing of the unit scope (tools/pure-modules.mjs), run
 * by tools/unit-gate.mjs, which passes the modules to mutate.
 */
import { unitTestFiles } from "./tools/pure-modules.mjs";

export default {
    packageManager: "npm",
    /*
     * The tap runner executes each test file directly (node <file>), which keeps
     * it in the same process as Stryker's coverage hook. Running them through
     * `node --test` forks a child per file, the hook records nothing, and every
     * mutant reports NoCoverage.
     */
    testRunner: "tap",
    coverageAnalysis: "perTest",
    reporters: ["html", "json", "clear-text", "progress"],
    htmlReporter: { fileName: "reports/mutation/index.html" },
    jsonReporter: { fileName: "reports/mutation/report.json" },
    clearTextReporter: { maxTestsToLog: 0 },
    /*
     * Full runs take tens of minutes, depending on runner capacity. Incremental
     * runs reuse results for tests and mutants they judge unchanged, and a stale
     * result could let a survivor pass unseen.
     */
    incremental: false,
    // Every mutant must be killed. An equivalent mutant is removed by simplifying
    // the code that admits it, not tolerated by a threshold.
    thresholds: { high: 100, low: 100, break: 100 },
    // Stryker walks the filesystem, independent of .gitignore. Replaying a
    // report or copying an abandoned sandbox is never part of a new campaign.
    ignorePatterns: [".stryker-tmp", "reports", ".DS_Store", "*.log"],
    inPlace: false,
    // Both runner modes stage under the checkout and resolve its pinned
    // dependency tree normally instead of discovering and linking other trees.
    symlinkNodeModules: false,
    tempDirName: ".stryker-tmp",
    cleanTempDir: "always",
    timeoutMS: 20000,
    tap: {
        /*
         * The fast-check settings file pins the seed and the case count for a
         * campaign only, so every mutant meets the same inputs. See
         * tests/unit/fast-check-mutation.cjs.
         */
        nodeArgs: ["-r", "./tests/unit/fast-check-mutation.cjs", "--test-reporter=./tools/mutation-test-reporter.mjs"],
        testFiles: unitTestFiles
    }
};
