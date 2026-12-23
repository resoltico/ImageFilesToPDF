"use strict";

const { OperationError } = require("./errors.js");
const { message } = require("./messages.js");

const INVALID_PDF = "invalid-pdf";

function invalidPdf(wording, params, cause) {
    return new OperationError(message(wording, params), { evidence: INVALID_PDF, params, cause });
}

module.exports = { INVALID_PDF, invalidPdf };
