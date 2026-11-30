import type { FunctionInfo } from "../../../types/analysis.js";
import type { RegexLangSpec } from "../shared/regex-base.js";
import { readCobol } from "./read.js";

/**
 * COBOL regex spec. The structure of a COBOL file is its sentences, not its lines, so `read.ts` reads the whole
 * normalized text as tokens and the spec's hooks hand its answers on: `PROGRAM-ID` is the one function pattern (it
 * makes the export), `postProcessFunctions` replaces the function list with the program, its sections and paragraphs
 * and their calls, and the imports (`COPY`) and `VALUE` strings come from the same read.
 */

/** `PROGRAM-ID. MATCH.`, `PROGRAM-ID. "MATCH" IS INITIAL PROGRAM.` (group 1: the name). */
const PROGRAM_ID = /^\s*PROGRAM-ID\s*\.\s*["']?([A-Za-z0-9][A-Za-z0-9_-]*)/i;

export const cobolSpec: RegexLangSpec = {
  language: "cobol",
  extensions: [".cbl", ".cob", ".cpy"],
  // Free-form comments only; a fixed-form `*` in column 7 is dropped by the preprocess.
  lineCommentPrefixes: ["*>"],
  functionPatterns: [{ pattern: PROGRAM_ID, isExported: () => true, rename: (written) => written.toUpperCase() }],
  classPatterns: [],
  importPatterns: [],
  extractImports: (lines) => readCobol(lines).imports,
  extractModuleValues: (lines) => readCobol(lines).values,
  extractAmbiguousModuleValues: (lines) => readCobol(lines).ambiguous,
  postProcessFunctions: (lines, _fns): FunctionInfo[] => readCobol(lines).functions,
  complexity: {
    branches: /\b(?:IF|ELSE|WHEN|UNTIL|VARYING|AT\s+END|INVALID\s+KEY|ON\s+(?:SIZE\s+)?(?:ERROR|EXCEPTION|OVERFLOW))\b/,
    logicalOps: /\b(?:AND|OR)\b/,
  },
};
