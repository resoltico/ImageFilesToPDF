import { registerHooks } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { instrumentNative } from "./native-instrumentation.mjs";
import { nativeScope, nativeExcluded } from "./pure-modules.mjs";
import { keepCompiledProof } from "./native-compiled-proof.mjs";
import { root as checkout } from "./repository.mjs";

const root = fs.realpathSync(process.env.IFTP_COVERAGE_ROOT ?? checkout);
const scope = process.env.IFTP_COVERAGE_FILES ? JSON.parse(process.env.IFTP_COVERAGE_FILES) :
    fs.globSync(nativeScope, { cwd: root }).map((file) => file.split(path.sep).join("/")).filter((file) => !nativeExcluded.includes(file));
const instrumented = new Set(scope.map((file) => path.join(root, file)));
const run = process.env.IFTP_COVERAGE_RUN ? JSON.parse(process.env.IFTP_COVERAGE_RUN) : undefined;
// V8 selects its directory at startup. A test may later change what children inherit.
const coverageDirectory = process.env.NODE_V8_COVERAGE;

let observing = false;

registerHooks({
    load(url, context, nextLoad) {
        const loaded = nextLoad(url, context);
        if (!url.startsWith("file:")) { return loaded; }
        const file = fileURLToPath(url);
        if (!instrumented.has(file)) { return loaded; }
        if (!observing) {
            observing = true;
            keepCompiledProof(instrumented, coverageDirectory, run);
        }
        if (process.env.IFTP_COVERAGE_INSTRUMENT === "0") { return loaded; }
        const source = loaded.source === undefined || loaded.source === null ? fs.readFileSync(file, "utf8") : String(loaded.source);
        return { ...loaded, format: "commonjs", source: instrumentNative(source).text };
    }
});
