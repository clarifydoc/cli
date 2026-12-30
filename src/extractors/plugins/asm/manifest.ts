import type { LanguagePluginManifest } from "../../../types/language-plugin.js";
import { SEMICOLON_DOCS } from "../../shared/doc-comment-specs.js";
import { ASM_FRAGMENT_EXTENSIONS, includedAsmFragments, resolveAsmImport, resolveAsmInclude } from "./includes.js";

/**
 * Static tier of this plugin — the cheap pure data the registry aggregates EAGERLY. The heavy body (meta.ts and
 * everything it imports) is loaded lazily; this module must stay a leaf: types and the include resolver only.
 */
export const asmManifest: LanguagePluginManifest = {
  language: "asm",
  // C calls assembler procedures by name and is called back: one family, so a unique name links across the two.
  family: "cfam",
  parsing: "regex",
  extensions: [".asm"],
  docComments: SEMICOLON_DOCS,
  // `call KickOff` reaches `KICKOFF PROC`.
  caseInsensitiveNames: true,
  // `include club.inc` pastes the file in: what it defines is in scope by name.
  importsShareScope: true,
  // An `.inc` is as often PHP's or a make fragment's: read where an assembler file includes it.
  includedFragments: { extensions: ASM_FRAGMENT_EXTENSIONS, includes: includedAsmFragments, resolve: resolveAsmInclude, ownFilesOnly: true },
  resolveImport: resolveAsmImport,
};
