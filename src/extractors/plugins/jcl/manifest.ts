import type { LanguagePluginManifest } from "../../../types/language-plugin.js";
import { resolveProcedure } from "./resolve.js";

/**
 * Static tier of this plugin — the cheap pure data the registry aggregates EAGERLY. The heavy body (meta.ts and
 * everything it imports) is loaded lazily; this module must stay a leaf: types and the procedure resolver only.
 */
export const jclManifest: LanguagePluginManifest = {
  language: "jcl",
  // The mainframe family: a step starts a COBOL program by name (`CallInfo.entry`).
  family: "mainframe",
  parsing: "regex",
  // Jobs (`.jcl`) and procedure members (`.prc`), in any case (`TRANSFER.JCL`).
  extensions: [".jcl", ".prc"],
  // `PGM=kickoff` and `PGM=KICKOFF` start the same program.
  caseInsensitiveNames: true,
  // A procedure is looked up by its member name; it shares nothing with the caller's steps.
  importsNameDeclarations: true,
  resolveImport: (importingFile, source, _specifier, ctx) => resolveProcedure(importingFile, source, ctx.files),
};
