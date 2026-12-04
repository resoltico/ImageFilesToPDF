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

test("a malformed rename reply poisons the native helper instead of acknowledging a claim", async (context) => {
    const { helperSession } = transport;
    let response = null;
    context.mock.method(transport, "helperSession", (file, args, options) => {
        const reply = JSON.stringify(`${JSON.stringify(response)}\n`);
        const script = `process.stdin.once("data", () => { process.stdout.write(${reply}); });`;
        return helperSession(process.execPath, ["-e", script], options);
    });
    const adapter = require.resolve("../../../src/engine/platform/darwin.js");
    delete require.cache[adapter];
    context.after(() => { delete require.cache[adapter]; });
    const { darwinHelper: start } = require("../../../src/engine/platform/darwin.js");
    const rename = { type: "renameExclusive", from: "/staged.pdf", to: "/output.pdf" };
    const packages = { type: "packages", paths: ["/"] };
    for (const [request, invalid] of [
        [rename, { status: -1, errno: "45" }],
        [rename, { status: 1, errno: 0 }],
        [rename, null],
        [packages, []]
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
