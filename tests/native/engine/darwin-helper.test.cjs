"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const transport = require("../../../src/engine/line-helper.js");
const { darwinHelper } = require("../../../src/engine/platform/darwin.js");

test("the macOS helper refuses existing names and renames a private file to a free name", { skip: process.platform !== "darwin" }, async () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-rename-"));
    const from = path.join(scratch.path, "staged.pdf"), to = path.join(scratch.path, "output.pdf");
    fs.writeFileSync(from, "private original");
    fs.writeFileSync(to, "occupied");
    const helper = darwinHelper();
    try {
        const request = { type: "renameExclusive", from, to };
        assert.equal((await helper.request(request)).status, -1);
        assert.equal(fs.readFileSync(to, "utf8"), "occupied");
        assert.equal(fs.readFileSync(from, "utf8"), "private original");
        fs.unlinkSync(to);
        assert.deepEqual(await helper.request(request), { status: 0, errno: 0 });
        assert.equal(fs.readFileSync(to, "utf8"), "private original");
        assert.ok(!fs.existsSync(from));
    } finally { await helper.close(); }
});

test("the macOS helper reports an unavailable volume type without creating a path", { skip: process.platform !== "darwin" }, async () => {
    using scratch = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-mount-type-"));
    const directory = path.join(scratch.path, "missing");
    const helper = darwinHelper();
    try {
        assert.match(await helper.request({ type: "filesystem", path: scratch.path }), /.+/u);
        assert.equal(await helper.request({ type: "filesystem", path: directory }), null);
        assert.equal(await helper.request({ type: "volumeIdentity", path: directory }), null);
        assert.equal(fs.existsSync(directory), false);
    } finally { await helper.close(); }
});

test("a malformed native reply poisons the helper instead of acknowledging a request", async (context) => {
    const { helperSession } = transport;
    let response = null;
    const script = 'process.stdin.once("data", () => { process.stdout.write(process.argv[1] + "\\n"); });';
    context.mock.method(transport, "helperSession", (file, args, options) =>
        helperSession(process.execPath, ["-e", script, "--", JSON.stringify(response)], options));
    const adapter = require.resolve("../../../src/engine/platform/darwin.js");
    delete require.cache[adapter];
    context.after(() => { delete require.cache[adapter]; });
    const { darwinHelper: start } = require("../../../src/engine/platform/darwin.js");
    const rename = { type: "renameExclusive", from: "/staged.pdf", to: "/output.pdf" };
    const packages = { type: "packages", paths: ["/"] };
    const volume = { type: "volumeIdentity", path: "/" };
    for (const [request, invalid] of [
        [rename, { status: -1, errno: "45" }],
        [rename, { status: 1, errno: 0 }],
        [rename, null],
        [packages, []],
        [volume, { uuid: "volume", root: "false" }],
        [volume, { uuid: "", root: false }],
        [volume, { root: false }],
        [{ type: "filesystem", path: "/" }, { filesystem: "not a native string" }]
    ]) {
        response = invalid;
        const helper = start();
        try {
            const result = await Promise.allSettled([helper.request(request), helper.request(packages)]);
            assert.deepEqual(result.map(({ status }) => status), ["rejected", "rejected"]);
            assert.equal(result[0].reason, result[1].reason);
            assert.match(result[0].reason.message, /incomplete or invalid response/u);
        } finally { await helper.close(); }
    }
});
