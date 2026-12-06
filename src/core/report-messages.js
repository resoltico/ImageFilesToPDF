"use strict";

const REPORT_MESSAGES = Object.freeze({
    destinationFolderExists: "A folder already exists at {path}.",
    strictInputRefusalNoneAdmitted: "Correct the inputs so at least one image can be included.",
    reportHiddenSkips: Object.freeze({ one: "{count} hidden item skipped.", other: "{count} hidden items skipped." }),
    reportSourceToPdf: "{source} → {output}",
    reportDestinationRefused: "No PDF was created. {reason}",
    planDestination: "Destination"
});

module.exports = { REPORT_MESSAGES };
