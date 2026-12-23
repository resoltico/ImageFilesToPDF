"use strict";

const { conversionForm } = require("../../../src/finder/quick-action/conversion-form.js");
const { formSpec, defaultAnswers } = require("../../../src/finder/quick-action/settings-model.js");
const { basename, dirname } = require("../../../src/core/paths.js");
const { besideSources } = require("../../../src/core/conversion-request.js");
const { UserCanceled } = require("../../../src/core/errors.js");

function consentEditor({ path, reselect, stop, intended }, observations) {
    const exact = path ? { kind: "file", folder: dirname(path), filename: basename(path) } : null;
    const actions = [path ? "choose" : "submit", reselect, "submit"];
    const answers = defaultAnswers();
    let selection = null;
    const editor = conversionForm(null, () => ({
        show(unused, primary, onEdit) {
            selection = actions.shift();
            const action = { automatic: "choose", margin: "submit" }[selection] ?? selection;
            const edited = selection === "margin";
            if (edited) { answers.marginPercent = "5"; }
            const visible = edited ? onEdit(answers, false, true).label : primary;
            const exists = $.NSFileManager.defaultManager.fileExistsAtPath(intended);
            observations.push({ action: selection, primary: visible, exists });
            if (action === "submit" && visible === "Create" && stop) { throw new UserCanceled(); }
            return { action, primary: visible, answers: { ...answers }, modeChanged: false, edited };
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
