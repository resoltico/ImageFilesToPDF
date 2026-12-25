"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const parseArgs = (args) => require("../../../src/cli/grammar.js").parseArgs(args);

test("doctor grammar scopes capabilities and accepts only declared controls", () => {
    const command = parseArgs(["doctor", "--json", "--settings", "saved.json", "--destination", "folder", "--show-paths", "--cicp"]);
    assert.equal(command.kind, "doctor");
    assert.equal(command.machine, true);
    assert.deepEqual([...command.flags], [["--json", true], ["--settings", "saved.json"], ["--destination", "folder"],
        ["--show-paths", true], ["--cicp", true]]);
    assert.equal(parseArgs(["doctor", "--plan", "--cicp"]).problem, "cicp-requires-conversion");
    assert.equal(parseArgs(["doctor", "--plan", "--plan"]).problem, "duplicate-option");
    assert.equal(parseArgs(["doctor", "--plan"]).problem, undefined);
    for (const options of [["--settings"], ["--json", "--settings"], ["--destination", "--plan"], ["file"]]) {
        assert.equal(parseArgs(["doctor", ...options]).problem, "invalid-option");
    }
});

test("machine has the same standalone help aliases as the CLI", () => {
    for (const option of ["--help", "-h", "help"]) {
        assert.deepEqual(parseArgs(["machine", option]), { kind: "help" });
        assert.match(parseArgs(["machine", option, "extra"]).problem, /--request FILE\|-/u);
    }
});

test("human options can follow ordinary operands and double dash preserves literals", () => {
    const command = parseArgs(["plan", "wide shot.jpg", "--output", "annex.pdf", "--order", "given", "--", "--recursive"]);
    assert.equal(command.operation, "plan");
    assert.equal(command.destination, "--output");
    assert.equal(command.flags.get("--order"), "given");
    assert.deepEqual(command.inputItems, ["wide shot.jpg", "--recursive"]);
});

test("human CLI requires one destination and refuses invalid syntax", () => {
    for (const args of [[], ["--settings", "old.json", "a.jpg"], ["plan", "a.jpg"], ["convert", "--output", "--help"],
        ["convert", "--beside-sources", "--output", "a.pdf", "a.jpg"],
        ["convert", "--beside-sources", "--recursive", "--recursive", "a.jpg"],
        ["convert", "--beside-sources", "--unknown", "a.jpg"], ["convert", "--beside-sources"]]) {
        assert.equal(typeof parseArgs(args).problem, "string", args.join(" "));
    }
    for (const args of [["--help"], ["-h"], ["plan", "--help"]]) { assert.equal(parseArgs(args).kind, "help"); }
    assert.equal(parseArgs(["--version"]).kind, "version");
});

test("machine subcommands identify operations and schema discovery explicitly", () => {
    assert.deepEqual(parseArgs(["machine", "plan", "--request", "-"]), { kind: "run", operation: "plan", machine: true, file: "-" });
    for (const schema of ["request", "result", "settings", "doctor"]) {
        assert.deepEqual(parseArgs(["machine", "schema", schema]), { kind: "schema", machine: true, schema });
    }
    for (const args of [["plan"], ["convert", "--request", "x", "extra"], ["schema", "x"], ["schema", "result", "extra"]]) {
        const result = parseArgs(["machine", ...args]);
        assert.equal(result.machine, true);
        assert.match(result.problem, /--request FILE\|-/u);
    }
});

test("an unknown machine verb is refused even when the remaining arguments name a valid request", () => {
    const result = parseArgs(["machine", "delete", "--request", "valid.json"]);
    assert.equal(result.kind, undefined);
    assert.equal(result.operation, null);
    assert.equal(result.machine, true);
    assert.match(result.problem, /machine <convert\|plan> --request FILE\|-/u);
    assert.match(result.problem, /machine schema <request\|result\|settings\|doctor>/u);
});

test("human argument errors identify the offending option and how to fix it", () => {
    for (const [args, expected] of [
        [["convert", "--output", "--", "a.png"], /--output needs a value/u],
        [["convert", "--beside-sources", "--order", "natural", "--order", "given", "a.png"], /--order can only be used once/u],
        [["plan", "--beside-sources", "--invalid", "a.png"], /Unknown option --invalid.*\.\/-photo\.png/u],
        [["convert", "--output", "a.pdf", "--output-dir", "folder", "a.png"], /Choose one of --output, --output-dir or --beside-sources/u],
        [["plan", "--beside-sources"], /at least one input path/u]
    ]) {
        const command = parseArgs(args);
        assert.equal(command.operation, args[0]);
        assert.match(command.problem, expected, args.join(" "));
    }
});

test("help and version are recognized only as complete commands", () => {
    for (const args of [["-h", "extra"], ["--version", "extra"], ["plan", "--help", "photo.png"]]) {
        assert.equal(parseArgs(args).kind, undefined, args.join(" "));
        assert.match(parseArgs(args).problem, /Choose convert|Unknown option|does not take arguments/u);
    }
    assert.equal(parseArgs(["--version", "extra"]).problem, "The option --version does not take arguments.");
    assert.equal(parseArgs(["unrecognized"]).problem, "Choose convert, plan, doctor or machine.");
});

test("machine operations require the named request option and a nonempty operand", () => {
    for (const args of [["plan", "--settings", "x"], ["plan", "--request", ""], ["plan", "--request"],
        ["schema", "not-a-schema"], ["schema", "result", "extra"]]) {
        const result = parseArgs(["machine", ...args]);
        assert.equal(result.kind, undefined);
        assert.equal(result.problem, "Use image-files-to-pdf machine <convert|plan> --request FILE|- or image-files-to-pdf machine schema <request|result|settings|doctor>.");
    }
});

test("open-ended option and path grammar preserves literal suffix dashes and known switches", () => {
    const result = parseArgs(["convert", "--output", "trail--", "--recursive", "--allow-partial", "--quality", "25", "a.png"]);
    assert.deepEqual([...result.flags], [["--output", "trail--"], ["--recursive", true], ["--allow-partial", true], ["--quality", "25"]]);
    assert.deepEqual(result.inputItems, ["a.png"]);
    assert.equal(parseArgs(["convert", "--output", "", "a.png"]).problem, "The option --output needs a value.");
    const grammar = require("../../../src/cli/grammar.js");
    assert.equal(grammar.RUN_LINE, "image-files-to-pdf <convert|plan> <destination> [options] [--] PATH ...");
});

test("documented short help and request schema commands dispatch only in their declared roles", () => {
    assert.deepEqual(parseArgs(["convert", "-h"]), { kind: "help" });
    assert.deepEqual(parseArgs(["machine", "schema", "request"]), { kind: "schema", schema: "request", machine: true });
    assert.equal(parseArgs(["machine", "convert", "result"]).kind, undefined);
    assert.equal(parseArgs(["convert", "--beside-sources", "image.png"]).kind, "run");
});
