"use strict";

const { utf8Length } = require("../core/utf8.js");

const FRAME_BYTES = 1048576;
const MULTIBYTE = /[^\p{ASCII}]/gu;

function fitsFrame(line) {
    // ASCII contributes one byte per unit. Count only the extra bytes.
    let bytes = line.length;
    for (const [character] of line.matchAll(MULTIBYTE)) {
        bytes += utf8Length(character) - character.length;
    }
    return bytes <= FRAME_BYTES;
}

module.exports = { FRAME_BYTES, fitsFrame };
