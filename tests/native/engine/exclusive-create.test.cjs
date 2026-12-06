"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { destinationOperations } = require("../../../src/engine/publication.js");
const { localFilesystem } = require("../../../src/engine/filesystem.js");

test("exclusive create removes its own file after a flush failure", async (context) => {
    using work = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "iftp-claim-"));
    const base = fs.realpathSync.native(work.path).replaceAll("\\", "/");
    const staged = `${base}/staged.pdf`;
    const target = `${base}/out.pdf`;
    fs.writeFileSync(staged, "validated data");
    const { publication } = destinationOperations(localFilesystem());
    const { open } = fs.promises;
    context.mock.method(fs.promises, "open", async (file, ...args) => {
        const handle = await open(file, ...args);
        if (file === target) {
            handle.sync = () => Promise.reject(Object.assign(new Error("Native ENOSPC."), { code: "ENOSPC" }));
        }
        return handle;
    });
    const result = await publication.exclusiveCreate(staged, target, {
        expected: publication.facts(staged), checkpoint: () => undefined
    });
    assert.equal(result.state, "denied");
    assert.equal(result.filesystem, "no-space");
    assert.equal(result.diagnostic.code, "ENOSPC");
    assert.equal(fs.existsSync(target), false);
    assert.equal(fs.readFileSync(staged, "utf8"), "validated data");
});
