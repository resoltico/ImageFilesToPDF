"use strict";

const PAGE_LAYOUT_MESSAGES = {
    settingLegal: "Legal",
    settingCustomPaper: "Custom",
    settingCustomWidth: "Custom paper width",
    settingCustomHeight: "Custom paper height",
    settingFitMode: "Image placement",
    settingFit: "Fit (allow enlargement)",
    settingFitWithoutEnlargement: "Fit (no enlargement)",
    settingActualSize: "Actual size",
    settingFillCrop: "Fill crop",
    settingPhysicalPpi: "Actual size density",
    settingsCustomPair: "Supply both custom paper dimensions together.",
    settingsRequiredForChoice: "{subject} is required for {choice}.",
    settingsOnlyForChoice: "{subject} is only available for {choice}.",
    settingsDecimal: "{subject} must be from {minimum} to {maximum} {unit} with at most three decimal places. Use a dot (.), as in 127.125.",
    settingsDecimalHint: "{range}. Use a dot (.), as in 127.125.",
    settingsDecimalPrompt: "{subject}: {hint}",
    actualSizeDoesNotFit: "The image at the requested actual size does not fit inside the page margins. Change the density, paper or placement.",
    rasterBudgetNotice: "Sampling is limited by the 100 megapixel raster budget for {count} pages.",
    unsupportedHeifHdr: "This HEIF or AVIF image declares HDR that cannot be converted reliably. Re-export it as an SDR sRGB PNG.",
    conflictingHeifColor: "The primary HEIF or AVIF image has unresolved color declarations. Re-export it as an SDR sRGB PNG."
};

module.exports = { PAGE_LAYOUT_MESSAGES };
