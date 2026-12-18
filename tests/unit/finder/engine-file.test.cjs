"use strict";

const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const test = require("node:test");
const { createFoundation, withFoundation, NIL } = require("../ports/fake-foundation.cjs");
const { openFinderScript } = require("../../../src/finder/private-file.js");
const { materializeEngine } = require("../../../src/finder/quick-action/engine-file.js");
const { message } = require("../../../src/core/messages.js");

const ROOT = "/temp";
const FOLDER = `${ROOT}/iftp-engine-UUID-1`;
const FILE = `${FOLDER}/engine.cjs`;
const BUNDLE = { identity: "one", source: "console.log(1);\n" };
const errorIs = (id) => (error) => error.message === message(id);

test("overlapping invocations of matching and differing engines own independent files", () => {
    const older = `${ROOT}/older-engine.cjs`;
    const foundation = createFoundation({ directories: [ROOT], files: { [older]: "old" } });
    withFoundation(foundation, () => {
        const first = materializeEngine(BUNDLE);
        const second = materializeEngine(BUNDLE);
        const third = materializeEngine({ identity: "another", source: "console.log(2);\n" });
        assert.equal(first.path, FILE);
        assert.equal(new Set([first.path, second.path, third.path]).size, 3);
        assert.equal(foundation.state.directories.get(FOLDER).mode, 0o700);
        for (const file of [first, second, third]) { file.verify(); }
        first.close();
        assert.ok(!foundation.state.directories.has(FOLDER));
        assert.equal(foundation.state.files.get(second.path).content, BUNDLE.source);
        assert.equal(foundation.state.files.get(third.path).content, "console.log(2);\n");
        second.close();
        // A later invocation cannot prove the third launch ended and leaves it.
        materializeEngine(BUNDLE).close();
        assert.equal(foundation.state.files.get(third.path).content, "console.log(2);\n");
        assert.equal(foundation.state.files.get(older).content, "old");
    });
});

test("the invocation root normalizes trailing separators and binds the expected native operations", () => {
    const foundation = createFoundation({ directories: [ROOT] });
    withFoundation(foundation, () => {
        const file = materializeEngine(BUNDLE, `${ROOT}///`);
        assert.equal(file.path, FILE);
        file.verify();
        file.close();
    });
    assert.deepEqual(foundation.state.imports, ["Foundation"]);
    assert.deepEqual(foundation.state.bindings, [
        ["getuid", ["unsigned int", []]],
        ["mkdir", ["int", ["char *", "unsigned short"]]],
        ["unlink", ["int", ["char *"]]],
        ["rmdir", ["int", ["char *"]]]
    ]);
});

test("a missing or shared temporary directory and a collision are refused", () => {
    const fixtures = [
        {},
        { files: { [ROOT]: { type: "NSFileTypeDirectory", owner: 0 } } },
        { files: { [ROOT]: { type: "NSFileTypeDirectory", mode: 0o777 } } },
        { files: { [ROOT]: { content: "a regular file" } } },
        { directories: [ROOT, FOLDER] }
    ];
    for (const options of fixtures) {
        const foundation = createFoundation(options);
        withFoundation(foundation, () => assert.throws(() => materializeEngine(BUNDLE), errorIs("engineDirectoryUnavailable")));
        assert.deepEqual(foundation.state.writes, []);
        assert.deepEqual(foundation.state.removed, []);
    }
});

test("a failed exclusive write cleans an empty invocation directory", () => {
    const foundation = createFoundation({ directories: [ROOT], writeFails: true });
    withFoundation(foundation, () => assert.throws(() => materializeEngine(BUNDLE), errorIs("engineFileWriteFailed")));
    assert.deepEqual(foundation.state.removed, [FOLDER]);
});

test("a materialization fault removes an empty owned directory and preserves unfamiliar entries", () => {
    const failure = new Error("The embedded source could not be read.");
    const bundle = { get source() { throw failure; } };
    const empty = createFoundation({ directories: [ROOT] });
    withFoundation(empty, () => assert.throws(() => materializeEngine(bundle), (error) => error === failure));
    assert.deepEqual(empty.state.removed, [FOLDER]);

    const occupied = createFoundation({ directories: [ROOT] });
    const note = `${FOLDER}/unknown`;
    const blocked = { get source() { occupied.state.files.set(note, { content: "keep" }); throw failure; } };
    withFoundation(occupied, () => assert.throws(() => materializeEngine(blocked), (error) => {
        assert.equal(error.cause, failure);
        assert.deepEqual(error.issues.map((issue) => issue.message), [failure.message, message("engineFileCleanupFailed")]);
        return true;
    }));
    assert.deepEqual(occupied.state.removed, []);
    assert.equal(occupied.state.files.get(note).content, "keep");
});

test("missing identity attributes and an unverifiable new directory refuse the write", () => {
    const cases = [
        { target: ROOT, key: "NSFileSystemNumber", value: undefined },
        { target: ROOT, key: "NSFileSystemFileNumber", value: undefined },
        { target: ROOT, key: "NSFilePosixPermissions", value: undefined },
        { target: FOLDER, key: "NSFileSystemFileNumber", value: undefined },
        { target: FOLDER, key: "NSFilePosixPermissions", value: { unsignedIntValue: 0o750 } }
    ];
    for (const { target, key, value } of cases) {
        const foundation = createFoundation({ directories: [ROOT] });
        const manager = foundation.$.NSFileManager.defaultManager;
        const { attributesOfItemAtPathError: inspect } = manager;
        manager.attributesOfItemAtPathError = (path) => {
            const facts = inspect(path);
            if (path !== target) { return facts; }
            return { ...facts, objectForKey: (attribute) => foundation.ObjC.unwrap(attribute) === key ? value : facts.objectForKey(attribute) };
        };
        withFoundation(foundation, () => assert.throws(() => materializeEngine(BUNDLE), errorIs("engineDirectoryUnavailable")));
        assert.deepEqual(foundation.state.writes, []);
        assert.deepEqual(foundation.state.removed, []);
    }
});

test("a byte mismatch, unreadable file and replaced inode are each refused", () => {
    for (const changes of [{ content: "different" }, { unreadable: true }]) {
        const foundation = createFoundation({ directories: [ROOT] });
        withFoundation(foundation, () => {
            const file = materializeEngine(BUNDLE);
            Object.assign(foundation.state.files.get(file.path), changes);
            assert.throws(file.verify, errorIs("engineFileUnverified"));
        });
    }
    const foundation = createFoundation({ directories: [ROOT] });
    withFoundation(foundation, () => {
        const file = materializeEngine(BUNDLE);
        file.verify();
        foundation.state.files.set(file.path, { ...foundation.state.files.get(file.path) });
        assert.throws(file.checkIdentity, errorIs("engineFileUnverified"));
        assert.throws(file.close, errorIs("engineFileUnverified"));
        assert.deepEqual(foundation.state.removed, []);
    });
});

test("cleanup refuses a replaced folder and never removes other files", () => {
    const foundation = createFoundation({ directories: [ROOT] });
    withFoundation(foundation, () => {
        const first = materializeEngine(BUNDLE);
        foundation.state.directories.set(FOLDER, { owner: 501, mode: 0o700 });
        assert.throws(first.close, errorIs("engineFileUnverified"));
        const next = materializeEngine(BUNDLE);
        const unknown = next.path.replace(/engine\.cjs$/u, "unknown");
        foundation.state.files.set(unknown, { content: "retain" });
        assert.throws(next.close, errorIs("engineFileCleanupFailed"));
        assert.equal(foundation.state.files.get(unknown).content, "retain");
        assert.deepEqual(foundation.state.removed, [next.path]);
    });
    const blocked = createFoundation({ directories: [ROOT], unlinkFails: true });
    withFoundation(blocked, () => {
        const file = materializeEngine(BUNDLE);
        assert.throws(file.close, errorIs("engineFileCleanupFailed"));
        assert.deepEqual(blocked.state.removed, []);
    });
});

test("identity and permission changes to the root, folder or file prevent verification and removal", () => {
    const changes = [
        ({ directories }) => directories.set(ROOT, { mode: 0o700 }),
        ({ directories }) => directories.delete(ROOT),
        ({ directories }) => { directories.get(ROOT).mode = 0o722; },
        ({ directories }) => { directories.get(FOLDER).mode = 0o750; },
        ({ directories }) => directories.delete(FOLDER),
        ({ files }) => { files.get(FILE).type = "NSFileTypeSymbolicLink"; },
        ({ files }) => { files.get(FILE).owner = 0; },
        ({ files }) => files.delete(FILE)
    ];
    for (const change of changes) {
        const foundation = createFoundation({ directories: [ROOT] });
        withFoundation(foundation, () => {
            const file = materializeEngine(BUNDLE);
            change(foundation.state);
            assert.throws(file.verify, errorIs("engineFileUnverified"));
            assert.throws(file.close, errorIs("engineFileUnverified"));
            assert.deepEqual(foundation.state.removed, []);
        });
    }
});

test("verification rechecks identity after reading correct embedded bytes", () => {
    const foundation = createFoundation({ directories: [ROOT] });
    withFoundation(foundation, () => {
        const file = materializeEngine(BUNDLE);
        const { dataWithContentsOfFile: read } = foundation.$.NSData;
        foundation.$.NSData.dataWithContentsOfFile = (path) => {
            const data = read(path);
            foundation.state.files.set(path, { content: BUNDLE.source, owner: foundation.state.uid });
            return data;
        };
        assert.throws(file.verify, errorIs("engineFileUnverified"));
        assert.deepEqual(foundation.state.removed, []);
    });
});

test("verification refuses a substitute before it opens any replacement bytes", () => {
    const foundation = createFoundation({ directories: [ROOT] });
    withFoundation(foundation, () => {
        const file = materializeEngine(BUNDLE);
        foundation.state.files.set(FILE, { content: BUNDLE.source });
        foundation.$.NSData.dataWithContentsOfFile = () => assert.fail("Opened an unverified engine replacement.");
        assert.throws(file.verify, errorIs("engineFileUnverified"));
    });
});

test("a failed unlink leaves directory cleanup unauthorized even if the entry vanishes", () => {
    const foundation = createFoundation({ directories: [ROOT] });
    withFoundation(foundation, () => {
        const file = materializeEngine(BUNDLE);
        foundation.$.unlink = (path) => {
            foundation.state.files.delete(path);
            return -1;
        };
        assert.throws(file.close, errorIs("engineFileCleanupFailed"));
        assert.equal(foundation.state.directories.has(FOLDER), true);
        assert.deepEqual(foundation.state.removed, []);
    });
});

const UI_FOLDER = `${ROOT}/iftp-ui-UUID-1`;
const UI_FILE = `${UI_FOLDER}/finder.jxa`;

test("Finder staging identifies directory and write failures to the caller", () => {
    const unavailable = createFoundation();
    withFoundation(unavailable, () => assert.throws(() => openFinderScript(BUNDLE.source), errorIs("finderScriptDirectoryUnavailable")));
    assert.deepEqual(unavailable.state.writes, []);

    const unwritable = createFoundation({ directories: [ROOT], writeFails: true });
    withFoundation(unwritable, () => assert.throws(() => openFinderScript(BUNDLE.source), errorIs("finderScriptWriteFailed")));
    assert.deepEqual(unwritable.state.removed, [UI_FOLDER]);
});

function scriptDescriptor(foundation, prepare = () => undefined) {
    const observation = { reads: [], seeks: [], closed: false };
    const reader = {
        isNil: () => false,
        get closeFile() { observation.closed = true; return undefined; },
        readDataOfLength(length) {
            observation.reads.push(length);
            return observation.payload;
        },
        seekToFileOffset(offset) { observation.seeks.push(offset); }
    };
    foundation.$.NSFileHandle = { fileHandleForReadingAtPath(path) {
        assert.equal(path, UI_FILE);
        prepare();
        observation.payload = foundation.$.NSData.dataWithContentsOfFile(path);
        return reader;
    } };
    return { reader, observation };
}

test("the verified Finder descriptor starts at byte zero and outlives its invocation paths", () => {
    const foundation = createFoundation({ directories: [ROOT] });
    const { reader, observation } = scriptDescriptor(foundation);
    const source = "console.log('こんにちは');\n";
    withFoundation(foundation, () => assert.equal(openFinderScript(source), reader));
    assert.deepEqual(observation.reads, [Buffer.byteLength(source) + 1]);
    assert.deepEqual(observation.seeks, [0]);
    assert.equal(observation.closed, false);
    assert.deepEqual(foundation.state.removed, [UI_FILE, UI_FOLDER]);
    assert.deepEqual(observation.payload.bytes, Buffer.from(source));
});

test("refuse different bytes from the Finder descriptor and release its owned file", () => {
    const foundation = createFoundation({ directories: [ROOT] });
    const { observation } = scriptDescriptor(foundation, () => {
        foundation.state.files.get(UI_FILE).content = "different script";
    });
    withFoundation(foundation, () => assert.throws(() => openFinderScript(BUNDLE.source), errorIs("finderScriptUnverified")));
    assert.equal(observation.closed, true);
    assert.deepEqual(foundation.state.removed, [UI_FILE, UI_FOLDER]);
});

test("refuse a replaced Finder script before opening its descriptor", () => {
    const foundation = createFoundation({ directories: [ROOT] });
    const manager = foundation.$.NSFileManager.defaultManager;
    const { attributesOfItemAtPathError: inspect } = manager;
    const replacement = { content: BUNDLE.source };
    manager.attributesOfItemAtPathError = (path) => {
        const facts = inspect(path);
        // Return the observed identity while simulating a change immediately afterward.
        if (path === UI_FILE) { foundation.state.files.set(path, replacement); }
        return facts;
    };
    const openings = [];
    scriptDescriptor(foundation, () => openings.push(UI_FILE));

    withFoundation(foundation, () => assert.throws(() => openFinderScript(BUNDLE.source), (error) => {
        assert.equal(error.message, message("finderScriptCleanupFailed"));
        assert.equal(error.cause.message, message("finderScriptUnverified"));
        return true;
    }));
    assert.deepEqual(openings, []);
    assert.equal(foundation.state.files.get(UI_FILE), replacement);
    assert.deepEqual(foundation.state.removed, []);
});

test("refuse Finder descriptor handoff if staging cleanup fails", () => {
    const foundation = createFoundation({ directories: [ROOT], unlinkFails: true });
    const { observation } = scriptDescriptor(foundation);
    withFoundation(foundation, () => assert.throws(() => openFinderScript(BUNDLE.source), errorIs("finderScriptCleanupFailed")));
    assert.equal(observation.closed, true);
    assert.deepEqual(foundation.state.removed, []);
});

test("preparing another Foundation fixture leaves the first fixture's writes isolated", () => {
    const first = createFoundation({ directories: [ROOT] });
    const second = createFoundation({ directories: [ROOT] });
    withFoundation(first, () => {
        const engine = materializeEngine(BUNDLE);
        engine.verify();
        assert.equal(first.state.files.get(FILE).content, BUNDLE.source);
        assert.equal(second.state.files.has(FILE), false);
        engine.close();
    });
    assert.deepEqual(first.state.writes, [FILE]);
    assert.deepEqual(second.state.writes, []);
});

test("an unreadable Finder script fails verification and cleans its staging path", () => {
    for (const result of [null, NIL]) {
        const foundation = createFoundation({ directories: [ROOT] });
        foundation.$.NSFileHandle = { fileHandleForReadingAtPath: () => result };
        withFoundation(foundation, () => assert.throws(() => openFinderScript(BUNDLE.source), errorIs("finderScriptUnverified")));
        assert.equal(foundation.state.files.size, 0);
        assert.deepEqual([...foundation.state.directories.keys()], [ROOT]);
    }
});
