import type { RegexLangSpec } from "../shared/regex-base.js";
import { bmsFunctions, bmsScreens } from "./read.js";

/**
 * BMS regex spec. A mapset file is assembler macros, not code: `read.ts` reads the normalized text and the spec's
 * hooks hand its answers on — each map as a function (the name a COBOL `SEND MAP` reaches) and as a screen whose
 * components are the map's fields. No calls, no imports: a map is reached, it reaches nothing.
 */
export const bmsSpec: RegexLangSpec = {
  language: "bms",
  extensions: [".bms"],
  lineCommentPrefixes: [],
  functionPatterns: [],
  classPatterns: [],
  importPatterns: [],
  extractImports: () => [],
  postProcessFunctions: (lines) => bmsFunctions(lines),
  extractScreens: (lines, filePath) => bmsScreens(lines, filePath),
};
