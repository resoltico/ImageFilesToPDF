"use strict";

const { DEFAULT_LOCALE, message, renderingLocale } = require("./messages.js");
const MILLISECONDS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;

function formatDuration(milliseconds, locale = DEFAULT_LOCALE) {
    const total = Math.max(0, Math.round(Number(milliseconds) / MILLISECONDS_PER_SECOND));
    const minutes = Math.floor(total / SECONDS_PER_MINUTE);
    const count = total % SECONDS_PER_MINUTE;
    if (minutes === 0) { return message("countSeconds", { count }, undefined, locale); }
    const form = new Intl.PluralRules(renderingLocale(locale)).select(minutes);
    return message(form === "one" ? "durationMinutesOne" : "durationMinutesOther", { minutes, count }, undefined, locale);
}

function formatList(values, locale = DEFAULT_LOCALE) {
    return new Intl.ListFormat(renderingLocale(locale)).format(values);
}

module.exports = { formatDuration, formatList };
