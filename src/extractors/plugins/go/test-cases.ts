import type { FunctionInfo } from "../../../types/analysis.js";

/**
 * The functions `go test` runs, stated on a test file's functions (`FunctionInfo.testCase`): a top-level
 * `func TestX(t *testing.T)`, `func BenchmarkX(b *testing.B)` and `func FuzzX(f *testing.F)`, an
 * `ExampleX()` that checks an `// Output:` comment, and `TestMain(m *testing.M)` as a hook (it runs around
 * the cases, a case itself never). The `go` tool's own rule is the name (`Test` then no lowercase letter)
 * plus that one parameter, so a `testHelper(name string)`, a `checkScore(t *testing.T, …)` helper taking the
 * test handle and a `Testimony(t *testing.T)` are no case. A subtest closure (`t.Run("home", func…)`) is not
 * a function of its own in this reading: its calls are its parent case's.
 */

const PARAM: Readonly<Record<string, RegExp>> = {
  Test: /^\(\s*(?:\w+\s+)?\*testing\.T\s*\)/,
  Benchmark: /^\(\s*(?:\w+\s+)?\*testing\.B\s*\)/,
  Fuzz: /^\(\s*(?:\w+\s+)?\*testing\.F\s*\)/,
};
const MAIN_PARAM = /^\(\s*(?:\w+\s+)?\*testing\.M\s*\)/;
/** `// Output:` and `// Unordered output:` — what makes an `ExampleX()` a test `go test` checks. */
const EXAMPLE_OUTPUT = /^\s*\/\/\s*(?:Unordered output|Output):/i;

/** Marks the cases (and `TestMain`) among a file's top-level functions, in place. */
export function markGoTests(lines: readonly string[], fns: FunctionInfo[]): FunctionInfo[] {
  for (const fn of fns) {
    if (fn.name === "<setup>" || fn.line < 1) continue;
    const head = /^func\s+([A-Za-z_]\w*)\s*(\(.*)$/.exec(lines[fn.line - 1] ?? "");
    // A method (`func (s *Suite) TestX`) or a function variable has no such head here.
    if (!head || head[1] !== fn.name) continue;
    const prefix = /^(Test|Benchmark|Fuzz|Example)(?![a-z])/.exec(fn.name)?.[1];
    if (!prefix) continue;
    const rest = head[2]!;
    if (fn.name === "TestMain" && MAIN_PARAM.test(rest)) {
      fn.testCase = { title: fn.name, path: [], kind: "hook" };
    } else if (prefix === "Example") {
      if (/^\(\s*\)/.test(rest) && lines.slice(fn.line, Math.max(fn.endLine, fn.line)).some((l) => EXAMPLE_OUTPUT.test(l))) fn.testCase = { title: fn.name, path: [], kind: "case" };
    } else if (PARAM[prefix]!.test(rest)) {
      fn.testCase = { title: fn.name, path: [], kind: "case" };
    }
  }
  return fns;
}
