"use strict";

const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const test = require("node:test");
const { pictureFacts } = require("../../../src/backend/picture-facts.js");

function application(marker, bytes) {
    const header = Buffer.from([0xff, marker, 0, 0]);
    header.writeUInt16BE(bytes.length + 2, 2);
    return Buffer.concat([header, bytes]);
}

function qualify({ before = [], after = [], frame = "ffc00011080002000303011100021100031100", checkRead }) {
    const jpeg = Buffer.concat([Buffer.from("ffd8", "hex"), ...before, Buffer.from(frame, "hex"),
        Buffer.from("ffda000c03010002110311003f0055", "hex"), ...after, Buffer.from("ffd9", "hex")]);
    const read = (offset, length) => {
        checkRead?.(offset, length);
        return jpeg.subarray(offset, offset + length);
    };
    return pictureFacts({ read, scan: read }, jpeg.length, { format: "JPEG" });
}

test("qualified RGB JPEG color depends on the declared marker kind, complete header and all frame components", async () => {
    const jfif = application(0xe0, Buffer.from("4a46494600010100000100010000", "hex"));
    const shortJfif = application(0xe0, Buffer.from("JFIF\0"));
    const misplacedJfif = application(0xe1, Buffer.from("JFIF\0"));
    const adobe = application(0xee, Buffer.from("41646f626500640000000001", "hex"));
    const shortAdobe = application(0xee, Buffer.from("Adobe"));
    const misplacedAdobe = application(0xe1, Buffer.from("Adobe"));
    const unrelatedApp0 = application(0xe0, Buffer.from("JFXX\0"));
    const unrelatedApp14 = application(0xee, Buffer.from("Other"));
    for (const before of [[], [jfif], [misplacedJfif], [misplacedAdobe], [adobe], [unrelatedApp0], [unrelatedApp14]]) {
        assert.equal((await qualify({ before })).jpegYcbcr, true);
    }
    assert.deepEqual([(await qualify({ before: [shortAdobe] })).adobeTransform, (await qualify({ before: [adobe] })).adobeTransform], [null, 1]);
    for (const before of [[shortJfif], [shortAdobe], [jfif, jfif]]) {
        assert.equal((await qualify({ before })).jpegYcbcr, undefined);
    }
    assert.equal((await qualify({ frame: "ffc00011080002000303011100021100041100" })).jpegYcbcr, undefined);
    assert.equal((await qualify({ frame: "ffc0000b080002000301011100" })).jpegYcbcr, undefined);
    assert.equal((await qualify({ frame: "ffc0001208000200030301110002110003110000" })).jpegYcbcr, undefined);
    assert.equal((await qualify({ frame: "ffc00011080002000301011100021100031100" })).jpegYcbcr, undefined);
});

test("a short APP marker is never read as a color signature spanning the next marker", async () => {
    for (const [marker, prefix] of [[0xe0, "JFIF"], [0xee, "Adob"]]) {
        const before = [application(marker, Buffer.from(prefix))];
        const proof = await qualify({ before, checkRead(offset, length) {
            // The four-byte APP payload occupies file offsets 6–9.
            if (offset === 6) { assert.ok(length <= 4); }
        } });
        assert.equal(proof.jpegYcbcr, true);
    }
});

test("post-scan color declarations disqualify byte preservation", async () => {
    for (const marker of [0xe0, 0xee, 0xc0]) {
        const proof = await qualify({ after: [application(marker, Buffer.alloc(0))] });
        assert.equal(proof.kind, "still");
        assert.equal(proof.jpegYcbcr, undefined);
    }
});
