"use strict";
const { Buffer } = require("node:buffer");
const { message } = require("../core/messages.js");
const { OperationError } = require("../core/errors.js");
const { SIGNATURE_BYTES } = require("../core/raster-signatures.js");

const BLOCK_SIZE = 1048576;

async function copyHandle(input, output, size, checkpoint) {
    if (!Number.isSafeInteger(size)) { throw new OperationError(message("sourceSizeUnrepresentable")); }
    const data = Buffer.allocUnsafe(BLOCK_SIZE);
    const prefix = Buffer.alloc(Math.min(SIGNATURE_BYTES, size));
    for (let position = 0; position < size;) {
        checkpoint();
        const { bytesRead } = await input.read(data, 0, Math.min(data.length, size - position), position);
        if (!bytesRead) { throw new OperationError(message("sourceEndedDuringCapture")); }
        // Buffer.copy clamps to the available destination bytes.
        data.copy(prefix, position, 0, bytesRead);
        for (let offset = 0; offset < bytesRead;) {
            checkpoint();
            const { bytesWritten } = await output.write(data, offset, bytesRead - offset);
            if (!bytesWritten) { throw new OperationError(message("privateCopyUnwritable")); }
            offset += bytesWritten;
        }
        position += bytesRead;
    }
    const stats = await output.stat({ bigint: true });
    if (stats.size !== BigInt(size)) { throw new OperationError(message("privateCopySizeUnverified")); }
    checkpoint();
    return { prefix, stats };
}

async function readFileBlock(input, { position, length }, checkpoint) {
    const data = Buffer.alloc(length);
    let offset = 0;
    while (offset < length) {
        checkpoint();
        const { bytesRead } = await input.read(data, offset, length - offset, position + offset);
        if (!bytesRead) { return data.subarray(0, offset); }
        offset += bytesRead;
    }
    return data;
}

module.exports = { copyHandle, readFileBlock };
