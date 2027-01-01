/** The imports that reach a call: those of the file and those of each function whose lines hold it. */
import { expect, it } from "vitest";
import type { CallInfo, ImportInfo } from "../types/analysis.js";
import { classifyInScope } from "./import-scope.js";

it("gives a call the imports of the functions around it, the widest first", () => {
  // Functions side by side, in one another and of the same lines, in no order; each imports a kit of its own.
  const scopes = [[40, 60], [1, 100], [5, 30], [10, 12], [10, 12], [11, 11], [20, 30], [41, 59], [70, 70], [70, 80], [200, 210]] as const;
  const imports = [undefined, ...scopes].map((scope, i) => ({
    source: `./kit${i}`, specifiers: [`kit${i}`], isDefault: false, isNamespace: false, line: i, ...(scope && { scope: { line: scope[0], endLine: scope[1] } }),
  })) as ImportInfo[];
  const calls = Array.from({ length: 220 }, (_, i) => ({ name: "wash", line: i })) as CallInfo[];
  const reached = new Map<number, string[]>();
  const size = (i: number): number => scopes[i]![1] - scopes[i]![0];
  expect(classifyInScope(calls, imports, (group, given) => group.forEach((call) => reached.set(call.line, given.map((imp) => imp.source))))).toBe(calls);
  for (const { line } of calls) {
    const around = scopes.map((_, i) => i).filter((i) => scopes[i]![0] <= line && line <= scopes[i]![1]).sort((a, b) => size(b) - size(a) || a - b);
    expect(reached.get(line), `line ${line}`).toEqual(["./kit0", ...around.map((i) => `./kit${i + 1}`)]);
  }
});
