"use strict";

const { conversionForm } = require("../../../src/finder/quick-action/conversion-form.js");
const { formSpec, defaultAnswers } = require("../../../src/finder/quick-action/settings-model.js");
const { basename, dirname } = require("../../../src/core/paths.js");
const { UserCanceled } = require("../../../src/core/errors.js");

function consentEditor({ path, reselect, stop, intended }, observations) {
    const exact = path ? { kind: "file", folder: dirname(path), filename: basename(path) } : null;
    const actions = [path ? "choose" : "submit", reselect, "submit"];
    const editor = conversionForm(null, () => ({
        show(unused, primary) {
            const action = actions.shift();
            const exists = $.NSFileManager.defaultManager.fileExistsAtPath(intended);
            observations.push({ action, primary, exists });
            if (action === "submit" && primary === "Create" && stop) { throw new UserCanceled(); }
            return { action, primary, answers: defaultAnswers(), modeChanged: false };
        },
        choose: () => ({ ...exact })
    }));
    return {
        settings: () => editor.present(null, formSpec()).settings,
        destination: editor.destination,
        preview: editor.preview
    };
}

module.exports = { consentEditor };
