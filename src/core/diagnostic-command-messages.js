"use strict";

const DIAGNOSTIC_COMMAND_MESSAGES = {
    cliChooseCommand: "Choose convert, plan, doctor or machine.",
    cliMachineSyntax: "Use {machineLine} or {command} machine schema <request|result|settings|doctor>.",
    cliSettingHelp: "  {flag} {values} (default {defaultValue}){hint}",
    settingsFileEnvelope: "Wrap the page settings in a settings object alongside a schemaVersion of {version}.",
    settingsFileVersion: "Use settings file schema version {version}.",
    settingsFileField: "Unknown settings file field {field}.",
    cliOptionalSettingHelp: "  {flag} {values}{hint}",
    doctorCheck: "{id}: {status}. {remedy}",
    doctorToolRemedy: "Check the selected tool and the installation guide.",
    doctorWindowsPlatformRemedy: "Check that the Windows PowerShell helper can start and protect tool processes. See the Windows installation guide.",
    doctorScratchRemedy: "Check permissions and free space in the system temporary directory.",
    doctorScratchRetainedRemedy: "A probe may still be writing. Leave its private temporary directory in place until the process settles.",
    doctorSettingsRemedy: "Check the settings file against the settings schema.",
    doctorDestinationRemedy: "Check that the destination directory exists and is readable.",
    doctorCicpRemedy: "Use a libvips build with PNG cICP support.",
    doctorSyntaxRemedy: "Run image-files-to-pdf --help for diagnostic options.",
    doctorRuntimeRemedy: "Check the Node.js runtime and native platform prerequisites."
};

module.exports = { DIAGNOSTIC_COMMAND_MESSAGES };
