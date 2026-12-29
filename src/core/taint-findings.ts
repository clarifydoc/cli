import type { SecurityIssue, TaintFacts } from "../types/analysis.js";
import { isSuppressed } from "./security-rules.js";

/**
 * The taint findings merged into a file's regex findings: one a suppression comment on the sink's line (or the line
 * before) silences is dropped, and the regex finding of the same kind on the same line it replaces is dropped too
 * (a silenced one must not come back as the regex finding); the rest replace the regex findings they cover.
 */
export function mergeTaint(raw: SecurityIssue[], sourceText: string, issues: SecurityIssue[], facts?: TaintFacts): SecurityIssue[] {
  // A sink the flow analysis found guarded has no flow finding, and its regex finding of that kind goes too. The match is
  // by (line, category): another sink of that category on the same line is covered as well.
  const guarded = facts?.guarded;
  if (facts) delete facts.guarded;
  if (guarded?.length) {
    const cleared = new Set(guarded.map((g) => `${g.line}\u0000${g.category}`));
    issues = issues.filter((i) => !cleared.has(`${i.line}\u0000${i.category}`));
  }
  if (raw.length === 0) return issues;
  const sourceLines = sourceText.split(/\r?\n/);
  const key = (i: SecurityIssue) => `${i.line}\u0000${i.category}`;
  const tainted = raw.filter((t) => !isSuppressed(t.category, sourceLines[t.line - 1] ?? "", sourceLines[t.line - 2] ?? ""));
  // Both a silenced finding's line and a kept one's drop the regex finding there.
  const replaced = new Set(raw.map(key));
  return [...issues.filter((i) => !replaced.has(key(i))), ...tainted];
}
