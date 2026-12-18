import { lstat, readFile, realpath } from "node:fs/promises";
import { isBuiltin } from "node:module";
import path from "node:path";
import { parseScript, syntaxNodes } from "../javascript.mjs";
import { root } from "../repository.mjs";
import { walk } from "./discovery.mjs";

function importTarget(node) {
    if (["ImportExpression", "ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration"].includes(node.type)) {
        return node.source;
    }
    if (node.type !== "CallExpression") { return null; }
    const { callee } = node;
    if (callee.name === "require" || (callee.object?.name === "require" && callee.property?.name === "resolve")) {
        return node.arguments[0] ?? {};
    }
    return null;
}

// Native harnesses read and exercise the embedded UI and engine in the shipped artifact.
const NATIVE_BUILD_ENTRIES = new Set(["tools/embedded-engine.mjs"]);

const REPOSITORY_TEST_INPUTS = new Set([
    "package.json",
    "package-lock.json",
    "tools/banner.mjs",
    "tools/coverage.mjs",
    "tools/coverage-evidence.mjs",
    "tools/dependency-rules.mjs",
    "tools/embedded-engine.mjs",
    "tools/javascript.mjs",
    "tools/lint/boundaries.mjs",
    "tools/lint/composite-actions.mjs",
    "tools/lint/consistency.mjs",
    "tools/lint/discovery.mjs",
    "tools/lint/document-references.mjs",
    "tools/lint/document-rules.mjs",
    "tools/lint/ignore-rules.mjs",
    "tools/lint/language-target.mjs",
    "tools/lint/notes.mjs",
    "tools/lint/overrides.mjs",
    "tools/lint/production-exports.mjs",
    "tools/lint/settings-docs.mjs",
    "tools/lint/shell-rules.mjs",
    "tools/lint/source-rules.mjs",
    "tools/lint/test-imports.mjs",
    "tools/lint/toolchain.mjs",
    "tools/lint/workflow-rules.mjs",
    "tools/mutation-report.mjs",
    "tools/native-matrix.mjs",
    "tools/native-suites.mjs",
    "tools/node-boot.mjs",
    "tools/npm-package.mjs",
    "tools/pure-modules.mjs",
    "tools/quality-coverage-artifacts.mjs",
    "tools/release.mjs",
    "tools/release-candidate.mjs",
    "tools/prepare-candidate.mjs",
    "tools/publish-release.mjs",
    "tools/release-provenance.mjs",
    "tools/scoped-bundle.mjs",
    "tools/tests/unit/fake-repo.cjs"
]);

function permittedPath(test, file) {
    if (/^(?:src\/|tests\/unit\/(?:ports\/|(?:[^/]+\/)*fixture[^/]*$)|tests\/integration\/lib\/)/u.test(file)) { return true; }
    if (test.startsWith("tests/integration/")) { return NATIVE_BUILD_ENTRIES.has(file); }
    return test.startsWith("tools/tests/") && REPOSITORY_TEST_INPUTS.has(file);
}

async function checkModule(test, node, base, dependencies) {
    if (node.type !== "Literal" || typeof node.value !== "string") {
        throw new Error(`${test}: test module imports must use literal paths`);
    }
    const name = node.value;
    const [packageName] = /^(?:@[^/]+\/)?[^/]+/u.exec(name) ?? [];
    if (isBuiltin(name) || dependencies.has(packageName)) { return; }
    if (name.startsWith("./") || name.startsWith("../")) {
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(test), name));
        if (permittedPath(test, target)) {
            const resolved = path.relative(base, await realpath(path.join(base, target))).split(path.sep).join("/");
            if (permittedPath(test, resolved)) { return; }
        }
    }
    throw new Error(`${test}: forbidden test import ${name}`);
}

export async function checkTestImports(base = root) {
    const canonicalBase = await realpath(base);
    const support = await lstat(path.join(base, "tests/support")).catch((error) => {
        if (error.code === "ENOENT") { return undefined; }
        throw error;
    });
    if (support) { throw new Error("tests/support must be absent"); }
    const { devDependencies } = JSON.parse(await readFile(path.join(base, "package.json"), "utf8"));
    const packages = new Set(Object.keys(devDependencies));
    for (const test of [...await walk("tests", base), ...await walk("tools/tests", base)]) {
        const source = await readFile(path.join(base, test), "utf8");
        const syntax = parseScript(source, "latest", test.endsWith(".mjs") ? "module" : "script");
        for (const node of syntaxNodes(syntax)) {
            const target = importTarget(node);
            if (target) { await checkModule(test, target, canonicalBase, packages); }
        }
    }
}
