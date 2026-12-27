import type { ClassInfo, FunctionInfo } from "../../../types/analysis.js";
import { ownValue } from "../../shared/own-value.js";

/**
 * The functions `go test` runs, stated on a test file's functions (`FunctionInfo.testCase`): a top-level
 * `func TestX(t *testing.T)`, `func BenchmarkX(b *testing.B)` and `func FuzzX(f *testing.F)`, an
 * `ExampleX()` that checks an `// Output:` comment, and `TestMain(m *testing.M)` as a hook (it runs around
 * the cases, a case itself never). The `go` tool's own rule is the name (`Test` then no lowercase letter)
 * plus that one parameter, so a `testHelper(name string)`, a `checkScore(t *testing.T, …)` helper taking the
 * test handle and a `Testimony(t *testing.T)` are no case. A subtest closure (`t.Run("home", func…)`) is not
 * a function of its own in this reading: its calls are its parent case's.
 */

const TESTING_PARAM = /^\(\s*(?:\w+\s+)?\*testing\.([TBF])\s*\)/;
/** The `testing` type each prefix takes as its one parameter. */
const PARAM_TYPE: Readonly<Record<string, string>> = { Test: "T", Benchmark: "B", Fuzz: "F" };
const MAIN_PARAM = /^\(\s*(?:\w+\s+)?\*testing\.M\s*\)/;
/** `// Output:` and `// Unordered output:` — what makes an `ExampleX()` a test `go test` checks. */
const EXAMPLE_OUTPUT = /^\s*\/\/\s*(?:Unordered output|Output):/i;

/**
 * `t.Run("name", testNewKit)` runs the function it is handed, yet the reading records a bare identifier
 * argument as a value, not a call: the enclosing test would reach nothing of `testNewKit`. A function with a
 * `*testing.T`/`*testing.B` parameter that hands a name on to that parameter's `Run` calls it — one call row, when
 * the name is no parameter or local of the function (a table's `tc.fn` or a loop variable names nothing here).
 */
function addSubtestCalls(lines: readonly string[], fn: FunctionInfo): void {
  const head = lines[fn.line - 1] ?? "";
  const handle = /([A-Za-z_]\w*)\s+\*testing\.[TB]\b/.exec(head)?.[1];
  if (!handle || fn.endLine < fn.line) return;
  const body = lines.slice(fn.line - 1, fn.endLine);
  let joined: string | undefined;
  const run = new RegExp(String.raw`(?<![\w.])${handle}\.Run\(\s*(?:"(?:[^"\\]|\\.)*"|[^,()]+)\s*,\s*([A-Za-z_]\w*)\s*\)`, "g");
  const known = new Set(fn.calls.map((c) => c.name));
  body.forEach((text, row) => {
    for (const m of text.matchAll(run)) {
      const name = m[1]!;
      if (known.has(name) || fn.params.some((p) => p.name === name) || new RegExp(String.raw`\b${name}\s*(?:,\s*\w+\s*)*:=|\bvar\s+${name}\b`).test((joined ??= body.join("\n")))) continue;
      known.add(name);
      fn.calls.push({ name, kind: "internal", target: null, line: fn.line + row, column: m.index! + m[0].lastIndexOf(name) });
    }
  });
}

/** Marks the cases (and `TestMain`) among a file's top-level functions, in place. */
export function markGoTests(lines: readonly string[], fns: FunctionInfo[]): FunctionInfo[] {
  for (const fn of fns) {
    if (fn.name === "<setup>" || fn.line < 1) continue;
    addSubtestCalls(lines, fn);
    const head = /^func\s+([A-Za-z_]\w*)\s*(\(.*)$/.exec(lines[fn.line - 1] ?? "");
    // A method (`func (s *Suite) TestX`) or a function variable has no such head here.
    if (!head || head[1] !== fn.name) continue;
    const prefix = /^(Test|Benchmark|Fuzz|Example)(?![a-z])/.exec(fn.name)?.[1];
    if (!prefix) continue;
    const rest = head[2]!;
    if (fn.name === "TestMain" && MAIN_PARAM.test(rest)) {
      fn.testCase = { title: fn.name, path: [], kind: "hook", scope: "folder" };
    } else if (prefix === "Example") {
      if (/^\(\s*\)/.test(rest) && lines.slice(fn.line, Math.max(fn.endLine, fn.line)).some((l) => EXAMPLE_OUTPUT.test(l))) fn.testCase = { title: fn.name, path: [], kind: "case" };
    } else if (TESTING_PARAM.exec(rest)?.[1] === ownValue(PARAM_TYPE, prefix)) {
      fn.testCase = { title: fn.name, path: [], kind: "case" };
    }
  }
  return fns;
}

const TESTIFY_IMPORT = /"github\.com\/stretchr\/testify\/suite"/;
/** The methods testify's runner calls around the cases. */
const SUITE_HOOKS: ReadonlySet<string> = new Set(["SetupSuite", "SetupTest", "SetupSubTest", "TearDownSuite", "TearDownTest", "TearDownSubTest", "BeforeTest", "AfterTest", "HandleStats", "WithStats"]);

/**
 * The methods of a testify suite: in a file importing `testify/suite`, a type that embeds `suite.Suite` — or a
 * type of the same file that embeds one — has its exported `TestX()` methods (no parameters) as cases and its
 * `SetupTest`, `TearDownSuite`, `BeforeTest` … as hooks, titled by the method and nested under the type. A suite
 * whose base type is declared in another file, or whose methods sit in another file than the struct, is not
 * followed: a file states only what it holds. A `TestX()` method of a type that embeds no suite is no case.
 */
export function markGoSuiteTests(lines: readonly string[], classes: readonly ClassInfo[]): void {
  if (!classes.some((c) => c.embeds?.length) || !lines.some((l) => TESTIFY_IMPORT.test(l))) return;
  const suites = new Set<string>();
  for (let grew = true; grew;) {
    grew = false;
    for (const c of classes) {
      if (suites.has(c.name) || !(c.embeds ?? []).some((e) => e === "Suite" || suites.has(e))) continue;
      suites.add(c.name);
      grew = true;
    }
  }
  for (const c of classes) {
    if (!suites.has(c.name)) continue;
    for (const m of c.methods) {
      if (SUITE_HOOKS.has(m.name)) m.testCase = { title: m.name, path: [c.name], kind: "hook" };
      else if (/^Test(?![a-z])/.test(m.name) && m.params.length === 0) m.testCase = { title: m.name, path: [c.name], kind: "case" };
    }
  }
}
