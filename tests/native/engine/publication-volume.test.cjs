"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { publicationVolumeObservations } = require("../../../src/engine/publication-volume.js");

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
