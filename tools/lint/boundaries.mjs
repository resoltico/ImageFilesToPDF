import { readFile } from "node:fs/promises";
import path from "node:path";
import { sourceFiles } from "../release.mjs";
import { parseScript } from "../javascript.mjs";
import { root } from "../repository.mjs";
import { allowsHostGlobals } from "../dependency-rules.mjs";

const HOST_NAMES = new Set(["Application", "ObjC", "Ref", "Path", "Progress", "globalThis", "$"]);
const JXA_NAMES = new Set(["Application", "ObjC", "Ref", "Path", "Progress", "$"]);

function* syntaxNodes(node) {
    if (!node || typeof node !== "object") { return; }
    if (typeof node.type === "string") { yield node; }
    for (const child of Object.values(node)) { yield* syntaxNodes(child); }
}

function loadSpecifier(node) {
    if (node.type === "ImportExpression") { return node.source; }
    if (node.type === "CallExpression" && node.callee.name === "require") { return node.arguments[0]; }
    return null;
}

function loadsAppKit(node) {
    return node.type === "CallExpression" && node.callee.type === "MemberExpression" &&
        [node.callee.property.name, node.callee.property.value].includes("import") &&
        node.arguments[0]?.value === "AppKit";
}

export function checkBoundary(file, source) {
    const finder = file.startsWith("src/finder/");
    const names = allowsHostGlobals(file) ? JXA_NAMES : HOST_NAMES;
    for (const node of syntaxNodes(parseScript(source, "latest"))) {
        if (!finder && (loadsAppKit(node) || (node.type === "Identifier" && names.has(node.name)))) {
            throw new Error(`${file}: host global outside its native adapter`);
        }
        const load = loadSpecifier(node);
        if (load && (load.type !== "Literal" || typeof load.value !== "string")) {
            throw new Error(`${file}: dynamic module specifier hides a dependency from the build`);
        }
    }
}

export async function checkBoundaries(find = sourceFiles, read = readFile) {
    for (const file of await find()) {
        checkBoundary(file, await read(path.join(root, file), "utf8"));
    }
}
