"use strict";

const { identityOnDevice } = require("./path-observation.js");

function readVolumeIdentity(mac, path) {
    return mac ? mac.request({ type: "volumeIdentity", path }) : null;
}

async function claimVolumeUUID(mac, directory) {
    try { return (await readVolumeIdentity(mac, directory))?.uuid ?? null; }
    catch (error) {
        // The helper reports transport failures as ordinary errors.
        // The exclusive claim can still be confirmed without remount evidence.
        if (error?.constructor !== Error) { throw error; }
        return null;
    }
}

function publicationVolumeObservations(mac, observe) {
    async function publishedVolume(path, expected) {
        const generation = expected?.entryIdentity;
        if (!mac || !generation || observe(path)?.entryIdentity !== generation) { return null; }
        const volume = await readVolumeIdentity(mac, path);
        return volume && observe(path)?.entryIdentity === generation ? volume.uuid : null;
    }

    async function rebindPublicCopy({ path, publicCopy, volumeUUID }, observed) {
        if (await publishedVolume(path, observed) !== volumeUUID) { return null; }
        const [device] = observed.identity.split(":");
        const entryIdentity = identityOnDevice(publicCopy.entryIdentity, device);
        return entryIdentity ? { ...publicCopy, identity: entryIdentity.slice(0, entryIdentity.lastIndexOf(":")), entryIdentity } : null;
    }

    return { publishedVolume, rebindPublicCopy };
}

module.exports = { claimVolumeUUID, publicationVolumeObservations, readVolumeIdentity };
