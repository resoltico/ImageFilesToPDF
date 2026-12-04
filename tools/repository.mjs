import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Resolve repository paths without importing build dependencies.

export const root = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    ".."
);

/** Node can retain an alias in argv while resolving the module to its real location. */
export function isEntryPoint(moduleUrl) {
    const [, entry] = process.argv;
    return Boolean(entry && existsSync(entry) && realpathSync(entry) === realpathSync(fileURLToPath(moduleUrl)));
}
