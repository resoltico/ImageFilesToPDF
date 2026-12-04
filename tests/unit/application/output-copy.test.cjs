"use strict";
const { inspectModule } = require("../ports/inspect-module.cjs");

/*
 * Copying the PDF into the output folder, which happens when it cannot be
 * linked there from the workspace.
 *
 * It goes into a place this run made rather than a name this run found: mkdir
 * either creates the directory or fails, and it fails for anything already at
 * that name. So what is inside it is this attempt's, which is what makes
 * copying into it and clearing it away afterwards safe.
 */

const assert = require("node:assert/strict");
const test = require("node:test");
const { publishPdf } = require("../../../src/application/publish.js");
const { copyBeside } = inspectModule(require.resolve("../../../src/application/destination.js"), ["copyBeside"]);
const { createConversionFixture } = require("../ports/fake-conversion.cjs");
const { makeJob } = require("../ports/fake-job.cjs");

const AREA = {
    directory: "/a/.ImageFilesToPDF-test",
    file: "/a/.ImageFilesToPDF-test/ready.pdf"
};

test("a place that cannot be made is not one this run may clear away", async () => {
    // Anything at all at that name -- a file, a folder, a link, a named pipe
    // -- and mkdir fails. Opening a name instead accepted a link pointing at
    // something that is not a regular file, and the run went on to record a
    // name it did not own.
    for (const settings of [
        { files: ["/a/p.pdf", AREA.directory] },
        { files: ["/a/p.pdf"], directories: [AREA.directory] },
        { files: ["/a/p.pdf"], danglingLinks: [AREA.directory] }
    ]) {
        const host = createConversionFixture(settings);
        const outcome = await copyBeside(makeJob(host), { staged: "/a/p.pdf", expected: 1024 }, AREA);

        assert.equal(outcome.area, null, "nothing of it is this run's");
        assert.match(outcome.error.diagnostic.message, /File exists/u);
        assert.match(
            outcome.error.message,
            /making a place for the PDF in the output folder/u,
            "and which step it was"
        );
        assert.equal(
            host.events.filter(([event]) => event === "copyBeside").length,
            0,
            "and nothing was written into it"
        );
    }
});

test("a copy that failed still made the place it was going into", async () => {
    // cp leaves the destination in place after an error and can fail after
    // writing part of the file or all of it. The place was made before it
    // ran, so it is this attempt's to clear away either way.
    const host = createConversionFixture({
        files: ["/a/p.pdf"],
        faults: { copyBeside: new Error("No space left on device.") }
    });
    const outcome = await copyBeside(makeJob(host), { staged: "/a/p.pdf", expected: 1024 }, AREA);

    assert.equal(outcome.area, AREA);
    assert.match(outcome.error.diagnostic.message, /no space left/iu);
});

test("a copy is checked against the size it should have", async () => {
    const host = createConversionFixture({
        files: ["/a/p.pdf"]
    });
    const {facts} = host.publication;
    host.publication.facts=(path)=>path===AREA.file?{identity:"16777232:5",size:7}:facts(path);
    const outcome = await copyBeside(makeJob(host), { staged: "/a/p.pdf", expected: 1024 }, AREA);

    assert.equal(outcome.area, AREA, "and it is still this run's to clear away");
    assert.match(outcome.error.message, /7 bytes where 1,024 were expected/u);
});

test("a source that could not be measured is never copied successfully", async () => {
    const host = createConversionFixture({ files: ["/a/p.pdf"] });
    const outcome = await copyBeside(makeJob(host), { staged: "/a/p.pdf", expected: -1 }, AREA);

    assert.match(outcome.error.message, /-1 were expected/u);
});

test("neither file being measurable is not a match", async () => {
    // Two unknown sizes are equal to each other. Without the explicit check
    // for an unknown expectation, a copy nobody could measure would pass.
    const host = createConversionFixture({
        files: ["/a/p.pdf"]
    });
    host.publication.facts=()=>({identity:"",size:-1});
    const outcome = await copyBeside(makeJob(host), { staged: "/a/p.pdf", expected: -1 }, AREA);

    assert.equal(outcome.error.message, "the staged file is -1 bytes where -1 were expected");
});

test("a truncated copy never wears the finished PDF's name", async () => {
    const host = createConversionFixture({
        files: ["/a/p.pdf"]
    });

    const {facts} = host.publication;
    host.publication.facts=(path)=>path.includes(".ImageFilesToPDF")?{identity:"16777232:5",size:7}:facts(path);
    host.publication.link = () => ({ state: "unsupported" });
    const job = makeJob(host);
    job.artifacts.set("/a/p.pdf",{path:"/a/p.pdf",state:"validated",verified:{...job.publication.facts("/a/p.pdf")}});
    await assert.rejects(
        () => publishPdf(job, "/a/p.pdf", "/a/out.pdf"),
        /7 bytes where 1,024 were expected/u
    );
    assert.ok(!host.files.has("/a/out.pdf"), "and nothing is at the output name");
    assert.deepEqual(
        [...host.files.keys()].filter((file) => file.includes(".ImageFilesToPDF")),
        [],
        "and the place it was copied into is gone"
    );
});

test("a faulted facts reader retains destination-area ownership and the original exception",async ()=>{
    const host=createConversionFixture({files:["/a/p.pdf"]});host.publication.facts=()=>{throw new TypeError("facts failed");};
    const outcome=await copyBeside(makeJob(host), { staged: "/a/p.pdf", expected: 1024 }, AREA);
    assert.equal(outcome.area,AREA);assert.ok(outcome.error instanceof TypeError);
});

test("an unmeasured or empty original never matches, even a copy that reports the same", async () => {
    for (const expected of [-1, 0]) {
        const host = createConversionFixture({ files: ["/a/p.pdf"] });
        host.publication.facts = () => ({ identity: "16777232:9", size: expected });
        const outcome = await copyBeside(makeJob(host), { staged: "/a/p.pdf", expected }, AREA);
        assert.equal(outcome.error.message, `the staged file is ${expected} bytes where ${expected} were expected`);
    }
});

test("a finished copy reports its own facts and no error", async () => {
    const host = createConversionFixture({ files: ["/a/p.pdf"] });
    const result = await copyBeside(makeJob(host), { staged: "/a/p.pdf", expected: 1024 }, AREA);
    assert.deepEqual(result, { area: AREA, identity: host.files.get(AREA.file).identity, size: 1024 });
});

test("the staged path must match the identity and size checked on the copy handle", async () => {
    for (const change of [{ identity: "substitute" }, { size: 1023 }]) {
        const host = createConversionFixture({ files: ["/a/p.pdf"] });
        const area = { directory: AREA.directory, file: AREA.file };
        const copy = host.operations.copyBeside;
        host.operations.copyBeside = (source, destination) => {
            const held = copy(source, destination);
            return { ...held, ...change };
        };
        const result = await copyBeside(makeJob(host), { staged: "/a/p.pdf", expected: 1024 }, area);
        assert.match(result.error.message, /ownership could not be verified/u);
        assert.equal(result.area, area);
        assert.equal(area.fileIdentity, change.identity ?? host.files.get(area.file).identity);
    }
});
