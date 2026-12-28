/**
 * The test functions the extractors marked (`FunctionInfo.testCase`), gathered
 * per file into `ProjectAnalysis.testFunctions`, and the one place readers ask
 * whether a caller is test code: a test file by path, or a test declared beside
 * production code (a Rust `#[cfg(test)]` module, a Zig `test` block).
 *
 * A spec suite describing a type (`TestFunctionRow.subject`, `FunctionInfo.testCase.subject`) in a test file
 * holding at least one case marks the files declaring a class of exactly that name tested (`fileTestVerdict`
 * basis `described`: framework wiring has no written call). Exact full name only, within the spec's own
 * sub-project, never for a file a test replaces with a double; a spec without cases never counts.
 */

import { routeSymbolName } from "./route-symbol.js";
import type { BlastRadiusInfo, FileAnalysis, ProjectAnalysis, SymbolLink, TestFunctionRow } from "../types/analysis.js";
import type { FileTestCoverage } from "./test-coverage.js";
import { extensionFamily } from "../extractors/plugins/shared/path-utils.js";
import { resolveImportSource } from "./import-index.js";
import { byOrdinal } from "./ordinal.js";
import { isTestFile } from "./test-file-detector.js";
import { functionIds } from "./owner-paths.js";
import { descendants, inheritanceIndex } from "./overrides.js";
import { ownValue } from "../extractors/shared/own-value.js";

/** Every test function of the analysis, by file, in source order. Files without one are left out. */
export function collectTestFunctions(analyses: readonly FileAnalysis[]): Record<string, TestFunctionRow[]> {
  const out: Record<string, TestFunctionRow[]> = {};
  for (const a of analyses) {
    const rows: TestFunctionRow[] = [];
    const add = (symbol: string, fn: FileAnalysis["functions"][number]) => {
      if (!fn.testCase) return;
      rows.push({ symbol, line: fn.line, kind: fn.testCase.kind, title: fn.testCase.title, ...(fn.testCase.path.length ? { path: fn.testCase.path } : {}), ...(fn.testCase.subject ? { subject: fn.testCase.subject } : {}), ...(fn.testCase.scope ? { scope: fn.testCase.scope } : {}), ...(fn.testCase.under?.length ? { under: fn.testCase.under } : {}) });
    };
    for (const fn of a.functions) add(fn.name, fn);
    for (const c of a.classes) for (const m of c.methods) add(`${c.name}.${m.name}`, m);
    if (rows.length) out[a.filePath] = rows.sort((x, y) => x.line - y.line);
  }
  return out;
}

/** Test file → suite type → the runner function running it (`FileAnalysis.testSuites`). */
export function collectTestSuites(analyses: readonly FileAnalysis[]): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const a of analyses) if (a.testSuites?.length) out[a.filePath] = Object.fromEntries(a.testSuites.map((s) => [s.type, s.runner]));
  return out;
}

/** Every test target a manifest declares a directory for (`FileAnalysis.testTargets`), in file order. */
export function collectTestTargets(analyses: readonly FileAnalysis[]): Array<{ name: string; dir: string }> {
  return analyses.flatMap((a) => a.testTargets ?? []);
}

/**
 * Test file → the project files it replaces with a test double (`ProjectAnalysis.mockedModules`):
 * each `FileAnalysis.mockedModules` specifier resolved to the one project file it names, as a
 * module path resolves (relative, or a project path an alias was rewritten to). A package, or a
 * specifier naming no file, is left out.
 */
export function collectMockedModules(analyses: readonly FileAnalysis[]): Record<string, string[]> {
  const known = new Set(analyses.map((a) => a.filePath));
  const out: Record<string, string[]> = {};
  for (const a of analyses) {
    if (!a.mockedModules?.length) continue;
    const files = new Set<string>();
    for (const source of a.mockedModules) {
      const hit = resolveImportSource(a.filePath, source, known);
      if (hit && hit !== a.filePath) files.add(hit);
    }
    if (files.size) out[a.filePath] = [...files].sort(byOrdinal);
  }
  return out;
}

/** Whether a file or a symbol in it is test code, and the test row a symbol is. */
export interface TestCodeIndex {
  /** A test file (the layer map's verdict, else the path conventions). */
  isTestFile(file: string): boolean;
  /** Test code: in a test file, or a test function declared beside production code. */
  isTest(file: string, symbol: string): boolean;
  /** The marked test function `symbol` is, when it is one. */
  testOf(file: string, symbol: string): TestFunctionRow | undefined;
}

export function testCodeIndex(summary: Pick<ProjectAnalysis, "fileLayerMap" | "testFunctions">): TestCodeIndex {
  const bySymbol = new Map<string, TestFunctionRow>();
  for (const [file, rows] of Object.entries(summary.testFunctions ?? {})) for (const r of rows) bySymbol.set(`${file}\0${r.symbol}`, r);
  const testFile = (f: string) => ownValue(summary.fileLayerMap, f) === "test" || isTestFile(f);
  return {
    isTestFile: testFile,
    isTest: (file, symbol) => testFile(file) || bySymbol.has(`${file}\0${symbol}`),
    testOf: (file, symbol) => bySymbol.get(`${file}\0${symbol}`),
  };
}

/**
 * The title path a runner's name filter selects a marked test by: a case or a
 * suite by its own path, a hook by the suite it runs in (an empty list for a
 * hook of the whole file — nothing narrower runs it).
 */
export function testFilterPath(row: TestFunctionRow): string[] {
  const path = row.path ?? [];
  return row.kind === "hook" ? path : [...path, row.title];
}

/** Past this many production callers a function is a hub: reach through it credits no test with what lies below. */
export const HUB_CALLERS = 20;

/**
 * The walk rule test crediting shares (`reverseSymbolReach`'s `follow`): from a function reached
 * on the way up to the tests, go on to any caller — unless the function is a hub of more than
 * `HUB_CALLERS` production callers, past which only the tests calling the hub itself count. A test
 * reaching it through one of its many other callers exercises the hub, not what lies below it.
 */
export function hubFollow(links: readonly SymbolLink[], testCode: TestCodeIndex): (key: string, link: SymbolLink) => boolean {
  const production = new Map<string, Set<string>>();
  for (const l of links) {
    if (l.navigational || l.sourceSymbol.startsWith("(") || l.sourceSymbol.startsWith("route:") || testCode.isTest(l.sourceFile, l.sourceSymbol)) continue;
    const key = `${l.targetFile}::${l.targetSymbol}`;
    (production.get(key) ?? production.set(key, new Set()).get(key)!).add(`${l.sourceFile}::${l.sourceSymbol}`);
  }
  return (key, l) => (production.get(key)?.size ?? 0) <= HUB_CALLERS || testCode.isTest(l.sourceFile, l.sourceSymbol);
}

/** What the reach walk reads: the call graph, what is test code, and each file's sub-project. */
export type ReachSummary = Pick<ProjectAnalysis, "symbolLinks" | "fileLayerMap" | "testFunctions"> & Partial<Pick<ProjectAnalysis, "fileProjects" | "routeMap" | "mockedModules" | "classGraph">>;

/** A test's title saying its caller is turned away: an anonymous or rejected caller, a bad credential. */
const REFUSED_CALLER =
  /\b(?:un-?authenticated|unauthori[sz]ed|not (?:logged|signed) in|(?:signed|logged) out|without (?:an? )?(?:token|login|session|credentials?|auth\w*)|invalid (?:token|signature|credentials?|api key)|forbidden)\b/i;

/**
 * Whether a link into a route is a request that runs the route's handler in the test run: a test
 * requesting the route itself (a framework test client, a request spec, an in-process recorder),
 * written in the route's own language family and sub-project — the server under test. A request from
 * production code (a frontend client, whose tests mock the network) or from another language's
 * tests (a browser suite, a client's unit test) runs nothing of the server here; nor does a test
 * whose title says its caller is turned away (`when unauthenticated › returns unauthorized`) on a
 * guarded route — the guard answers before the action runs.
 */
function inProcessRequest(summary: ReachSummary, testCode: TestCodeIndex): (link: SymbolLink) => boolean {
  const projectOf = (file: string): string => ownValue(summary.fileProjects, file) ?? "";
  const guarded = new Set<string>();
  for (const r of summary.routeMap ?? []) {
    if (r.filePath && (r.auth ? !r.auth.anonymous : r.middleware?.length > 0)) guarded.add(`${r.filePath}::${routeSymbolName(r)}`);
  }
  return (l) => {
    if (!testCode.isTest(l.sourceFile, l.sourceSymbol)) return false;
    const family = extensionFamily(l.targetFile);
    if (!family || extensionFamily(l.sourceFile) !== family) return false;
    if (projectOf(l.sourceFile) !== projectOf(l.targetFile)) return false;
    return !(REFUSED_CALLER.test(l.sourceSymbol) && guarded.has(`${l.targetFile}::${l.targetSymbol}`));
  };
}

/** A hook standing for more cases than this lists only this many of them per target (`TestReach.tests` still counts all). */
const STAND_IN_LISTED = 200;

/** A test reaching a function: the nearest, how many calls away, and the chain of calls it takes. */
export interface TestReach {
  test: { file: string; symbol: string; line: number };
  depth: number;
  /** The functions between the test and the target, test side first (empty when the test calls it). */
  via: string[];
  /** Every test reaching it within the depth. */
  tests: number;
  /** Each of those tests with the calls it is away, nearest first (the walk is breadth first). */
  found: { file: string; symbol: string; depth: number }[];
}

/**
 * For each target function, the tests that reach it through the call graph (up to `maxDepth`
 * calls, never on through a hub to its other callers), nearest first — one walk per target over
 * one index of the links. Navigational links and import references are not calls. A route is
 * crossed to its handler only from a test's own in-process request (`inProcessRequest`). A test
 * whose file replaces the target's module with a double (`mockedModules`) runs none of it.
 */
export function testsReachingEach(
  summary: ReachSummary,
  targets: ReadonlyArray<{ file: string; symbol: string }>,
  maxDepth = 6,
): Map<string, TestReach> {
  return testReachWalker(summary, maxDepth)(targets);
}

/**
 * `testsReachingEach` with the link index built once: the returned function answers for any
 * targets, so a reader judging many files does not index the links per file.
 */
export function testReachWalker(
  summary: ReachSummary,
  maxDepth = 6,
  testCode: TestCodeIndex = testCodeIndex(summary),
  /** When given, only a caller it accepts is counted as a test (a helper in a test file is a hop on the way up). */
  countsAsTest: (file: string, symbol: string) => boolean = () => true,
  /** When given, a test caller `countsAsTest` rejects may stand for cases that run it (a hook runs before each case of its suite): those are counted at its depth. */
  standsFor: (file: string, symbol: string) => ReadonlyArray<{ file: string; symbol: string; line: number }> = () => [],
): (targets: ReadonlyArray<{ file: string; symbol: string }>) => Map<string, TestReach> {
  const links = summary.symbolLinks ?? [];
  const follow = hubFollow(links, testCode);
  const requests = inProcessRequest(summary, testCode);
  const mocks = new Map(Object.entries(summary.mockedModules ?? {}).map(([test, files]) => [test, new Set(files)]));
  const callersOf = new Map<string, SymbolLink[]>();
  for (const l of links) {
    if (l.navigational || l.sourceSymbol.startsWith("(")) continue;
    const key = `${l.targetFile}::${l.targetSymbol}`;
    // A route's callers are requests: only a test's own in-process request runs the handler.
    if (l.targetSymbol.startsWith("route:") && !requests(l)) continue;
    (callersOf.get(key) ?? callersOf.set(key, []).get(key)!).push(l);
  }
  return (targets) => {
    const out = new Map<string, TestReach>();
    for (const t of targets) {
      const start = `${t.file}::${t.symbol}`;
      const parent = new Map<string, { from: string; link: SymbolLink }>();
      const seen = new Set([start]);
      let frontier = [start];
      let nearest: { key: string; link: SymbolLink; depth: number; as?: { file: string; symbol: string; line: number } } | null = null;
      let count = 0;
      // Allocated on first use: most targets reach no test.
      let counted: Set<string> | undefined;
      let bigSeen: Set<unknown> | undefined;
      const found: { file: string; symbol: string; depth: number }[] = [];
      /** Whether a file of the path from the target up to `key` is replaced by a double. */
      const chainMocked = (mocked: ReadonlySet<string>, key: string): boolean => {
        for (let at: string | undefined = key; at !== undefined; at = parent.get(at)?.from) {
          if (mocked.has(at.slice(0, at.indexOf("::")))) return true;
        }
        return false;
      };
      for (let depth = 1; depth <= maxDepth && frontier.length; depth++) {
        const next: string[] = [];
        for (const key of frontier) {
          for (const l of callersOf.get(key) ?? []) {
            if (depth > 1 && !follow(key, l)) continue;
            const caller = `${l.sourceFile}::${l.sourceSymbol}`;
            if (seen.has(caller)) continue;
            // The test file replaced the target's module, or the one it calls into, with a double:
            // the call reaches the double.
            // A module anywhere on the way down is replaced just as well: the test runs the double, never what lies below it.
            const mocked = mocks.get(l.sourceFile);
            if (mocked && (mocked.has(l.targetFile) || chainMocked(mocked, key)) && testCode.isTest(l.sourceFile, l.sourceSymbol)) continue;
            seen.add(caller);
            parent.set(caller, { from: key, link: l });
            if (testCode.isTest(l.sourceFile, l.sourceSymbol)) {
              const named = countsAsTest(l.sourceFile, l.sourceSymbol) ? [{ file: l.sourceFile, symbol: l.sourceSymbol, line: l.sourceLine }] : standsFor(l.sourceFile, l.sourceSymbol);
              // A hook standing for thousands of cases is counted whole once (the memoised list is one array) and lists only its first
              // `STAND_IN_LISTED`: `tests` stays the count, the sample is the nearest few.
              const big = named.length > STAND_IN_LISTED;
              let fresh = named;
              if (big) {
                bigSeen ??= new Set();
                if (bigSeen.has(named)) fresh = [];
                else bigSeen.add(named);
              } else {
                counted ??= new Set();
                fresh = named.filter((n) => {
                  const id = `${n.file}::${n.symbol}`;
                  if (counted!.has(id)) return false;
                  counted!.add(id);
                  return true;
                });
              }
              if (fresh.length > 0) {
                count += fresh.length;
                for (const n of fresh.slice(0, STAND_IN_LISTED)) found.push({ file: n.file, symbol: n.symbol, depth });
                const n = fresh[0]!;
                nearest ??= { key: caller, link: l, depth, ...(big || n.symbol !== l.sourceSymbol || n.file !== l.sourceFile ? { as: n } : {}) };
              }
            }
            next.push(caller);
          }
        }
        frontier = next;
      }
      if (!nearest) continue;
      const via: string[] = [];
      for (let at = parent.get(nearest.key)!.from; at !== start; at = parent.get(at)!.from) via.push(at.slice(at.indexOf("::") + 2));
      out.set(start, {
        test: { file: nearest.as?.file ?? nearest.link.sourceFile, symbol: nearest.as?.symbol ?? nearest.link.sourceSymbol, line: nearest.as?.line ?? nearest.link.sourceLine },
        depth: nearest.depth,
        via,
        tests: count,
        found,
      });
    }
    return out;
  };
}

/**
 * What a file's test verdict rests on: a test file depending on it, a test reaching one of its functions, a coverage
 * report that ran its lines, the test framework running it while it sets a test run up (`testSetupRuns`), a browser
 * test opening a page it is part of (`testNavigations`, `pageParts`), a test suite that names a type the file
 * declares as its subject (`describe Club`) in a spec that has cases: the framework's own wiring (a prepended
 * mixin, a listener, a callback the host class's base runs) is exercised where no call is written.
 */
export type TestVerdictBasis = "importer" | "reached-function" | "coverage" | "test-setup" | "navigation" | "described";

/** A browser test opening a page a file is part of: the navigation, and the page (or app start) the file belongs to. */
export interface TestNavigationReach {
  test: { file: string; line: number; symbol?: string };
  /** The app path the test opens. */
  path: string;
  /** The screen or app-start file the file is (part of). */
  page: string;
}

/**
 * Whether a file is tested, by the one rule every reader shares:
 * - `test_file` — test code itself (the layer map's verdict, else the path conventions);
 * - `nothing_to_test` — no function or method of its own (module-level `<setup>`, members the
 *   language generates and the tests it declares do not count), or no per-file analysis to read
 *   them from; the bases below are still reported;
 * - `tested` — a test file depends on it (component graph), a test reaches one of its functions
 *   through the call graph (`testsReachingEach`, six calls at most — a route counting as one, crossed
 *   only from a test's own in-process request), a coverage report ran some of its lines, or the test
 *   framework runs it while setting a test run up (a migration applied to the test database), or a
 *   browser test opens a page it is part of (the page, what the page uses — bounded, never through a
 *   shared component — and the app start every page runs);
 * - `untested` — none of those.
 * What a test run does not run is no basis: a test file's dependency on a module it replaces with a
 * double, or its calls into it (`mockedModules`), and any test's dependency on or reach into a file
 * the default build leaves out (`FileAnalysis.excludedFromDefaultBuild` — a Go `//go:build windows`
 * file; tests are taken to run on Linux, as CI usually does).
 */
export interface FileTestVerdict {
  state: "tested" | "untested" | "nothing_to_test" | "test_file";
  basis: TestVerdictBasis[];
  /** For a test file: whether the layer map or only its path says so. */
  testFileBy?: "layer" | "path";
  /** Test functions the extractor marked in the file. */
  declared: TestFunctionRow[];
  /** Test files depending on it, ordinal order. */
  importers: string[];
  /** Its own functions and methods, the ones judged. */
  functions: Array<{ symbol: string; line: number }>;
  /** The nearest test reaching each function, keyed `${path}::${symbol}`. */
  reach: Map<string, TestReach>;
  /** Its row in the coverage report, when one names it with lines. */
  coverage?: FileTestCoverage;
  /** Why the test framework runs it while setting a test run up, when it does. */
  testSetup?: string;
  /** A browser test opening a page it is part of, when one does. */
  navigation?: TestNavigationReach;
  /** A test suite describing a type the file declares, when one does. */
  described?: { test: string; subject: string; line: number };
  /** Test files that replace it with a double: left out of `importers` and `reach`. */
  mockedBy?: string[];
  /** The build constraint that leaves it out of the default build: no importer or reach counts. */
  excludedFromDefaultBuild?: string;
}

/** The parts of an analysis `fileTestVerdict` reads, built once for many files. */
export interface TestVerdictContext {
  testCode: TestCodeIndex;
  testImportersOf(path: string): string[];
  reach(targets: ReadonlyArray<{ file: string; symbol: string }>): Map<string, TestReach>;
  /** The file's row in the coverage report, if it names the file. */
  coverageRow(path: string): FileTestCoverage | undefined;
  /** Why the test framework runs the file while setting a test run up, if it does. */
  testSetupOf(path: string): string | undefined;
  /** A browser test opening a page the file is part of, if one does. */
  navigationOf(path: string): TestNavigationReach | undefined;
  /** The test files that replace the file with a double. */
  mockedBy(path: string): string[];
  /** The first suite, in a spec of the same sub-project as `path` with at least one case, describing the type of this name. */
  describing(typeName: string, path: string): { test: string; line: number } | undefined;
}

type VerdictSummary = ReachSummary & Pick<ProjectAnalysis, "componentGraph" | "testCoverage" | "testSetupRuns" | "testNavigations" | "pageParts">;

export function testVerdictContext(summary: VerdictSummary): TestVerdictContext {
  const testCode = testCodeIndex(summary);
  let importers: Map<string, string[]> | undefined;
  let walker: ReturnType<typeof testReachWalker> | undefined;
  let coverage: Map<string, FileTestCoverage> | undefined;
  let setup: Map<string, string> | undefined;
  let navigated: Map<string, TestNavigationReach> | undefined;
  let mockedBy: Map<string, string[]> | undefined;
  let described: Map<string, Array<{ test: string; line: number }>> | undefined;
  return {
    testCode,
    describing(typeName, path) {
      if (!described) {
        described = new Map();
        for (const [test, rows] of Object.entries(summary.testFunctions ?? {})) {
          if (!testCode.isTestFile(test) || !rows.some((r) => r.kind === "case")) continue;
          for (const r of rows) {
            if (r.kind !== "suite" || !r.subject) continue;
            const key = r.subject.replace(/^::/, "");
            let list = described.get(key);
            if (!list) described.set(key, (list = []));
            list.push({ test, line: r.line });
          }
        }
      }
      // A namesake in another sub-project is no match: its specs name their own project's type.
      const project = ownValue(summary.fileProjects, path);
      return described.get(typeName)?.find((d) => ownValue(summary.fileProjects, d.test) === project);
    },
    testImportersOf(path) {
      if (!importers) {
        importers = new Map();
        for (const [from, deps] of Object.entries(summary.componentGraph ?? {})) {
          if (!testCode.isTestFile(from)) continue;
          for (const to of new Set(deps)) if (to !== from) (importers.get(to) ?? importers.set(to, []).get(to)!).push(from);
        }
        for (const list of importers.values()) list.sort(byOrdinal);
      }
      return importers.get(path) ?? [];
    },
    reach(targets) {
      walker ??= testReachWalker(summary, 6, testCode, testCaseRule(summary, testCode), testStandIn(summary, testCode));
      return walker(targets);
    },
    coverageRow(path) {
      coverage ??= new Map((summary.testCoverage?.files ?? []).map((f) => [f.file, f]));
      return coverage.get(path);
    },
    testSetupOf(path) {
      setup ??= new Map((summary.testSetupRuns ?? []).map((r) => [r.file, r.reason]));
      return setup.get(path);
    },
    navigationOf(path) {
      if (!navigated) {
        navigated = new Map();
        // Rows come in file and line order: the first navigation naming a file is its evidence.
        for (const row of summary.testNavigations ?? []) {
          if (!testCode.isTestFile(row.file)) continue;
          const test = { file: row.file, line: row.line, ...(row.symbol ? { symbol: row.symbol } : {}) };
          for (const page of [...(row.screens ?? []), ...(row.entry ? [row.entry] : [])]) {
            for (const f of [page, ...(ownValue(summary.pageParts, page) ?? [])]) if (!navigated.has(f)) navigated.set(f, { test, path: row.path, page });
          }
        }
      }
      return navigated.get(path);
    },
    mockedBy(path) {
      if (!mockedBy) {
        mockedBy = new Map();
        for (const [test, files] of Object.entries(summary.mockedModules ?? {})) {
          for (const f of files) (mockedBy.get(f) ?? mockedBy.set(f, []).get(f)!).push(test);
        }
      }
      return mockedBy.get(path) ?? [];
    },
  };
}

export function fileTestVerdict(
  summary: VerdictSummary,
  path: string,
  file: (Pick<FileAnalysis, "functions" | "classes"> & Partial<Pick<FileAnalysis, "excludedFromDefaultBuild">>) | null | undefined,
  ctx: TestVerdictContext = testVerdictContext(summary),
): FileTestVerdict {
  const declared = ownValue(summary.testFunctions, path) ?? [];
  if (ctx.testCode.isTestFile(path)) {
    return { state: "test_file", basis: [], testFileBy: ownValue(summary.fileLayerMap, path) === "test" ? "layer" : "path", declared, importers: [], functions: [], reach: new Map() };
  }
  const basis: TestVerdictBasis[] = [];
  // A file the default build leaves out is compiled into no test run: no importer, no reach counts.
  const excluded = file?.excludedFromDefaultBuild;
  const mockedBy = ctx.mockedBy(path);
  const importers = excluded ? [] : ctx.testImportersOf(path).filter((f) => !mockedBy.includes(f));
  if (importers.length) basis.push("importer");
  const own = new Set(declared.map((d) => d.symbol));
  // Named as the links name them: a nested or path-named class's member by its owner path (`Cup.League.Table.x`).
  const functions = file
    ? functionIds(file)
        .filter(({ symbol, fn, owner }) => !fn.synthetic && (owner || fn.name !== "<setup>") && !own.has(symbol))
        .map(({ symbol, fn }) => ({ symbol, line: fn.line }))
    : [];
  const reach = functions.length && !excluded ? ctx.reach(functions.map((fn) => ({ file: path, symbol: fn.symbol }))) : new Map<string, TestReach>();
  if (reach.size) basis.push("reached-function");
  const row = ctx.coverageRow(path);
  const coverage = row && row.total > 0 ? row : undefined;
  if (coverage && coverage.covered > 0) basis.push("coverage");
  const testSetup = ctx.testSetupOf(path);
  if (testSetup) basis.push("test-setup");
  const navigation = ctx.navigationOf(path);
  if (navigation) basis.push("navigation");
  // A spec describing a type the file declares runs it through whatever wiring the framework adds, in a place no call states.
  const described = file && !excluded && !mockedBy.length ? describedBy(file, path, ctx) : undefined;
  if (described) basis.push("described");
  const state = !functions.length ? "nothing_to_test" : basis.length ? "tested" : "untested";
  return {
    state, basis, declared, importers, functions, reach,
    ...(coverage ? { coverage } : {}),
    ...(testSetup ? { testSetup } : {}),
    ...(mockedBy.length ? { mockedBy } : {}),
    ...(excluded ? { excludedFromDefaultBuild: excluded } : {}),
    ...(navigation ? { navigation } : {}),
    ...(described ? { described } : {}),
  };
}

function describedBy(file: Pick<FileAnalysis, "classes">, path: string, ctx: TestVerdictContext): FileTestVerdict["described"] {
  for (const c of file.classes) {
    const hit = ctx.describing(c.name, path);
    if (hit) return { test: hit.test, subject: c.name, line: hit.line };
  }
  return undefined;
}

/**
 * What counts as a test when a walk reaches test code, per test file:
 * - a file whose cases the extractor marked (`testFunctions` rows of kind `case`): only a marked case — a helper there is a hop;
 * - a file with none marked (pytest, Go …): a function that no other test-code function calls — the roots of the test call
 *   graph; a function another test-file function calls is a helper, a hop on the way up to the test calling it.
 */
export function testCaseRule(summary: ReachSummary, testCode: TestCodeIndex): (file: string, symbol: string) => boolean {
  // A file the extractor marked — cases or hooks — names only its marked cases: a hooks-only file (a fixtures module, a runner's
  // setup file) has none, and a helper there is no test.
  const marked = new Set(Object.entries(summary.testFunctions ?? {}).filter(([, rows]) => rows.some((r) => r.kind === "case" || r.kind === "hook")).map(([f]) => f));
  const called = new Set<string>();
  for (const l of summary.symbolLinks ?? []) {
    if (l.navigational || l.sourceSymbol.startsWith("(") || !testCode.isTestFile(l.sourceFile) || !testCode.isTestFile(l.targetFile)) continue;
    if (l.sourceFile === l.targetFile && l.sourceSymbol === l.targetSymbol) continue;
    called.add(`${l.targetFile}::${l.targetSymbol}`);
  }
  return (file, symbol) => (marked.has(file) ? testCode.testOf(file, symbol)?.kind === "case" : !called.has(`${file}::${symbol}`));
}

/** `base` (a folder with its trailing slash, or "") joined with a relative `rel` as written (`Feature`, `./Unit/`, `../x`), as a folder prefix with a trailing slash; "" for the project root. */
function joinPosix(base: string, rel: string): string {
  const parts = base.split("/").filter(Boolean);
  for (const seg of rel.replace(/\\/g, "/").split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.length ? `${parts.join("/")}/` : "";
}

/**
 * The cases a test-code function that is no case runs before: a marked hook (`setUp`, `beforeEach`) runs before each case of
 * its suite, so a hook the walk reaches names the file's cases whose suite path starts with the hook's own (a hook of no suite names nothing); a class's constructor (a function `X.X` in a file whose cases sit in `X`) is the
 * same setup. A hook of a base class also names the cases of every class below it (the class graph's inheritance edges), in any file.
 * Any other function stands for nothing.
 */
export function testStandIn(summary: ReachSummary, testCode: TestCodeIndex): (file: string, symbol: string) => ReadonlyArray<{ file: string; symbol: string; line: number }> {
  const casesOf = new Map<string, TestFunctionRow[]>();
  const byFolder = new Map<string, string[]>();
  for (const [f, rows] of Object.entries(summary.testFunctions ?? {})) {
    const cases = rows.filter((r) => r.kind === "case");
    if (!cases.length) continue;
    casesOf.set(f, cases);
    const dir = f.slice(0, f.lastIndexOf("/") + 1);
    (byFolder.get(dir) ?? byFolder.set(dir, []).get(dir)!).push(f);
  }
  // The classes below a class, transitively (the class graph's `extends` / `implements` edges), by `file::Owner.Name`;
  // the index is built when a stand-in first needs it.
  let hierarchy: ReturnType<typeof inheritanceIndex> | undefined;
  const subclassesOf = (id: string): string[] => {
    if (!summary.classGraph) return [];
    return descendants((hierarchy ??= inheritanceIndex(summary.classGraph)), id, 500);
  };
  const memo = new Map<string, ReadonlyArray<{ file: string; symbol: string; line: number }>>();
  const compute = (file: string, symbol: string): ReadonlyArray<{ file: string; symbol: string; line: number }> => {
    const cases = casesOf.get(file);
    const row = testCode.testOf(file, symbol);
    const own = (c: TestFunctionRow) => ({ file, symbol: c.symbol, line: c.line });
    // A folder-wide hook (a Go package's `TestMain`) runs before every test of the directory, in the file or beside it; one bound to
    // folders (`->in('Feature')`) before every case below them, at any depth.
    if (row?.kind === "hook" && row.scope === "folder") {
      const dir = file.slice(0, file.lastIndexOf("/") + 1);
      if (row.under?.length) {
        const roots = row.under.map((u) => joinPosix(dir, u));
        const everywhere = roots.includes("");
        const named: { file: string; symbol: string; line: number }[] = [];
        for (const [f, rows] of casesOf) {
          if (!everywhere && !roots.some((r) => f.startsWith(r))) continue;
          for (const c of rows) named.push({ file: f, symbol: c.symbol, line: c.line });
        }
        return named;
      }
      return (byFolder.get(dir) ?? []).flatMap((f) => casesOf.get(f)!.map((c) => ({ file: f, symbol: c.symbol, line: c.line })));
    }
    // A hook outside any suite that runs before every case of its file (Pest's top-level `beforeEach`).
    if (row?.kind === "hook" && row.scope === "file") return (cases ?? []).map(own);
    let scope: string[];
    if (row) {
      if (row.kind !== "hook") return [];
      // A hook of no suite (a fixture injected by name, a runner's top-level setup) runs for the tests that ask for it, which the
      // call graph does not hold: it names nothing rather than every case of the file.
      if (!row.path?.length) return [];
      scope = row.path;
    } else {
      if (!cases) return [];
      const dot = symbol.lastIndexOf(".");
      const owner = dot > 0 ? symbol.slice(0, dot) : "";
      if (!owner || owner !== symbol.slice(dot + 1)) return [];
      scope = [owner];
    }
    const out = cases ? cases.filter((c) => scope.every((t, i) => c.path?.[i] === t)).map(own) : [];
    // A hook of a base class runs before the cases of every class below it, in whatever file they sit.
    for (const id of subclassesOf(`${file}::${scope.join(".")}`)) {
      const at = id.indexOf("::");
      const f = id.slice(0, at);
      const sub = id.slice(at + 2).split(".");
      for (const c of casesOf.get(f) ?? []) {
        if (sub.every((t, i) => c.path?.[i] === t)) out.push({ file: f, symbol: c.symbol, line: c.line });
      }
    }
    return out;
  };
  // One answer per function: a setup reached from hundreds of production functions names its cases once.
  return (file, symbol) => {
    const key = `${file}\0${symbol}`;
    let hit = memo.get(key);
    if (!hit) memo.set(key, (hit = compute(file, symbol)));
    return hit;
  };
}

/** A file's functions by the names its links carry before owner paths are applied: the function's name, a method's `Class.method`. */
function writtenIds(file: Pick<FileAnalysis, "functions" | "classes">): ReturnType<typeof functionIds> {
  return [
    ...file.functions.map((fn) => ({ symbol: fn.name, fn })),
    ...file.classes.flatMap((c) => c.methods.map((fn) => ({ symbol: `${c.name}.${fn.name}`, fn, owner: c }))),
  ];
}

/** Tests named per blast row: each test reaching any function of the file once, nearest first, capped. */
export const BLAST_TEST_SAMPLE_CAP = 10;

/**
 * Fills `BlastRadiusInfo.tests` and `untestedDependents` from one reach walker, built once for the run:
 * each file's own functions (as `fileTestVerdict` judges them) are walked once and remembered, so a
 * file that is a dependent of many rows costs one walk. Reach only — importers and coverage are not read.
 * `tests.sample` is the union of the tests reaching any function of the file (each once, at its nearest depth, capped),
 * `reaching` the size of that union; what counts as a test is `testCaseRule`.
 * Returns the number of rows that name at least one test.
 */
export function attachTestReach(
  blastRadius: BlastRadiusInfo[],
  summary: ReachSummary,
  analyses: ReadonlyArray<Pick<FileAnalysis, "filePath" | "functions" | "classes"> & Partial<Pick<FileAnalysis, "excludedFromDefaultBuild">>>,
  /** The links name symbols as the files write them (`Rooms::ClubsController.show`), not by owner-path ids: the run, before `qualifyNestedSymbols`. */
  writtenNames = false,
): number {
  const testCode = testCodeIndex(summary);
  const walker = testReachWalker(summary, 6, testCode, testCaseRule(summary, testCode), testStandIn(summary, testCode));
  const byFile = new Map(analyses.map((a) => [a.filePath, a]));
  const memo = new Map<string, { functions: number; reach: Map<string, TestReach> }>();
  const reachOf = (path: string) => {
    let hit = memo.get(path);
    if (hit) return hit;
    const file = byFile.get(path);
    const declared = new Set((ownValue(summary.testFunctions, path) ?? []).map((d) => d.symbol));
    const targets =
      !file || file.excludedFromDefaultBuild || testCode.isTestFile(path)
        ? []
        : (writtenNames ? writtenIds(file) : functionIds(file))
            .filter(({ symbol, fn, owner }) => !fn.synthetic && (owner || fn.name !== "<setup>") && !declared.has(symbol))
            .map(({ symbol }) => ({ file: path, symbol }));
    hit = { functions: targets.length, reach: targets.length ? walker(targets) : new Map() };
    memo.set(path, hit);
    return hit;
  };
  let named = 0;
  for (const row of blastRadius) {
    const { reach } = reachOf(row.filePath);
    if (reach.size) {
      // The union over the file's functions: each test once, at the nearest depth any function of the file is from it.
      const nearest = new Map<string, { file: string; symbol: string; depth: number }>();
      for (const r of reach.values()) {
        for (const t of r.found) {
          const id = `${t.file}::${t.symbol}`;
          const had = nearest.get(id);
          if (!had || t.depth < had.depth) nearest.set(id, { file: t.file, symbol: t.symbol, depth: t.depth });
        }
      }
      const sorted = [...nearest.values()].sort((a, b) => a.depth - b.depth || byOrdinal(a.file, b.file) || byOrdinal(a.symbol, b.symbol));
      row.tests = { reaching: sorted.length, sample: sorted.slice(0, BLAST_TEST_SAMPLE_CAP) };
      named++;
    }
    let judged = false;
    let untested = 0;
    for (const dep of row.affectedFiles) {
      const d = reachOf(dep);
      if (!d.functions) continue;
      judged = true;
      if (!d.reach.size) untested++;
    }
    if (judged) row.untestedDependents = untested;
  }
  return named;
}
