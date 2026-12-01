import type { LanguagePluginManifest } from "../../../types/language-plugin.js";
import { resolveCopybook } from "./resolve.js";

/**
 * Static tier of this plugin — the cheap pure data the registry aggregates EAGERLY. The heavy body (meta.ts and
 * everything it imports) is loaded lazily; this module must stay a leaf: types and the copybook resolver only.
 */
export const cobolManifest: LanguagePluginManifest = {
  language: "cobol",
  // The mainframe family (COBOL, and later JCL and BMS): a program is started by name from any of them.
  family: "mainframe",
  parsing: "regex",
  // Programs (`.cbl`, `.cob`), copybooks (`.cpy`) and DCLGEN members (`.dcl`: a table declaration and its host structure), in any case (`MATCH.CBL`, `KIT.CPY`).
  extensions: [".cbl", ".cob", ".cpy", ".dcl"],
  // `PERFORM CHECK-KIT` and `CALL WS-PROG` ignore case: `perform-a` is `PERFORM-A`.
  caseInsensitiveNames: true,
  // `COPY KIT.` puts the copybook's text in the program: its paragraphs are the program's, and the program's the book's.
  importsShareScope: true,
  textualInclude: true,
  // `SEND MAP('PITCH') MAPSET('SQUAD')` starts the BMS map exported as `SQUAD/PITCH`.
  entryQualifierJoin: "/",
  // A copybook is named by its stem, in any case, with or without its extension (`COPY KIT`, `COPY 'KIT.CPY'`).
  importsNameDeclarations: true,
  resolveImport: (importingFile, source, _specifier, ctx) => resolveCopybook(importingFile, source, ctx.files),
};
