import { readFile } from "node:fs/promises";
import path from "node:path";
import { sourceFiles } from "../release.mjs";
import { moduleSpecifier, parseScript, syntaxNodes } from "../javascript.mjs";
import { root } from "../repository.mjs";
import { allowsHostGlobals } from "../dependency-rules.mjs";

const HOST_NAMES = new Set(["Application", "ObjC", "Ref", "Path", "Progress", "globalThis", "global",
    "process", "fetch", "setTimeout", "setInterval", "setImmediate", "$"]);
const JXA_NAMES = new Set(["Application", "ObjC", "Ref", "Path", "Progress", "$"]);
const MODULE_BINDINGS = new Set(["require", "module"]);

function explicitModuleBindings(nodes) {
    const allowed = new Set();
    for (const node of nodes) {
        if (node.type === "CallExpression" && !node.optional && node.callee.name === "require") { allowed.add(node.callee); }
        if (node.type === "MemberExpression") {
            const property = node.computed ? node.property.value : node.property.name;
            if (!node.computed) { allowed.add(node.property); }
            if (node.object.name === "module" && property === "exports") { allowed.add(node.object); }
        }
        if (node.type === "Property" && !node.computed && !node.shorthand) { allowed.add(node.key); }
    }
    return allowed;
}

function loadsAppKit(node) {
    return node.type === "CallExpression" && node.callee.type === "MemberExpression" &&
        [node.callee.property.name, node.callee.property.value].includes("import") &&
        node.arguments[0]?.value === "AppKit";
}

export function checkBoundary(file, source) {
    const finder = file.startsWith("src/finder/");
    const names = allowsHostGlobals(file) ? JXA_NAMES : HOST_NAMES;
    const nodes = [...syntaxNodes(parseScript(source, "latest"))];
    const explicit = explicitModuleBindings(nodes);
    for (const node of nodes) {
        if (!finder && (loadsAppKit(node) || (node.type === "Identifier" && names.has(node.name)))) {
            throw new Error(`${file}: host global outside its native adapter`);
        }
        if (node.type === "Identifier" && MODULE_BINDINGS.has(node.name) && !explicit.has(node)) {
            throw new Error(`${file}: indirect CommonJS loader hides a dependency from the build`);
        }
        const load = moduleSpecifier(node);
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
