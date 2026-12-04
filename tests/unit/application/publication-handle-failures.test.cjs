"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { publishPdf } = require("../../../src/application/publish.js");
const { IssueError } = require("../../../src/core/errors.js");
const { fixture, staged, target } = require("../ports/publication-fixture.cjs");

for (const scope of ["destination", "Downloads"]) {
    test(`a compound ${scope} copy failure keeps the original and the close diagnosis`, async () => {
        const { job, app } = fixture();
        const primary = { code: "fault", stage: "publication", message: "Copy work fault." };
        const close = { code: "cleanup", stage: "cleanup", message: "Copy close failed." };
        job.operations.copyBeside = () => Promise.reject(new IssueError(primary.message, { issues: [primary, close] }));
        const { link } = job.publication;
        job.publication.link = (from, to) => {
            if (to === target) { return { state: scope === "destination" ? "cross-device" : "denied" }; }
            if (scope === "Downloads") { return { state: "cross-device" }; }
            return link(from, to);
        };
        await assert.rejects(() => publishPdf(job, staged, target), (error) => {
            const expected = scope === "destination" ? "/Downloads/result.pdf" : staged;
            assert.equal(error.recovery, expected);
            assert.ok(app.files.has(expected));
            const faults = error.issues.filter(({ code }) => code === "fault");
            assert.equal(faults.length, 1);
            assert.equal(faults[0].diagnostic.message, primary.message);
            assert.deepEqual(error.issues.filter(({ code }) => code === "cleanup"), [close]);
            return true;
        });
        assert.ok(!app.files.has(target));
    });
}

test("an unverified original keeps the compound failure details and offers no recovery", async () => {
    const primary = { code: "operation", stage: "publication", message: "Input changed." };
    const cleanup = { code: "cleanup", stage: "cleanup", message: "Input close failed." };
    for (const previous of [[primary], [primary, cleanup]]) {
        const { job, app } = fixture();
        job.publication.link = () => ({ state: "cross-device" });
        job.operations.copyBeside = () => {
            app.files.delete(staged);
            return Promise.reject(new IssueError("Input changed.", { issues: previous }));
        };
        await assert.rejects(() => publishPdf(job, staged, target), (error) => {
            assert.equal(error.recovery, null);
            assert.equal(error.issues[0].code, "fault");
            assert.deepEqual(error.issues.slice(1), previous.length === 2 ? previous : []);
            return true;
        });
    }
});
