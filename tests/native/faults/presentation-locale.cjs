"use strict";

// Windows Node obtains its default locale from Windows regional settings.
// Supply that default for this child only, without modifying the runner's settings.
const { NumberFormat } = Intl;
Intl.NumberFormat = class extends NumberFormat {
    constructor(locale, options) {
        super(locale === undefined ? process.env.IFTP_TEST_PRESENTATION_LOCALE : locale, options);
    }
};
