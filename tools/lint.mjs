/*
 * Source gate. Hosted qualification requires both external analyzers.
 *
 * Each family of checks lives in its own module under tools/lint/; this file
 * only sequences them.
 */
import { readFile } from "node:fs/promises";
import { sourceFiles } from "./release.mjs";
import { checkPureModules } from "./pure-modules.mjs";
import { lintableFiles } from "./lint/discovery.mjs";
import { checkSourceFile } from "./lint/source-rules.mjs";
import { checkShellScripts, hasShellcheck } from "./lint/shell-rules.mjs";
import { checkWorkflows, hasActionlint } from "./lint/workflow-rules.mjs";
import { checkCompositeActions } from "./lint/composite-actions.mjs";
import { checkLanguageTarget } from "./lint/language-target.mjs";
import { checkConsistency } from "./lint/consistency.mjs";
import { checkToolchain } from "./lint/toolchain.mjs";
import { checkIgnores } from "./lint/ignore-rules.mjs";
import { checkDocumentReferences } from "./lint/document-references.mjs";

import { checkSettingsDocs } from "./lint/settings-docs.mjs";
import { checkBoundaries } from "./lint/boundaries.mjs";

import { checkExportConsumers } from "./lint/production-exports.mjs";
import { checkTestImports } from "./lint/test-imports.mjs";
import { checkOverrides } from "./lint/overrides.mjs";
import { nativeMatrices } from "./native-matrix.mjs";

const shellcheck = hasShellcheck();
const actionlint = hasActionlint();
if (process.env.IFTP_REQUIRE_STATIC_TOOLS === "1" && (!shellcheck || !actionlint)) {
    const missing = [!shellcheck && "shellcheck", !actionlint && "actionlint"].filter(Boolean);
    throw new Error(`Required source analyzers unavailable: ${missing.join(", ")}`);
}

await checkBoundaries();
await checkTestImports();
const sources = await Promise.all((await sourceFiles()).map(async (file) => [file, await readFile(file, "utf8")]));
await checkExportConsumers(new Map(sources));
checkPureModules(new Map(sources));
await checkSettingsDocs();
const files = await lintableFiles();

await Promise.all(files.map((file) => checkSourceFile(file)));

const shellStatus = await checkShellScripts(shellcheck);
const workflowStatus = await checkWorkflows({ available: actionlint });
const compositeStatus = await checkCompositeActions({ available: actionlint });
nativeMatrices(false);
nativeMatrices(true);

const languageTarget = await checkLanguageTarget();
const consistency = await checkConsistency();
const formulae = await checkToolchain();
const ignored = await checkIgnores();
const documents = await checkDocumentReferences();
const overrides = await checkOverrides();

console.log(
    `syntax and static policy checks passed for ${files.length} files ` +
    `(shell: ${shellStatus}; ${workflowStatus}; ${compositeStatus}; language target: ${languageTarget}; ${consistency}, ${formulae} formulae, ${ignored} ignore rules, ${documents} documents, ${overrides} load-bearing overrides)`
);
