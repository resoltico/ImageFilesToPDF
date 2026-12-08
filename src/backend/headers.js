"use strict";
const { INSPECTION_BATCH_SIZE } = require("../core/limits.js");
const { OPTIONAL_FIELDS } = require("./metadata.js");
const { SOURCE_VIPS_ENV } = require("./commands.js");
const HEADER_BUDGET_MS = 60000;
const SOURCE_HEADER_OPTIONS = { readOnly: true, env: SOURCE_VIPS_ENV, timeoutMs: HEADER_BUDGET_MS };

function buildHeaderArgv(tool, paths) { return [tool, "-a", ...paths]; }

function buildFieldsArgv(tool, fields, paths) { return [tool, ...fields.flatMap((field) => ["-f", field]), ...paths]; }

/** Control characters in filenames require an isolated, unprefixed header response. */
function headerGroups(tool, paths, fits) {
    const within = (group) => fits(buildHeaderArgv(tool, group)) &&
        OPTIONAL_FIELDS.every((field) => fits(buildFieldsArgv(tool, [field], group)));
    const groups = [];
    let group = [];
    for (const path of paths) {
        if (!within([path])) { throw new Error("An image header argument exceeds the command budget."); }
        if (/[\r\n]/u.test(path)) {
            if (group.length > 0) { groups.push(group); group = []; }
            groups.push([path]);
        } else {
            // Each path fits alone (checked above), so an empty group never closes.
            if (group.length === INSPECTION_BATCH_SIZE || !within([...group, path])) { groups.push(group); group = []; }
            group.push(path);
        }
    }
    if (group.length > 0) { groups.push(group); }
    return groups;
}

module.exports = { buildFieldsArgv, buildHeaderArgv, headerGroups, SOURCE_HEADER_OPTIONS };
