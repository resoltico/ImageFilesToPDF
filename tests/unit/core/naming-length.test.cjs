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
