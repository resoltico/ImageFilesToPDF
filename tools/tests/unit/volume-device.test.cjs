"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { imageDevice } = require("../../../tests/integration/lib/volume-device.cjs");

const IMAGE = "/owned/image & test.dmg";
const attached = (image = IMAGE, device = "/dev/disk42") => ({
    "image-path": image,
    "system-entities": [{ "dev-entry": device, "content-hint": "GUID_partition_scheme" }, { "dev-entry": `${device}s1` }]
});


test("image identity selects its whole device, including an unmounted image", () => {
    assert.equal(imageDevice({ images: [attached("/other.dmg"), attached()] }, [IMAGE]), "/dev/disk42");
    assert.equal(imageDevice({ images: [attached("/other.dmg")] }, [IMAGE]), "");
    assert.equal(imageDevice({ images: [] }, [IMAGE]), "");
    assert.equal(imageDevice({ images: [{ ...attached("/var/image.dmg"), "image-alias": IMAGE }] }, [IMAGE]), "/dev/disk42");
});

test("unknown or ambiguous image/device identity cannot establish detachment", () => {
    for (const snapshot of [{}, { images: [{}] }, { images: [attached(), attached()] },
        { images: [{ "image-path": IMAGE }] }, { images: [attached(IMAGE, "/dev/disk42s1")] },
        { images: [{ ...attached(), "system-entities": [{ "dev-entry": "/dev/disk42" }] }] },
        { images: [{ ...attached(), "system-entities": [...attached()["system-entities"], ...attached(IMAGE, "/dev/disk43")["system-entities"]] }] }]) {
        assert.throws(() => imageDevice(snapshot, [IMAGE]));
    }
});

test("APFS synthesized disks cannot be mistaken for the backing partition map", () => {
    const image = attached();
    image["system-entities"].push({ "dev-entry": "/dev/disk43", "content-hint": "EF57347C-0000-11AA-AA11-00306543ECAC" });
    assert.equal(imageDevice({ images: [image] }, [IMAGE]), "/dev/disk42");
    for (const scheme of ["FDisk_partition_scheme", "Apple_partition_scheme"]) {
        image["system-entities"][0]["content-hint"] = scheme;
        assert.equal(imageDevice({ images: [image] }, [IMAGE]), "/dev/disk42");
    }
});

