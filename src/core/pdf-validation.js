"use strict";

const { OperationError, commandOf } = require("./errors.js");
const { message } = require("./messages.js");

const INVALID_PDF = "invalid-pdf";

function invalidPdf(wording, params, cause) {
    return new OperationError(message(wording, params), { evidence: INVALID_PDF, params, cause,
        ...(cause ? { diagnostic: cause.diagnostic, command: commandOf(cause) } : {}) });
}

module.exports = { INVALID_PDF, invalidPdf };
