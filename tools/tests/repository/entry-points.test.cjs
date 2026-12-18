"use strict";

/*
 * The release workflow's publishing job installs nothing.
 *
 * It holds the write and signing permissions, so the less code that runs there
 * the better -- and all it needs is the release notes, which come out of
 * CHANGELOG.md. That property was written down and nothing checked it: a
 * refactor gave the builder a parser, the notes reached the builder through
 * four modules, and the release failed at its last step for a dependency none
 * of it uses.
 *
 * Asserted from the import graph rather than by running it, so the answer does
 * not depend on whether node_modules happens to be present.
 */

const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { tmpdir } = require("node:os");

const ROOT = path.resolve(__dirname, "../../..");

// Entry points the workflow runs before, or without, `npm ci`.
const DEPENDENCY_FREE = ["tools/release-notes.mjs", "tools/check-tag.mjs", "tools/release-candidate.mjs"];

function importsIn(relative) {
    const source = fs.readFileSync(path.join(ROOT, relative), "utf8");

    return [...source.matchAll(/^import[^;]*?from\s+"(?<from>[^"]+)";/gmu)]
        .map((match) => match.groups.from)
        .filter((specifier) => !specifier.startsWith("node:"));
}

function reach(relative, seen, bare) {
    if (seen.has(relative)) {
        return;
    }

    seen.add(relative);

    for (const specifier of importsIn(relative)) {
        if (specifier.startsWith(".")) {
            reach(path.join(path.dirname(relative), specifier), seen, bare);
        } else {
            bare.set(specifier, relative);
        }
    }
}

test("the publishing job's entry points reach no installed package", () => {
    for (const entry of DEPENDENCY_FREE) {
        const seen = new Set();
        const bare = new Map();

        reach(entry, seen, bare);

        assert.deepEqual(
            [...bare].map(([specifier, from]) => `${specifier} (from ${from})`),
            [],
            `${entry} must run without node_modules`
        );
        assert.ok(seen.size > 1, `${entry} imports something`);
    }
});

test("the graph walk sees a package when there is one", () => {
    // Otherwise the assertion above passes because nothing was looked at.
    const seen = new Set();
    const bare = new Map();

    reach("tools/build.mjs", seen, bare);

    assert.ok(
        [...bare.keys()].includes("esbuild"),
        `the builder does reach esbuild: ${[...bare.keys()]}`
    );
});

test("guarded QA and release commands execute through a checkout alias", () => {
    using workspace = fs.mkdtempDisposableSync(path.join(tmpdir(), "iftp-entry-alias-"));
    const alias = path.join(workspace.path, "checkout");
    fs.symlinkSync(ROOT, alias, "junction");

    // The test only checks the local provenance guard. It cannot reach gh.
    const env = { ...process.env };
    for (const key of ["GITHUB_REPOSITORY", "GITHUB_REF", "GITHUB_SHA", "GITHUB_RUN_ATTEMPT"]) {
        delete env[key];
    }
    const run = (file, args = [], options = []) =>
        spawnSync(process.execPath, [...options, path.join(alias, "tools", file), ...args],
            { env, encoding: "utf8", timeout: 30000 });
    const refusals = [
        ["attempt-artifacts.mjs", /Specify a qualification artifact group/u],
        ["quality-coverage-artifacts.mjs", /requires a GitHub run identity and destination/u],
        ["mutation-shards.mjs", /Usage: node tools\/mutation-shards\.mjs/u],
        ["native-matrix.mjs", /Specify coverage or artifact/u],
        ["npm-package.mjs", /Usage: node tools\/npm-package\.mjs/u],
        ["prepare-candidate.mjs", /Usage: node tools\/prepare-candidate\.mjs/u],
        ["release-provenance.mjs", /GitHub release source identity is required/u]
    ];
    for (const [file, refusal] of refusals) {
        const runResult = run(file);
        assert.equal(runResult.status, 1, file);
        assert.match(runResult.stderr, refusal);
    }

    const candidate = path.join(workspace.path, "release");
    const absent = run("release-candidate.mjs", ["verify", candidate, "0".repeat(64)], ["--preserve-symlinks-main"]);
    assert.equal(absent.status, 1);
    assert.match(absent.stderr, /ENOENT/u);
    const prepared = run("prepare-candidate.mjs", [candidate]);
    assert.equal(prepared.status, 0, prepared.stderr);
    assert.match(prepared.stdout.trim(), /^[\da-f]{64}$/u);
    const accepted = run("release-candidate.mjs", ["verify", candidate, prepared.stdout.trim()]);
    assert.equal(accepted.status, 0, accepted.stderr);
    const rejected = run("release-candidate.mjs", ["verify", candidate, "0".repeat(64)]);
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /do not match the prepared candidate/u);
});
