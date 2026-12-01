import type { FunctionInfo } from "../../../types/analysis.js";
import type { RegexLangSpec } from "../shared/regex-base.js";
import { readJcl } from "./read.js";

/**
 * JCL regex spec. The preprocess (`source.ts`) leaves one statement per line; `read.ts` reads them: the steps are the
 * functions, `EXEC PGM=` an `entry` call, `EXEC PROC=` an import. There is no function pattern: nothing in JCL is
 * exported, a step is no program.
 */
export const jclSpec: RegexLangSpec = {
  language: "jcl",
  extensions: [".jcl", ".prc"],
  // `//` opens a statement, not a comment: the preprocess has already dropped the `//*` ones.
  lineCommentPrefixes: [],
  functionPatterns: [],
  classPatterns: [],
  importPatterns: [],
  extractImports: (lines) => readJcl(lines).imports,
  postProcessFunctions: (lines, _fns): FunctionInfo[] => readJcl(lines).functions,
};
