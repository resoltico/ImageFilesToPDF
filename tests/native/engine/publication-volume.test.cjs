"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const test = require("node:test");
const { destinationOperations } = require("../../../src/engine/publication.js");
const { localFilesystem } = require("../../../src/engine/filesystem.js");
const { claimVolume, publicationVolumeObservations, readVolumeIdentity } = require("../../../src/engine/publication-volume.js");

const path = "/mnt/output.pdf";
const original = { identity: "1:2", entryIdentity: "1:2:3", size: 12, version: "recorded" };
const remounted = { ...original, identity: "4:2", entryIdentity: "4:2:3" };
const published = { path, publicCopy: original, volumeUUID: "original" };

test("rebinding requires the recorded volume and retains the recorded entry generation", async () => {
    let volume = "original";
    const mac = { request(request) {
        assert.deepEqual(request, { type: "volumeIdentity", path });
        return Promise.resolve({ uuid: volume, root: false });
    } };
    const observations = publicationVolumeObservations(mac, () => remounted);
    assert.deepEqual(await observations.rebindPublicCopy(published, remounted), {
        ...original, identity: "4:2", entryIdentity: "4:2:3"
    });
    const withoutBirth = { ...published, publicCopy: { ...original, entryIdentity: "1:2:0" } };
    assert.equal(await observations.rebindPublicCopy(withoutBirth, remounted), null);
    volume = "replacement";
    assert.equal(await observations.rebindPublicCopy(published, remounted), null);
    const noGeneration = { ...remounted, entryIdentity: null };
    assert.equal(await observations.rebindPublicCopy(published, noGeneration), null);
});

test("volume evidence is refused when the name changes during lookup", async () => {
    let current = original;
    const mac = { request() {
        current = remounted;
        return Promise.resolve({ uuid: "original", root: false });
    } };
    const observations = publicationVolumeObservations(mac, () => current);
    assert.equal(await observations.publishedVolume(path, original), null);
    assert.equal(await observations.publishedVolume(path, null), null);
    assert.equal(await publicationVolumeObservations(null, () => original).publishedVolume(path, original), null);
});


test("exclusive create binds volume evidence before the public name exists", async () => {
    using scratch = fs.mkdtempDisposableSync(`${os.tmpdir()}/iftp-volume-claim-`);
    const base = fs.realpathSync.native(scratch.path).replaceAll("\\", "/");
    const from = `${base}/original.pdf`;
    const to = `${base}/out.pdf`;
    fs.writeFileSync(from, "PDF fixture");
    const mac = { request(request) {
        assert.deepEqual(request, { type: "volumeIdentity", path: `${base}/` });
        assert.equal(fs.existsSync(to), false);
        return Promise.resolve({ uuid: "original volume", root: false });
    } };
    const { publication } = destinationOperations(localFilesystem(), mac);
    const outcome = await publication.exclusiveCreate(from, to, { expected: publication.facts(from), checkpoint: () => undefined });
    assert.equal(outcome.state, "created");
    assert.equal(outcome.volumeUUID, "original volume");
    assert.equal(fs.readFileSync(to, "utf8"), "PDF fixture");
});

test("an unavailable volume leaves the exclusive publication confirmable", async () => {
    using scratch = fs.mkdtempDisposableSync(`${os.tmpdir()}/iftp-volume-claim-`);
    const base = fs.realpathSync.native(scratch.path).replaceAll("\\", "/");
    const from = `${base}/original.pdf`;
    const to = `${base}/out.pdf`;
    fs.writeFileSync(from, "PDF fixture");
    const mac = { request() { return Promise.reject(new Error("Native volume helper unavailable.")); } };
    const { publication } = destinationOperations(localFilesystem(), mac);
    const outcome = await publication.exclusiveCreate(from, to, { expected: publication.facts(from), checkpoint: () => undefined });
    assert.equal(outcome.state, "created");
    assert.equal(outcome.volumeUUID, undefined);
    assert.equal(fs.readFileSync(to, "utf8"), "PDF fixture");
    assert.equal(await claimVolume({ request: () => Promise.resolve(null) }, base), null);
    assert.equal(readVolumeIdentity(null, base), null);
    const unexpected = new TypeError("Unexpected observation error.");
    await assert.rejects(() => claimVolume({ request() { throw unexpected; } }, base), unexpected);
});

test("staging volume evidence is bound to the confirmed entry and its verified parent", async () => {
    using scratch = fs.mkdtempDisposableSync(`${os.tmpdir()}/iftp-volume-stage-`);
    const base = fs.realpathSync.native(scratch.path).replaceAll("\\", "/");
    const parent = `${base}/destination`;
    fs.mkdirSync(parent);
    const final = `${parent}/out.pdf`;
    const mac = { request: () => Promise.resolve({ uuid: "original volume", root: false }) };
    const { operations, publication } = destinationOperations(localFilesystem(), mac);
    const area = operations.stagingArea(final);
    area.volume = await operations.stagingVolume(area);
    operations.openStaging(area);
    fs.writeFileSync(area.file, "PDF fixture");
    const observed = publication.facts(area.file);
    area.fileIdentity = observed.entryIdentity;
    assert.equal(operations.confirmedStagingVolume(area, final, observed), "original volume");
    assert.equal(operations.confirmedStagingVolume({ ...area, volume: null }, final, observed), null);
    assert.equal(operations.confirmedStagingVolume(area, final, { ...observed, entryIdentity: null }), null);
    assert.equal(operations.confirmedStagingVolume(area, `${base}/unrelated.pdf`, observed), null);
    assert.equal(operations.confirmedStagingVolume(area, final, { ...observed, entryIdentity: "different" }), null);
    fs.renameSync(parent, `${base}/relocated`);
    assert.equal(operations.confirmedStagingVolume(area, final, observed), null);
    fs.mkdirSync(parent);
    assert.equal(operations.confirmedStagingVolume(area, final, observed), null);
    fs.rmdirSync(parent);
    fs.writeFileSync(parent, "not a directory");
    assert.equal(operations.confirmedStagingVolume(area, final, observed), null);
});

test("staging refuses unidentified parents and exposes unexpected parent observations", () => {
    const { operations } = destinationOperations({ checked: () => ({ kind: "directory", identity: "" }) });
    assert.throws(() => operations.stagingArea("/destination/out.pdf"), /destination directory could not be verified/u);
    const fault = new TypeError("Unexpected parent observation.");
    const adapter = destinationOperations({ checked() { throw fault; } }).operations;
    const area = { directory: "/destination/stage", volume: { uuid: "known", root: false }, fileIdentity: "1:2:3" };
    assert.throws(() => adapter.confirmedStagingVolume(area, "/destination/out.pdf", { entryIdentity: "1:2:3" }), fault);
});

test("staging recovery keeps the copy when recorded entry generations cannot be rebound", async () => {
    using scratch = fs.mkdtempDisposableSync(`${os.tmpdir()}/iftp-volume-stage-`);
    const root = fs.realpathSync.native(scratch.path).replaceAll("\\", "/");
    const volume = { uuid: "recorded volume", root: false };
    const mac = { request: () => Promise.resolve(volume) };
    const { operations, publication } = destinationOperations(localFilesystem(), mac);
    const unopened = operations.stagingArea(`${root}/unopened.pdf`);
    unopened.volume = volume;
    assert.deepEqual(await operations.recoverStaging(unopened), []);
    const area = operations.stagingArea(`${root}/output.pdf`);
    area.volume = volume;
    operations.openStaging(area);
    fs.writeFileSync(area.file, "retained PDF");
    area.fileIdentity = publication.facts(area.file).entryIdentity;
    for (const field of ["owned", "fileIdentity"]) {
        const unknownBirth = area[field].replace(/:[^:]+$/u, ":0");
        const [issue] = await operations.recoverStaging({ ...area, [field]: unknownBirth });
        assert.match(issue.diagnostic.message, /destination directory changed/u);
        assert.equal(fs.readFileSync(area.file, "utf8"), "retained PDF");
    }
});

test("only known removable filesystems receive the exclusive-create hint", async () => {
    let filesystem = "apfs";
    const directory = "/verified-directory/";
    const mac = { request(request) {
        assert.deepEqual(request, { type: "filesystem", path: directory });
        return Promise.resolve(filesystem);
    } };
    const { destinationNames } = destinationOperations(localFilesystem(), mac);
    assert.equal(await destinationNames.claimHint(directory), "unknown");
    for (const known of ["msdos", "exfat"]) {
        filesystem = known;
        assert.equal(await destinationNames.claimHint(directory), "exclusive-create-expected");
    }
});

test("a missing observation or unavailable volume yields no remount evidence", async () => {
    let current = original;
    const mac = { request: () => Promise.resolve(null) };
    const observations = publicationVolumeObservations(mac, () => current);
    assert.equal(await observations.publishedVolume(path, original), null);
    current = null;
    assert.equal(await observations.publishedVolume(path, original), null);
    current = original;
    const disappearing = publicationVolumeObservations({ request() {
        current = null;
        return Promise.resolve({ uuid: "original", root: false });
    } }, () => current);
    assert.equal(await disappearing.publishedVolume(path, original), null);
    const malformed = { request() {
        // eslint-disable-next-line no-throw-literal -- A malformed helper rejection must stay visible.
        throw null;
    } };
    await assert.rejects(() => claimVolume(malformed, path), (error) => error === null);
});

test("exclusive create refuses a destination swapped during volume lookup", async () => {
    using scratch = fs.mkdtempDisposableSync(`${os.tmpdir()}/iftp-volume-claim-`);
    const root = fs.realpathSync.native(scratch.path).replaceAll("\\", "/");
    const from = `${root}/original.pdf`;
    const parent = `${root}/destination`;
    const displaced = `${root}/displaced`;
    const final = `${parent}/out.pdf`;
    fs.mkdirSync(parent);
    fs.writeFileSync(from, "PDF fixture");
    const mac = { request() {
        fs.renameSync(parent, displaced);
        fs.mkdirSync(parent);
        return Promise.resolve({ uuid: "original volume", root: false });
    } };
    const { publication } = destinationOperations(localFilesystem(), mac);
    const outcome = await publication.exclusiveCreate(from, final, { expected: publication.facts(from), checkpoint: () => undefined });
    assert.equal(outcome.state, "unknown");
    assert.match(outcome.diagnostic.message, /destination directory changed/u);
    assert.deepEqual(fs.readdirSync(parent), []);
    assert.deepEqual(fs.readdirSync(displaced), []);
});
