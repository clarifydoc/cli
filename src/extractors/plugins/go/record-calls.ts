import type { CallInfo } from "../../../types/analysis.js";
import { recordPatternCalls, type PatternCallName } from "../shared/antlr-calls.js";

/**
 * The call rows of a Go function or of the file's top level, from the names a reader found: Go's keywords are
 * case-sensitive, so a call spelled like another language's keyword (`With(opts)`, `Not(x)`) is a call. Shared by the
 * tree-sitter and ANTLR readers.
 */
export function recordGoCalls(found: PatternCallName[]): CallInfo[] {
  return recordPatternCalls(found, undefined, false, true);
}
