"use strict";

const { conversionForm } = require("../../../src/finder/quick-action/conversion-form.js");
const { formSpec, defaultAnswers } = require("../../../src/finder/quick-action/settings-model.js");
const { basename, dirname } = require("../../../src/core/paths.js");
const { besideSources } = require("../../../src/core/conversion-request.js");
const { UserCanceled } = require("../../../src/core/errors.js");

function consentEditor({ path, reselect, stop, intended }, observations) {
    const exact = path ? { kind: "file", folder: dirname(path), filename: basename(path) } : null;
    const actions = [path ? "choose" : "submit", reselect, "submit"];
    let selection = null;
    const editor = conversionForm(null, () => ({
        show(unused, primary) {
            selection = actions.shift();
            const action = selection === "automatic" ? "choose" : selection;
            const exists = $.NSFileManager.defaultManager.fileExistsAtPath(intended);
            observations.push({ action: selection, primary, exists });
            if (action === "submit" && primary === "Create" && stop) { throw new UserCanceled(); }
            return { action, primary, answers: defaultAnswers(), modeChanged: false };
        },
        choose: (settings) => selection === "automatic" ? besideSources(settings.mode) : { ...exact }
    }));
    return {
        settings: () => editor.present(null, formSpec()).settings,
        destination: editor.destination,
        preview: editor.preview
    };
}

module.exports = { consentEditor };
