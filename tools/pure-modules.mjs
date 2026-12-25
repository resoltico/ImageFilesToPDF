import path from "node:path";
import { moduleSpecifier, parseScript, syntaxNodes } from "./javascript.mjs";

const PURE_LAYERS = ["core", "application", "backend", "finder-wire"];
const PORT_LAYERS = new Set(["engine", "cli", "serve"]);
const DECLARED_FILES = [
    "src/finder/invocation-syntax.js",
    "src/cli/exit-code.js",
    "src/cli/grammar.js",
    "src/cli/paths.js",
    "src/cli/schemas.js",
    "src/engine/file-copy.js",
    "src/engine/file-handles.js",
    "src/engine/filesystem-failure.js",
    "src/engine/path-syntax.js",
    "src/engine/pdf-profile.js",
    "src/engine/platform/linux-paths.js",
    "src/engine/platform/helper-codec.js",
    "src/engine/platform/windows-helper-compiler.js",
    "src/engine/platform/windows-helper.js",
    "src/serve/dialogue.js",
    "src/serve/interactions.js"
];
const VALUE_MODULES = new Set(["node:buffer", "node:path", "node:zlib"]);
const HOST_GLOBALS = new Set(["process", "globalThis", "fetch", "setTimeout", "setInterval", "setImmediate", "Application", "ObjC", "$"]);

/*
 * The unit test set both gates measure with. Coverage and mutation must run the
 * same tests: code reached only by repository tests would count as covered in
 * one gate and as uncovered mutants in the other.
 */
export const unitTestFiles = ["tests/unit/**/*.test.cjs", "tools/tests/unit/**/*.test.cjs"];

// Property tests, which the fuzz gate runs with many more cases.
export const propertyTestFiles = ["tests/unit/**/*-properties.test.cjs"];

// Loaded into every unit test process: fast-check's seed and case count.
export const FAST_CHECK_SETTINGS = "./tests/unit/fast-check-seed.cjs";

export const purePatterns = [...PURE_LAYERS.map((layer) => `src/${layer}/**/*.js`), ...DECLARED_FILES];

/*
 * What the unit coverage and mutation gates measure: the pure modules, and the
 * Finder action with its Shortcuts entry point. The Finder code runs only inside
 * JavaScript for Automation, so unit tests are the one place it can be measured,
 * through the fakes in tests/unit/ports. The engine, the command line and serve
 * are exercised by the native suites instead.
 */
const FINDER_PATTERNS = ["src/finder/**/*.js", "src/entry.js"];
export const unitScope = [...purePatterns.filter((pattern) => !pattern.startsWith("src/finder/")), ...FINDER_PATTERNS];

/*
 * What the native coverage gate measures: the engine, command line and serve
 * modules that touch the operating system, recorded while the native suites
 * run on macOS, Linux and Windows. Their pure modules are in the unit scope.
 */
export const nativeScope = [...PORT_LAYERS].map((layer) => `src/${layer}/**/*.js`);
export const nativeExcluded = DECLARED_FILES;

function readsOnlyValues(file, sources, visiting = new Set()) {
    if (VALUE_MODULES.has(file) || PURE_LAYERS.includes(file.split("/")[1]) || visiting.has(file)) { return true; }
    const code = sources.get(file);
    if (!code) { return false; }
    const next = new Set([...visiting, file]);
    const syntax = [...syntaxNodes(parseScript(code, "latest", "module"))];
    if (syntax.some((node) => node.type === "Identifier" && HOST_GLOBALS.has(node.name))) { return false; }
    for (const specifier of syntax.map(moduleSpecifier).filter(Boolean)) {
        if (specifier.type !== "Literal" || typeof specifier.value !== "string") { return false; }
        const name = specifier.value;
        const target = name.startsWith(".") ? path.posix.normalize(path.posix.join(path.posix.dirname(file), name)) : name;
        const resolved = !sources.has(target) && sources.has(`${target}.js`) ? `${target}.js` : target;
        if (!readsOnlyValues(resolved, sources, next)) { return false; }
    }
    return true;
}

export function checkPureModules(sources, declared = DECLARED_FILES) {
    const unlisted = [...sources.keys()].filter((file) => PORT_LAYERS.has(file.split("/")[1]) && readsOnlyValues(file, sources) && !declared.includes(file));
    if (unlisted.length > 0) { throw new Error(`Unlisted pure modules: ${unlisted.join(", ")}`); }
    const invalid = declared.filter((file) => !sources.has(file) || !readsOnlyValues(file, sources));
    if (invalid.length > 0) { throw new Error(`Listed pure modules require native I/O or are missing: ${invalid.join(", ")}`); }
}
