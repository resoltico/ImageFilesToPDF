"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const tool = (name, args) => execFileSync(name, args, { stdio: ["ignore", "pipe", "pipe"] });
const makeRequest = (inputs, destination, options) => ({ schemaVersion: 2, contract: "image-files-to-pdf/request/destination", inputs, destination, ...options });

function verifyExplicitHidden({ json, verifyPdf, root, hiddenFile, hiddenFolder, inside, skipped }, { exact, front }) {
    const chosen = json("convert", makeRequest([root, hiddenFile, hiddenFolder], exact("explicit-hidden"),
        { recursive: true, allowPartial: true }), 1);
    assert.deepEqual(chosen.documents[0].sources, [inside, hiddenFile]);
    verifyPdf(chosen.documents[0].output, 2);
    assert.deepEqual(chosen.skipped, skipped);
    assert.deepEqual(fs.readFileSync(hiddenFile), fs.readFileSync(front));
    assert.deepEqual(fs.readFileSync(inside), fs.readFileSync(front));
}

function hiddenSelection({ json, workspace, verifyPdf }, { front, exact }) {
    const root = path.join(workspace, "hidden-selection");
    const hiddenFile = path.join(root, "secret.jpg");
    const hiddenFolder = path.join(root, "hidden-folder");
    const inside = path.join(hiddenFolder, "inside.jpg");
    fs.mkdirSync(hiddenFolder, { recursive: true });
    fs.copyFileSync(front, hiddenFile);
    fs.copyFileSync(front, inside);
    const markHidden = process.platform === "win32" ? (name) => tool("attrib.exe", ["+h", name])
        : (name) => tool("chflags", ["hidden", name]);
    if (process.platform === "linux") { return; }
    for (const entry of [hiddenFile, hiddenFolder]) { markHidden(entry); }

    const target = exact("all-hidden");
    const request = makeRequest([root], target, { recursive: true });
    const skipped = [hiddenFolder, hiddenFile].map((name) => ({ path: name, code: "hidden" }));
    for (const operation of ["plan", "convert"]) {
        const receipt = json(operation, request, 1);
        assert.deepEqual(receipt.skipped, skipped);
        assert.deepEqual(receipt.rejected.map(({ code }) => code), ["empty-folder"]);
        assert.ok(receipt.issues.some(({ code }) => code === "no-images"));
        assert.ok(!fs.existsSync(target.path));
    }
    verifyExplicitHidden({ json, verifyPdf, root, hiddenFile, hiddenFolder, inside, skipped }, { exact, front });
    process.stdout.write("Native hidden files and directories were skipped in scans and accepted when explicit.\n");
}

function exactFilename({ json, acceptRequest }, { front, converted }) {
    const before = fs.readdirSync(converted);
    const source = fs.readFileSync(front);
    const valid = ["Annex photo.PdF", pathToFileURL(path.join(converted, "encoded.pdf")).href.replace(".pdf", "%2Epdf")];
    if (process.platform !== "win32") { valid.push("backslash\\.pdf"); }
    for (const name of valid) {
        const request = makeRequest([front], { kind: "file", path: name });
        assert.ok(acceptRequest(request), JSON.stringify(acceptRequest.errors));
        assert.equal(json("plan", request, 0).state, "complete");
    }
    const invalid = ["bad.txt", ".pdf", "name.pdf/", "name.pdf.bak", "file:///bad%XX.pdf", "https://example.test/a.pdf"];
    if (process.platform === "win32") { invalid.push("backslash\\.pdf"); }
    for (const name of invalid) {
        const request = makeRequest([front], { kind: "file", path: name });
        for (const operation of ["plan", "convert"]) {
            const receipt = json(operation, request, 2);
            assert.ok(receipt.issues.some(({ code }) => ["destination-path", "destination-filename"].includes(code)));
            assert.deepEqual(receipt.duplicates, []);
            assert.deepEqual(receipt.skipped, []);
            assert.deepEqual(receipt.rejected, []);
            assert.equal(operation === "convert" ? receipt.settings : receipt.plan, null);
        }
    }
    assert.deepEqual(fs.readdirSync(converted), before);
    assert.deepEqual(fs.readFileSync(front), source);
}

module.exports = { hiddenSelection, exactFilename };
