import type { FileAnalysis, FunctionInfo, SystemCallUse } from "../types/analysis.js";

/**
 * The services of the operating system each function asks for (`CallInfo.systemCall`): one row per function and service,
 * with every line that asks. No declaration of the project answers such a call, so it makes no link; these rows are what
 * the summary keeps of it. Vendored files state no facts, so they have none. `qualifyNestedSymbols` spells `symbol` as the function's links do.
 */
export function collectSystemCalls(analyses: readonly FileAnalysis[], vendored: ReadonlySet<string>): SystemCallUse[] {
  const out: SystemCallUse[] = [];
  const collect = (file: string, symbol: string, fn: FunctionInfo): void => {
    const linesOf = new Map<string, Set<number>>();
    for (const call of fn.calls) {
      if (!call.systemCall) continue;
      const lines = linesOf.get(call.name);
      if (lines) lines.add(call.line);
      else linesOf.set(call.name, new Set([call.line]));
    }
    for (const [name, lines] of linesOf) out.push({ file, symbol, symbolLine: fn.line, name, lines: [...lines].sort((a, b) => a - b) });
  };
  for (const a of analyses) {
    if (vendored.has(a.filePath)) continue;
    for (const fn of a.functions) collect(a.filePath, fn.name, fn);
    for (const cls of a.classes) for (const m of cls.methods) collect(a.filePath, `${cls.name}.${m.name}`, m);
  }
  return out;
}
