"use strict";
const { inspectModule } = require("../ports/inspect-module.cjs");
const test=require("node:test");
const assert=require("node:assert/strict");
const { selectionReason, selectionRefusal } = require("../../../src/core/selection-policy.js");
const { SELECTION_REASONS } = inspectModule(require.resolve("../../../src/core/selection-policy.js"), ["SELECTION_REASONS"]);
const {sourceIssues}=require("../../../src/core/source-policy.js");

test("core owns file-selection policy and its receipt codes",()=>{
    assert.equal(selectionReason("package","a.png",true),"package");
    assert.equal(selectionReason("link","a.png",true),"link");
    assert.equal(selectionReason("other","a.png",true),"special-file");
    assert.equal(selectionReason("directory","a.png",true),"folder");
    assert.equal(selectionReason("file","a.png",true),"");
    assert.equal(selectionReason("file","a.png",false),"not-a-file");
    assert.equal(selectionReason("file","a.gif",true),"unsupported-format");
    assert.deepEqual(selectionRefusal("/x/bad.gif","unsupported-format"),{path:"/x/bad.gif",name:"bad.gif",
        reason:"This file is not a supported format; use JPEG, PNG, HEIC, TIFF, WebP or AVIF.",
        messageId:"selectionUnsupportedFormat",messageParams:{formats:"JPEG, PNG, HEIC, TIFF, WebP or AVIF",name:"bad.gif"},code:"unsupported-format",stage:"selection"});
    assert.deepEqual(selectionRefusal("","remote-url","https://a/b.png"),{path:"",name:"https://a/b.png",
        reason:"Remote URLs are not supported; download the file first.",
        messageId:"selectionRemoteUrl",messageParams:{formats:"JPEG, PNG, HEIC, TIFF, WebP or AVIF",name:"https://a/b.png"},code:"remote-url",stage:"selection"});
    assert.throws(()=>selectionRefusal("/a","selection-refused"),/Unknown selection refusal code: selection-refused/u);
});

test("every selection refusal code reads as a full sentence",()=>{
    assert.deepEqual(Object.keys(SELECTION_REASONS),["folder","given-order-folder","unsupported-format","not-a-file","not-a-path","syntax",
        "wildcard-no-match","wildcard-folder",
        "invalid-path-characters","ambiguous-path","unrepresentable-name","remote-url","file-url-qualifier","not-a-folder",
        "package","link","special-file","unreadable","in-use","unexaminable","folder-changed","folder-too-large","empty-folder",
        "reserved-device-name","forbidden-character","trailing-dot-or-space","alternate-stream","network-path","device-namespace",
        "drive-relative","root-relative","name-too-long","ambiguous-colon-path"]);
    for(const code of Object.keys(SELECTION_REASONS)) { assert.match(selectionRefusal("/x",code).reason,/^[A-Z].*\.$/u,code); }
});

for(const format of ["JPEG","PNG","TIFF","HEIF","WebP"]) {
    test(`recognized raster family ${format} is accepted as one still`,()=>assert.deepEqual(sourceIssues({format,loader:"known",width:400,height:200,bands:3,orientation:1,pages:1,interpretation:"srgb",sampleFormat:"uchar"}),[]));
}

test("source inspection issues retain their domain code, stage and explanation",()=>{
    assert.deepEqual(sourceIssues({format:"SVG",pages:1}),[{code:"not-an-image",stage:"inspection",params:{formats:"JPEG, PNG, HEIC, TIFF, WebP or AVIF"},message:"This file's content is not a supported still image. Export it as JPEG, PNG, HEIC, TIFF, WebP or AVIF and try again.",messageId:"sourceUnsupportedContent"}]);
    assert.deepEqual(sourceIssues({format:"PNG",width:400,height:200,bands:3,orientation:1,pages:0}),[{code:"damaged",stage:"inspection",params:{},message:"This image is damaged or incomplete. Export a fresh copy as PNG or JPEG and try again.",messageId:"sourceDamaged"}]);
    assert.deepEqual(sourceIssues({format:"PNG",width:400,height:200,bands:3,orientation:1,pages:2}),[{code:"multiple-images",stage:"inspection",params:{pages:2},message:"This file contains 2 images; only single images are supported. Export one frame as PNG or JPEG and try again.",messageId:"sourceMultipleImages"}]);
});

test("proven absent and inaccessible paths are classified before extensions", () => {
    assert.equal(selectionReason("missing", "/missing-anything", false), "not-a-path");
    assert.equal(selectionReason("missing", "/missing.jpg", false), "not-a-path");
    assert.equal(selectionReason("unreadable", "/blocked.txt", false), "unreadable");
    assert.equal(selectionReason("unexaminable", "/unknown", false), "unexaminable");
    assert.equal(selectionReason("in-use", "/locked.gif", false), "in-use");
    assert.equal(selectionRefusal("/missing", "not-a-path").reason, "No file or folder exists at this path.");
});

test("path-specific refusals identify the offending component or fall back to the selected path", () => {
    for (const [code, messageId, sentence] of [
        ["wildcard-no-match", "wildcardNoMatch", "No visible entries matched /x/*.png."],
        ["not-a-folder", "selectionNotDirectory", "This path component is not a folder: /x/*.png."]
    ]) {
        const withoutComponent = selectionRefusal("/x/*.png", code);
        assert.equal(withoutComponent.messageId, messageId);
        assert.equal(withoutComponent.messageParams.path, "/x/*.png");
        assert.equal(withoutComponent.reason, sentence);
        assert.equal(selectionRefusal("/x/*.png", code, undefined, "/x").messageParams.path, "/x");
    }
    assert.equal(selectionRefusal("/x/con/photo.jpg", "reserved-device-name", undefined, "con").messageParams.path, "con");
});


test("classified skip details use the catalog's reason for each code", () => {
    const { describeOmissions } = require("../../../src/core/selection-policy.js");
    const { supportedFormatList } = require("../../../src/core/formats.js");
    const { message } = require("../../../src/core/messages.js");
    const skipped = [["link", "selectionLink"], ["package", "selectionPackage"],
        ["unsupported-format", "selectionUnsupportedFormat"], ["recursion-disabled", "skipRecursionDisabled"]];
    const detail = describeOmissions({ skipped: [{ path: "/selection/hidden", code: "hidden" },
        ...skipped.map(([code]) => ({ path: `/selection/${code}`, code }))] });
    assert.deepEqual(detail.split("\n"), ["1 hidden item skipped.", ...skipped.map(([code, wording]) =>
        `Skipped /selection/${code} — ${message(wording, { formats: supportedFormatList() })}`)]);
});
