import type { FunctionInfo } from "../../../types/analysis.js";
import type { RegexLangSpec } from "../shared/regex-base.js";
import { CONDITIONAL_JUMP, readAsm } from "./read.js";

/**
 * Assembler regex spec: MASM (with the cmacros and the VxD macros) and the plain NASM forms. `read.ts` reads the
 * procedures, calls, structures and includes from the whole file, since what a name is — a procedure, data, an external — is
 * stated far from where it is used; the spec hands its result on.
 */
export const asmSpec: RegexLangSpec = {
  language: "asm",
  extensions: [".asm"],
  lineCommentPrefixes: [";"],
  functionPatterns: [],
  classPatterns: [],
  extractClasses: (lines) => readAsm(lines).classes,
  importPatterns: [],
  // Every conditional jump and counted loop is a decision; `jmp` is none.
  complexity: { branches: CONDITIONAL_JUMP },
  extractImports: (lines) => readAsm(lines).imports,
  postProcessFunctions: (lines): FunctionInfo[] => readAsm(lines).functions,
};
