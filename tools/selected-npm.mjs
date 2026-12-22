import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const NPM_ENTRY = "node_modules/npm/bin/npm-cli.js";

function npmAtGlobalPrefix(directory) {
    // Node's bundled npm.cmd delegates to npm at the configured global prefix when present.
    const prefixScript = path.join(path.dirname(path.join(directory, NPM_ENTRY)), "npm-prefix.js");
    if (!existsSync(prefixScript)) { return null; }
    const prefix = execFileSync(process.execPath, [prefixScript], { encoding: "utf8" }).trim();
    return path.isAbsolute(prefix) ? path.join(prefix, NPM_ENTRY) : null;
}

function windowsNpmEntry(searchPath) {
    // The Node distribution and npm's local prefix use different shim layouts.
    const directories = searchPath.split(path.delimiter).map((entry) => entry.replace(/^"(?<directory>.*)"$/u, "$<directory>")).filter(Boolean);
    const directory = directories.find((entry) => existsSync(path.join(entry, "npm.cmd")));
    const bundled = directory && /\bnpm-prefix\.js\b/iu.test(readFileSync(path.join(directory, "npm.cmd"), "utf8"));
    const entry = directory && [bundled && npmAtGlobalPrefix(directory), path.resolve(directory, NPM_ENTRY),
        path.resolve(directory, "../npm/bin/npm-cli.js")].find((candidate) => candidate && existsSync(candidate));
    if (!entry) { throw new Error("Could not locate npm-cli.js for npm.cmd. Put the pinned npm shim on PATH or set npm_execpath to its npm-cli.js."); }
    return entry;
}

export function runSelectedNpm(args, cwd) {
    const entry = process.env.npm_execpath || (process.platform === "win32" ? windowsNpmEntry(process.env.PATH ?? "") : "");
    const options = { cwd, encoding: "utf8" };
    return entry ? execFileSync(process.execPath, [path.resolve(entry), ...args], options) : execFileSync("npm", args, options);
}
