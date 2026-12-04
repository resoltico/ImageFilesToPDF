"use strict";

const assert = require("node:assert/strict");
const { Buffer } = require("node:buffer");
const test = require("node:test");
const { copyHandle, readFileBlock } = require("../../../src/engine/file-copy.js");

const BLOCK = 1048576;
const checkpoint = () => undefined;

function handles(bytes, { readLimit = bytes.length, writeLimit = 786432 } = {}) {
    const copied = Buffer.alloc(bytes.length);
    const reads = [];
    let written = 0;
    return {
        copied, reads,
        input: {
            read(buffer, offset, length, position) {
                reads.push([position, length]);
                return { bytesRead: bytes.copy(buffer, offset, position, position + Math.min(readLimit, length)) };
            }
        },
        output: {
            write(buffer, offset, length) {
                const bytesWritten = buffer.copy(copied, written, offset, offset + Math.min(length, writeLimit));
                written += bytesWritten;
                return { bytesWritten };
            },
            stat(options) {
                assert.deepEqual(options, { bigint: true });
                return { size: BigInt(written) };
            }
        }
    };
}

test("copy reads bounded blocks, retries short writes, and returns the input signature", async () => {
    const data = Buffer.alloc(BLOCK + 13, 0x7d);
    const signature = Buffer.from("0123456789ab");
    signature.copy(data);
    data[BLOCK] = 0xc3;
    const { input, output, copied, reads } = handles(data);
    let checkpoints = 0;
    const result = await copyHandle(input, output, data.length, () => { checkpoints += 1; });
    assert.deepEqual(reads, [[0, BLOCK], [BLOCK, 13]]);
    assert.equal(checkpoints, 6);
    assert.equal(result.prefix.length, signature.length, "capture prefix must have the expected length");
    assert.deepEqual(result.prefix, signature);
    assert.equal(result.stats.size, BigInt(data.length));
    assert.deepEqual(copied, data);
});

test("copy refuses unrepresentable size, early EOF, zero writes and unverified length", async () => {
    const { input, output } = handles(Buffer.from("abcd"));
    await assert.rejects(copyHandle(input, output, 2 ** 53, checkpoint), /represented/u);
    await assert.rejects(copyHandle({ read: () => ({ bytesRead: 0 }) }, output, 4, checkpoint), /ended/u);
    await assert.rejects(copyHandle(input, { write: () => ({ bytesWritten: 0 }) }, 4, checkpoint), /could not be written/u);
    const failingStat = { ...output, stat: () => ({ size: 3n }) };
    await assert.rejects(copyHandle(input, failingStat, 4, checkpoint), /size/u);
});


test("partial writes never read beyond a short input block", async () => {
    const data = Buffer.from("0123456789abcdefgh", "utf8");
    const { input, output, copied } = handles(data, { readLimit: 5, writeLimit: 2 });
    const requested = [];
    const { write } = output;
    output.write = (buffer, offset, length) => { requested.push([offset, length]); return write(buffer, offset, length); };
    const result = await copyHandle(input, output, data.length, checkpoint);
    assert.deepEqual(requested, [[0, 5], [2, 3], [4, 1], [0, 5], [2, 3], [4, 1], [0, 5], [2, 3], [4, 1], [0, 3], [2, 1]]);
    assert.deepEqual(result.prefix, Buffer.from("0123456789ab"));
    assert.deepEqual(copied, data);
});

test("bounded reads finish a block after short reads and expose early EOF", async () => {
    const { input, reads } = handles(Buffer.from("abcdef"), { readLimit: 2 });
    assert.equal((await readFileBlock(input, { position: 1, length: 5 }, checkpoint)).toString(), "bcdef");
    assert.deepEqual(reads, [[1, 5], [3, 3], [5, 1]]);
    assert.equal((await readFileBlock(input, { position: 4, length: 5 }, checkpoint)).toString(), "ef");
});

test("block scanning checks Stop before using the reader", async () => {
    const stop = new Error("stop");
    const input = { read: () => assert.fail("a canceled scan must not read") };
    await assert.rejects(() => readFileBlock(input, { position: 0, length: 8 }, () => { throw stop; }), (error) => error === stop);
});
