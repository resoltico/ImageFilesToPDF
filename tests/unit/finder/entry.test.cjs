"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

test("the Shortcuts entry launches once with its input and returns no output", () => {
    const launcher = require.resolve("../../../src/finder/launch.js");
    const entry = require.resolve("../../../src/entry.js");
    const saved = require.cache[launcher];
    const calls = [];
    require.cache[launcher] = { id: launcher, filename: launcher, loaded: true, exports: { launchFinder: (...args) => { calls.push(args); return "done"; } } };
    delete require.cache[entry];
    try {
        assert.equal(require("../../../src/entry.js").run(["/a.png"], { ignored: true }), undefined);
        assert.deepEqual(calls, [[["/a.png"]]]);
    } finally {
        delete require.cache[entry];
        if (saved) { require.cache[launcher] = saved; } else { delete require.cache[launcher]; }
    }
});
