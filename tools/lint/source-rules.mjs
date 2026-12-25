import { readFile } from "node:fs/promises";
import path from "node:path";
import { root } from "../repository.mjs";
import { commentsIn, parseScript, syntaxNodes } from "../javascript.mjs";

// eslint-disable-next-line no-control-regex -- This rule exists to find literal control characters, so it must contain them.
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u;

const HEX_RADIX = 16;
const CODE_POINT_DIGITS = 4;

function checkControlCharacters(relativePath, content) {
    /*
     * The release is distributed by copy and paste into the Shortcuts editor,
     * so a literal control character would be invisible here and corrupting
     * there. They must be written as escapes.
     */
    const control = CONTROL_CHARACTERS.exec(content);

    if (!control) {
        return;
    }

    const line = content.slice(0, control.index).split("\n").length;
    const code = control[0].codePointAt(0).toString(HEX_RADIX).toUpperCase();

    throw new Error(
        `${relativePath}:${line}: literal control character ` +
        `U+${code.padStart(CODE_POINT_DIGITS, "0")}; write it as an escape instead`
    );
}

function checkWhitespace(relativePath, content) {
    if (!content.endsWith("\n")) {
        throw new Error(`${relativePath}: missing final newline`);
    }

    if (/[ \t]+$/mu.test(content)) {
        throw new Error(`${relativePath}: trailing whitespace`);
    }

    if (content.includes("\r")) {
        throw new Error(`${relativePath}: CR characters are forbidden`);
    }
}

/*
 * The textual rules, separated from the file I/O so they can be exercised
 * directly rather than only through a file on disk.
 */
/*
 * Fixed system executable paths belong in the shared executable registry.
 * Node and conversion tools are discovered at run time.
 *
 * A rule about where code lives, checked where the code is written. The
 * property it protects used to be approximated by grepping the built
 * artifact for path-shaped strings, which was checking a shadow: the artifact
 * is a byte-for-byte render of src/, so nothing can be true of one and not
 * the other.
 */
const EXECUTABLES_MODULE = "src/core/system-executables.js";

const ABSOLUTE_EXECUTABLE =
    /^\/(?:s?bin|usr\/s?bin|usr\/local\/bin|opt\/(?:homebrew|local)\/bin)\/[\w.-]+$/u;

function staticString(node) {
    if (node.type === "Literal" && typeof node.value === "string") { return node.value; }
    if (node.type === "TemplateLiteral" && node.expressions.length === 0) { return node.quasis[0].value.cooked; }
    return null;
}

export function executablePathsIn(content) {
    const found = new Set();
    for (const node of syntaxNodes(parseScript(content, "latest"))) {
        const value = staticString(node);
        if (value !== null && ABSOLUTE_EXECUTABLE.test(value)) { found.add(value); }
    }
    return [...found].sort();
}

function checkExecutables(relativePath, content) {
    // The rule is about what the shipped action runs. A test naming a path as
    // a fixture is asserting against it, not invoking it.
    if (!relativePath.startsWith("src/") || relativePath === EXECUTABLES_MODULE) {
        return;
    }

    const named = executablePathsIn(content);

    if (named.length > 0) {
        throw new Error(
            `${relativePath}: names ${named.join(", ")} directly; every ` +
            `executable belongs in ${EXECUTABLES_MODULE}, which is the one ` +
            "place the action's external surface is written down"
        );
    }
}

/*
 * An inline exception names its rules and gives a reason. Rule tuning may
 * change a named rule's options while keeping it an error. Scope declarations
 * belong in the configuration. ESLint reports unused directives as errors.
 */
const INLINE_CONFIG = /^(?<kind>eslint(?:-env)?|globals?|exported)(?:\s|$)/u;
const DISABLE = /^(?<kind>eslint-disable(?:-next-line|-line)?)(?:\s|$)/u;
const RULE_LIST = /^[a-z][\da-z-]*(?:\s*,\s*[a-z][\da-z-]*)*$/u;
const INLINE_TUNING = /^eslint\s+[a-z][\da-z-]*\s*:\s*(?<settings>\[[^]+\])$/u;
// ESLint recognizes the first whitespace-separated run of at least two hyphens.
const JUSTIFICATION = /\s-{2,}(?=\s|$)/u;

function isErrorTuning(directive, reason) {
    const settings = reason && INLINE_TUNING.exec(directive)?.groups.settings;
    if (!settings) { return false; }
    try {
        const [severity, ...options] = JSON.parse(settings);
        return severity === "error" && options.length > 0;
    } catch {
        return false;
    }
}

function directiveProblem({ text, block }) {
    const comment = text.trim();
    const separator = JUSTIFICATION.exec(comment);
    const directive = comment.slice(0, separator?.index).trimEnd();
    const reason = separator && comment.slice(separator.index + separator[0].length).trim();
    const inline = block && INLINE_CONFIG.exec(directive);
    if (inline) {
        if (inline.groups.kind !== "eslint") { return `${inline.groups.kind} must be declared in the ESLint configuration`; }
        return isErrorTuning(directive, reason) ? null : 'eslint must tune one named rule at error severity with a "-- reason"';
    }

    const disable = DISABLE.exec(directive);
    if (!disable) { return null; }
    const { kind } = disable.groups;
    const rules = directive.slice(kind.length).trim();
    if (!RULE_LIST.test(rules)) { return `${kind} must name specific rules`; }
    return reason ? null : `${comment} gives no "-- reason"`;
}

export function directiveProblems(comments) {
    return comments.map(directiveProblem).filter(Boolean);
}

function sourceComments(relativePath, content, sourceType) {
    try {
        return commentsIn(content, "latest", sourceType);
    } catch (error) {
        throw new Error(`${relativePath}: ${error.message}`, { cause: error });
    }
}

function checkDirectives(relativePath, content) {
    if (!/\.(?:js|mjs|cjs)$/u.test(relativePath)) { return; }
    const sourceType = relativePath.endsWith(".mjs") ? "module" : "script";
    const comments = sourceComments(relativePath, content, sourceType)
        .map(({ text, start }) => ({ text, block: content.startsWith("/*", start) }));
    const problems = directiveProblems(comments);
    if (problems.length > 0) {
        throw new Error(`${relativePath}: ${problems.join("; ")}`);
    }
}

export function checkContent(relativePath, content) {
    checkWhitespace(relativePath, content);
    checkControlCharacters(relativePath, content);
    checkDirectives(relativePath, content);
    checkExecutables(relativePath, content);
}

export async function checkSourceFile(relativePath, read = readFile) {
    const absolute = path.join(root, relativePath);
    checkContent(relativePath, await read(absolute, "utf8"));
}
