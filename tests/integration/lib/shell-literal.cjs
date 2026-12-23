"use strict";

function shellLiteral(value) { return `'${value.replaceAll("'", "'\\''")}'`; }

module.exports = { shellLiteral };
