"use strict";

const { PROJECT_URL: README } = require("./product.js");
const INSTALL_OVERVIEW = `${README}#installing-the-tools`;
const INSTALL_GUIDES = Object.freeze({
    darwin: `${README}#macos`,
    linux: `${README}#linux`,
    win32: `${README}#windows`
});

function installGuide(platform) {
    return Object.hasOwn(INSTALL_GUIDES, platform) ? INSTALL_GUIDES[platform] : INSTALL_OVERVIEW;
}

module.exports = { INSTALL_GUIDES, INSTALL_OVERVIEW, installGuide };
