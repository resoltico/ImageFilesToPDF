"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { outputNameForSeparate, collisionPath } = require("../../../src/core/naming.js");
const { utf8Length } = require("../../../src/core/utf8.js");

test("ordinary separate names stay readable without a timestamp", () => {
    assert.equal(outputNameForSeparate({ originalName: "holiday photo.jpg" }), "holiday photo.pdf");
});

test("UTF-8 filename bounds leave room for the PDF extension and collision suffixes", () => {
    for (const character of ["x", "é", "日", "📁"]) {
        const name = outputNameForSeparate({ originalName: `${character.repeat(300)}.JPG` });
        assert.ok(utf8Length(collisionPath(name, 9999)) <= 255);
        assert.ok(name.startsWith(character.repeat(2)));
        assert.ok(!name.includes("�"));
        assert.ok(name.endsWith(".pdf"));
    }
});

test("truncated stems are sanitized again and retain their nonempty fallback", () => {
    const name = outputNameForSeparate({ originalName: `${"a".repeat(245)}._x.jpg` });
    assert.equal(name, `${"a".repeat(245)}.pdf`);
    assert.equal(outputNameForSeparate({ originalName: `${".".repeat(300)}.jpg` }), "image.pdf");
});

test("a long accent or emoji sequence is kept whole or omitted", () => {
    const accent = "e\u0301";
    assert.equal(outputNameForSeparate({ originalName: `${"a".repeat(244)}${accent}.png` }), `${"a".repeat(244)}.pdf`);
    assert.equal(outputNameForSeparate({ originalName: `${"a".repeat(243)}${accent}.png` }), `${"a".repeat(243)}${accent}.pdf`);
    const emoji = "👩‍🔬";
    assert.equal(outputNameForSeparate({ originalName: `${"a".repeat(244)}${emoji}.png` }), `${"a".repeat(244)}.pdf`);
    assert.equal(outputNameForSeparate({ originalName: `e${"\u0301".repeat(130)}.png` }), "image.pdf");
});

test("numbered exact names spend the filename budget on the extension and the whole suffix", () => {
    const directory = `C:/${"parent".repeat(45)}/`;
    const original = `${"a".repeat(251)}.PDF`;
    assert.equal(collisionPath(directory + original, 1), directory + original);
    assert.equal(collisionPath(directory + original, 2), `${directory}${"a".repeat(249)} 2.PDF`);
    assert.equal(collisionPath(directory + original, 10), `${directory}${"a".repeat(248)} 10.PDF`);
    const accent = "e\u0301";
    assert.equal(collisionPath(`/out/${"a".repeat(248)}${accent}.pdf`, 2), `/out/${"a".repeat(248)} 2.pdf`);
    assert.equal(collisionPath(`e${"\u0301".repeat(125)}.pdf`, 2), "image 2.pdf");
});
