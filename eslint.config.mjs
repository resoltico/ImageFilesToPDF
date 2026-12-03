/*
 * ESLint configuration — strictest mode.
 *
 * The base is `js.configs.all`, which enables every core ESLint rule rather
 * than the curated `recommended` subset. `all` is not version-stable: a new
 * rule in a later release turns on by itself. That is why eslint is pinned to
 * an exact version in package.json and moved deliberately through Dependabot.
 *
 * The globals and the rule adjustments live in tools/eslint/; this file only
 * assembles them per area of the tree.
 */
import js from "@eslint/js";
import {
    nodeGlobals,
    commonjsGlobals,
    jxaGlobals
} from "./tools/eslint/globals.mjs";
import { areaExceptions, deliberateExceptions, tunedRules } from "./tools/eslint/rules.mjs";

export default [
    {
        ignores: [
            "dist/**",
            "node_modules/**",
            // Stryker copies the tree into a sandbox to mutate it.
            ".stryker-tmp/**",
            "reports/**"
        ]
    },

    js.configs.all,

    {
        // A directive that suppresses nothing is a stale exception.
        linterOptions: { reportUnusedDisableDirectives: "error", reportUnusedInlineConfigs: "error" },
        rules: { ...deliberateExceptions, ...tunedRules }
    },

    {
        // Portable CommonJS. The compiled Finder graph supplies the JavaScriptCore scope.
        files: ["src/core/**/*.js", "src/application/**/*.js", "src/backend/**/*.js", "src/finder-wire/**/*.js", "src/entry.js"],
        languageOptions: {
            ecmaVersion: "latest",
            sourceType: "commonjs",
            globals: commonjsGlobals
        }
    },

    {
        // macOS host layer: the same, plus the JavaScriptCore globals.
        files: ["src/finder/**/*.js"],
        languageOptions: {
            ecmaVersion: "latest",
            sourceType: "commonjs",
            globals: { ...commonjsGlobals, ...jxaGlobals }
        }
    },

    {
        files: ["src/engine/**/*.js", "src/cli/**/*.js", "src/serve/**/*.js"],
        languageOptions: {
            ecmaVersion: "latest",
            sourceType: "commonjs",
            globals: commonjsGlobals
        }
    },
    {
        // Build and QA tooling: ESM on Node.
        files: ["tools/**/*.mjs", "eslint.config.mjs", "stryker.config.mjs"],
        languageOptions: {
            ecmaVersion: "latest",
            sourceType: "module",
            globals: nodeGlobals
        }
    },

    {
        files: ["tests/**/*.cjs", "tests/**/*.js", "tools/tests/**/*.cjs"],
        languageOptions: {
            ecmaVersion: "latest",
            sourceType: "commonjs",
            globals: { ...commonjsGlobals, ...jxaGlobals, globalThis: "writable" }
        }
    },

    ...areaExceptions
];
