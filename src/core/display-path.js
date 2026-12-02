"use strict";

/*!
 * The bidi ranges in this module are derived from the Unicode Character Database.
 *
 * UNICODE LICENSE V3
 *
 * COPYRIGHT AND PERMISSION NOTICE
 *
 * Copyright © 1991-2026 Unicode, Inc.
 *
 * NOTICE TO USER: Carefully read the following legal agreement. BY
 * DOWNLOADING, INSTALLING, COPYING OR OTHERWISE USING DATA FILES, AND/OR
 * SOFTWARE, YOU UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE
 * TERMS AND CONDITIONS OF THIS AGREEMENT. IF YOU DO NOT AGREE, DO NOT
 * DOWNLOAD, INSTALL, COPY, DISTRIBUTE OR USE THE DATA FILES OR SOFTWARE.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a
 * copy of data files and any associated documentation (the "Data Files") or
 * software and any associated documentation (the "Software") to deal in the
 * Data Files or Software without restriction, including without limitation
 * the rights to use, copy, modify, merge, publish, distribute, and/or sell
 * copies of the Data Files or Software, and to permit persons to whom the
 * Data Files or Software are furnished to do so, provided that either (a)
 * this copyright and permission notice appear with all copies of the Data
 * Files or Software, or (b) this copyright and permission notice appear in
 * associated Documentation.
 *
 * THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
 * KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
 * MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF
 * THIRD PARTY RIGHTS.
 *
 * IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS NOTICE
 * BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL DAMAGES,
 * OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
 * WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
 * ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THE DATA
 * FILES OR SOFTWARE.
 *
 * Except as contained in this notice, the name of a copyright holder shall
 * not be used in advertising or otherwise to promote the sale, use or other
 * dealings in these Data Files or Software without prior written
 * authorization of the copyright holder.
 */

const HEXADECIMAL = 16;
const UNSAFE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;
const ESCAPE_PREFIX = /\\+(?=u\{[0-9a-f]+\}|[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}])/gu;
// Bidi_Class R, AL and AN, including reserved RTL ranges, from Unicode 17.0.0.
// https://www.unicode.org/Public/17.0.0/ucd/extracted/DerivedBidiClass.txt
// Bidi_Class is not an ECMAScript Unicode property escape.
const RTL = /[\u{590}\u{5BE}\u{5C0}\u{5C3}\u{5C6}\u{5C8}-\u{605}\u{608}\u{60B}\u{60D}\u{61B}-\u{64A}\u{660}-\u{669}\u{66B}-\u{66F}\u{671}-\u{6D5}\u{6DD}\u{6E5}-\u{6E6}\u{6EE}-\u{6EF}\u{6FA}-\u{710}\u{712}-\u{72F}\u{74B}-\u{7A5}\u{7B1}-\u{7EA}\u{7F4}-\u{7F5}\u{7FA}-\u{7FC}\u{7FE}-\u{815}\u{81A}\u{824}\u{828}\u{82E}-\u{858}\u{85C}-\u{896}\u{8A0}-\u{8C9}\u{8E2}\u{200F}\u{FB1D}\u{FB1F}-\u{FB28}\u{FB2A}-\u{FBC2}\u{FBD3}-\u{FD3D}\u{FD50}-\u{FD8F}\u{FD92}-\u{FDC7}\u{FDF0}-\u{FDFC}\u{FE70}-\u{FEFE}\u{10800}-\u{1091E}\u{10920}-\u{10A00}\u{10A04}\u{10A07}-\u{10A0B}\u{10A10}-\u{10A37}\u{10A3B}-\u{10A3E}\u{10A40}-\u{10AE4}\u{10AE7}-\u{10B38}\u{10B40}-\u{10D23}\u{10D28}-\u{10D68}\u{10D6F}-\u{10EAA}\u{10EAD}-\u{10ECF}\u{10ED9}-\u{10EF9}\u{10F00}-\u{10F45}\u{10F51}-\u{10F81}\u{10F86}-\u{10FFF}\u{1E800}-\u{1E8CF}\u{1E8D7}-\u{1E943}\u{1E94B}-\u{1EEEF}\u{1EEF2}-\u{1EFFF}]/u;
const FIRST_STRONG_ISOLATE = "\u2068";
const POP_DIRECTIONAL_ISOLATE = "\u2069";

function escapeControl(character) {
    return `\\u{${character.codePointAt(0).toString(HEXADECIMAL)}}`;
}

function visibleText(value) {
    // Double backslashes only where they could be mistaken for escape syntax.
    return String(value).replace(ESCAPE_PREFIX, (slashes) => slashes + slashes).replace(UNSAFE, escapeControl);
}

function displayPath(value) {
    const text = visibleText(value);
    return RTL.test(text) ? FIRST_STRONG_ISOLATE + text + POP_DIRECTIONAL_ISOLATE : text;
}

module.exports = { displayPath, visibleText, FIRST_STRONG_ISOLATE, POP_DIRECTIONAL_ISOLATE };
