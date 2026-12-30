import type { LanguagePluginManifest } from "../../../types/language-plugin.js";

/**
 * Static tier of this plugin — the cheap pure data the registry aggregates EAGERLY. The heavy body (meta.ts and
 * everything it imports) is loaded lazily; this module must stay a leaf: types only.
 *
 * No `family`: a dialog is no function of the C program, and a C call of the same name never reaches it.
 */
export const winresManifest: LanguagePluginManifest = {
  language: "winres",
  parsing: "regex",
  extensions: [".rc", ".dlg", ".rc2"],
  // The resource compiler folds the names of resources.
  caseInsensitiveNames: true,
  // A dialog is reached by the call that opens it, never imported.
  importTarget: false,
};
