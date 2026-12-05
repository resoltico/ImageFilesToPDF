"use strict";
const { displayPath } = require("./display-path.js");

const DEFAULT_LOCALE = "en-US";

function renderingLocale(locale = DEFAULT_LOCALE) {
    try {
        const requested = new Intl.Locale(locale);
        return requested.language === "en" && Intl.NumberFormat.supportedLocalesOf([requested.baseName]).length > 0
            ? requested.baseName : DEFAULT_LOCALE;
    } catch { return DEFAULT_LOCALE; }
}

function renderTemplate(template, params, value = (name) => params[name]) {
    return template.replace(/\{(?<name>\w+)\}/gu, (token, name) => String(value(name)));
}

function catalog(messages) {
    function messageTemplate(id, params = {}, locale = DEFAULT_LOCALE) {
        const entry = messages[id];
        return typeof entry === "string" ? entry : entry[new Intl.PluralRules(renderingLocale(locale)).select(params.count)] ?? entry.other;
    }

    const PATH_PARAMS = new Set(["path", "directory", "admitted"]);

    function message(id, params = {}, renderPath = displayPath, locale = DEFAULT_LOCALE) {
        const number = new Intl.NumberFormat(renderingLocale(locale));
        return renderTemplate(messageTemplate(id, params, locale), params, (name) => {
            if (PATH_PARAMS.has(name)) { return renderPath(params[name]); }
            return typeof params[name] === "number" ? number.format(params[name]) : params[name];
        });
    }

    function issueMessage(code, stage, id, params = {}) {
        return { code, stage, params, message: message(id, params), messageId: id };
    }

    function renderDiagnostic(diagnostic, renderPath = displayPath, locale = DEFAULT_LOCALE) {
        const { messageId, params, messageParams, reason } = diagnostic;
        return Object.hasOwn(messages, messageId)
            ? message(messageId, messageParams ?? params, renderPath, locale)
            : diagnostic.message ?? reason;
    }

    function issueMessages(issues, locale = DEFAULT_LOCALE) {
        return issues.map((issue) => renderDiagnostic(issue, displayPath, locale)).join("\n");
    }

    return { messageTemplate, message, issueMessage, renderDiagnostic, issueMessages };
}

module.exports = { DEFAULT_LOCALE, renderingLocale, renderTemplate, catalog };
