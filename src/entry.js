"use strict";
const { launchFinder } = require("./finder/launch.js");

// eslint-disable-next-line no-unused-vars -- The public Shortcuts bridge supplies both arguments.
function run(input, parameters) { launchFinder(input); }

module.exports = { run };
