import type { LanguagePluginManifest } from "../../../types/language-plugin.js";

/**
 * Static tier of this plugin — the cheap pure data the registry aggregates EAGERLY. The heavy body (meta.ts and
 * everything it imports) is loaded lazily; this module must stay a leaf: types only.
 */
export const bmsManifest: LanguagePluginManifest = {
  language: "bms",
  // The mainframe family: a COBOL `SEND MAP` finds the map by name, as `CALL` finds a program (`CallInfo.entry`).
  family: "mainframe",
  parsing: "regex",
  extensions: [".bms"],
  // Assembler names are upper case, and COBOL spells them in any case.
  caseInsensitiveNames: true,
  // A map is reached by a program's `SEND MAP`, never imported.
  importTarget: false,
};
