import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { SymbolLink } from "../types/analysis.js";

/** The symbol links of a project of the given files. */
async function linksOf(files: Readonly<Record<string, string[]>>): Promise<SymbolLink[]> {
  const dir = await mkdtemp(join(tmpdir(), "clarifydoc-namesakes-"));
  try {
    const root = join(dir, "league");
    await mkdir(root, { recursive: true });
    for (const [name, lines] of Object.entries(files)) await writeFile(join(root, name), [...lines, ""].join("\n"));
    await analyze({ projectRoot: root, outputDir: join(dir, "out"), lsp: false, gitHistory: false, stableOutput: true });
    return (await loadReportSummary(join(dir, "out"))).symbolLinks ?? [];
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Their value-flow links, as `source@line call -> target confidence`. */
async function flowsOf(files: Readonly<Record<string, string[]>>): Promise<string[]> {
  return (await linksOf(files))
    .filter((l) => l.strategy === "value-flow")
    .map((l) => `${l.sourceSymbol}@${l.sourceLine} ${l.callName} -> ${l.targetSymbol} ${l.confidence}`)
    .sort();
}

/**
 * Functions of one name nested in several functions of a file are several functions: a callee that runs whichever it is
 * handed links each of them, and a caller that runs what a wrapper gave back links the one it handed in.
 */
describe("value-flow: same-named nested functions", () => {
  it("a callee of the same file links each function it is handed (real-repo FN)", async () => {
    expect(await flowsOf({
      "roster.py": [
        "class Roster:",
        "    def _fill(self, names, create):",
        "        return [create(name) for name in names]",
        "",
        "    def clubs(self, names):",
        "        def create(name):",
        "            return 1",
        "        return self._fill(names, create)",
        "",
        "    def players(self, names):",
        "        def create(name):",
        "            return 2",
        "        return self._fill(names, create)",
        "",
        "    def referees(self, names):",
        "        def create(name):",
        "            return 3",
        "        return self._fill(names, create)",
      ],
    })).toEqual([
      "Roster._fill@3 create -> Roster.clubs.create INFERRED",
      "Roster._fill@3 create -> Roster.players.create INFERRED",
      "Roster._fill@3 create -> Roster.referees.create INFERRED",
    ]);
  });

  it("a callee of another file too, beside the module's own function of the name, by a first or a later call", async () => {
    expect(await flowsOf({
      "runner.js": ["export function runAll(items, run) {", "  return items.map((item) => run(item));", "}"],
      "table.js": [
        'import { runAll } from "./runner.js";',
        "export function rows(list) {",
        "  function run(x) { return x + 1; }",
        "  return runAll(list, run);",
        "}",
        "export function cells(list) {",
        "  function run(x) { return x + 2; }",
        "  return runAll(list, run);",
        "}",
        "function run(x) { return x; }",
        "export function idle() { return run(3); }",
        "export function columns(list) {",
        "  function label(x) { return x; }",
        "  function run(x) { return x + 3; }",
        "  runAll(list, label);",
        "  return runAll(list, run);",
        "}",
      ],
    })).toEqual([
      "runAll@2 run -> cells.run INFERRED",
      "runAll@2 run -> columns.label INFERRED",
      "runAll@2 run -> columns.run INFERRED",
      "runAll@2 run -> rows.run INFERRED",
    ]);
  });

  it("a call another pass links to the same function keeps one row (real-repo FP)", async () => {
    // Every caller of `read` states the one function, which the pass over agreeing callers links too.
    const links = await linksOf({
      "reader.js": ["export function read(spell, n) { return spell(n); }"],
      "score.js": [
        "export class Score { static parse(n) { return n; } }",
        "export function readCup() { class Score { static parse(n) { return n + 1; } } return Score.parse(4); }",
        "function parseAll() { const go = (n) => n; return go(1); }",
        "export function go(n) { return n; }",
      ],
      "page.js": [
        'import { Score } from "./score.js";',
        'import { read } from "./reader.js";',
        "export function readScore(n) { return read(Score.parse, n); }",
      ],
    });
    expect(links.filter((l) => l.callName === "spell")).toHaveLength(1);
  });

  it("a wrapper's result runs the function this call handed in, never another test's (real-repo FP)", async () => {
    expect(await flowsOf({
      "badge.py": [
        "def with_badge(view, info):",
        "    if info.version:",
        "        def stamped(request):",
        "            return view(request)",
        "        return stamped",
        "    return view",
        "",
        "def with_info(view, info):",
        "    return with_badge(view, info)",
      ],
      "test_badge.py": [
        "import badge",
        "",
        "def test_home(info):",
        "    def view(request):",
        "        return 1",
        "    wrapped = badge.with_badge(view, info)",
        "    assert wrapped(None) == 1",
        "",
        "def test_away(info):",
        "    def view(request):",
        "        return 2",
        "    wrapped = badge.with_info(view, info)",
        "    assert wrapped(None) == 2",
      ],
    })).toEqual([
      "test_away@13 wrapped -> test_away.view INFERRED",
      "test_away@13 wrapped -> with_badge.stamped INFERRED",
      "test_home@7 wrapped -> test_home.view INFERRED",
      "test_home@7 wrapped -> with_badge.stamped INFERRED",
    ]);
  });

  it("a picker's result runs what this call offered it, whatever the names; a later call of it keeps its value", async () => {
    expect(await flowsOf({
      "kickoff.js": [
        "function pick(flag, one, other) { return flag ? one : other; }",
        "function whistle() {}",
        "function anthem() {}",
        "function cheer() {}",
        "export function home(flag) {",
        "  const start = pick(flag, whistle, anthem);",
        "  start();",
        "}",
        "export function away(flag) {",
        "  let start = pick(flag, whistle, whistle);",
        "  start();",
        "  start = pick(flag, cheer, cheer);",
        "  start();",
        "}",
      ],
    })).toEqual([
      "away@11 start -> cheer INFERRED",
      "away@11 start -> whistle INFERRED",
      "home@7 start -> anthem INFERRED",
      "home@7 start -> whistle INFERRED",
    ]);
  });
});

/**
 * `trade…(slot, cb)` gives back what was stored before and stores `cb`: the store outlives the run, so what comes back
 * may be the function another caller handed in. `same(cb)` gives back what this caller handed in, whatever local it goes through.
 */
describe("value-flow: a store that outlives the run of the function that makes it", () => {
  const ways: Array<[what: string, file: string, lines: string[]]> = [
    ["an element, a keyed entry and a member of a parameter, a member of the receiver", "bench.js", [
      "function whistle() {}",
      "function anthem() {}",
      "function tradeList(list, cb) { list.push(cb); return list[0]; }",
      'function tradeEntry(table, cb) { const old = table["kick"]; table["kick"] = cb; return old; }',
      "function tradeMember(board, cb) { const old = board.kick; board.kick = cb; return old; }",
      "const bench = { trade(cb) { const old = this.kick; this.kick = cb; return old; } };",
      "export function home(x) { tradeList(x, whistle); tradeEntry(x, whistle); tradeMember(x, whistle); bench.trade(whistle); }",
      "export function awayList(x) { const last = tradeList(x, anthem); last(); }",
      "export function awayEntry(x) { const last = tradeEntry(x, anthem); last(); }",
      "export function awayMember(x) { const last = tradeMember(x, anthem); last(); }",
      "export function awayReceiver() { const last = bench.trade(anthem); last(); }",
      "function same(cb) { const held = cb; return held; }",
      "export function homeSame() { const got = same(whistle); got(); }",
      "export function awaySame() { const got = same(anthem); got(); }",
    ]],
    ["a C static local, a pointer's target, an element and a member of a parameter", "bench.c", [
      "typedef void (*kick_fn)(void);",
      "struct board { kick_fn on_kick; };",
      "static void whistle(void) {}",
      "static void anthem(void) {}",
      "kick_fn trade_static(kick_fn cb) { static kick_fn last; kick_fn old = last; last = cb; return old; }",
      "kick_fn trade_target(kick_fn *slot, kick_fn cb) { kick_fn old = *slot; *slot = cb; return old; }",
      "kick_fn trade_element(kick_fn slots[], kick_fn cb) { kick_fn old = slots[0]; slots[0] = cb; return old; }",
      "void home(kick_fn *x) {",
      "  trade_static(whistle);",
      "  trade_target(x, whistle);",
      "  trade_element(x, whistle);",
      "}",
      "void away_static(void) { kick_fn last = trade_static(anthem); last(); }",
      "void away_target(kick_fn *x) { kick_fn last = trade_target(x, anthem); last(); }",
      "void away_element(kick_fn *x) { kick_fn last = trade_element(x, anthem); last(); }",
      "kick_fn same(kick_fn cb) { kick_fn held = cb; return held; }",
      "void home_same(void) { kick_fn got = same(whistle); got(); }",
      "void away_same(void) { kick_fn got = same(anthem); got(); }",
    ]],
    ["a C++ reference parameter", "bench.cpp", [
      "#include <functional>",
      "using Kick = std::function<void()>;",
      "void whistle() {}",
      "void anthem() {}",
      "Kick trade(Kick& slot, Kick cb) { Kick old = slot; slot = cb; return old; }",
      "void home(Kick& x) { trade(x, whistle); }",
      "void away(Kick& x) { Kick last = trade(x, anthem); last(); }",
      "Kick same(Kick cb) { Kick held = cb; return held; }",
      "void homeSame() { Kick got = same(whistle); got(); }",
      "void awaySame() { Kick got = same(anthem); got(); }",
    ]],
    ["a Go pointer's target", "bench.go", [
      "package league",
      "func whistle() {}",
      "func anthem()  {}",
      "func trade(slot *func(), cb func()) func() {",
      "\told := *slot",
      "\t*slot = cb",
      "\treturn old",
      "}",
      "func home(x *func()) {",
      "\ttrade(x, whistle)",
      "}",
      "func away(x *func()) {",
      "\tlast := trade(x, anthem)",
      "\tlast()",
      "}",
      "func same(cb func()) func() {",
      "\theld := cb",
      "\treturn held",
      "}",
      "func homeSame() {",
      "\tgot := same(whistle)",
      "\tgot()",
      "}",
      "func awaySame() {",
      "\tgot := same(anthem)",
      "\tgot()",
      "}",
    ]],
    ["a Rust mutable reference's target", "bench.rs", [
      "fn whistle() {}",
      "fn anthem() {}",
      "fn trade(slot: &mut fn(), cb: fn()) -> fn() { let old = *slot; *slot = cb; old }",
      "fn home(x: &mut fn()) { trade(x, whistle); }",
      "fn away(x: &mut fn()) { let last = trade(x, anthem); last(); }",
      "fn same(cb: fn()) -> fn() { let held = cb; held }",
      "fn home_same() { let got = same(whistle); got(); }",
      "fn away_same() { let got = same(anthem); got(); }",
    ]],
    ["a Swift inout parameter", "bench.swift", [
      "func whistle() {}",
      "func anthem() {}",
      "func trade(_ slot: inout () -> Void, _ cb: @escaping () -> Void) -> () -> Void { let old = slot; slot = cb; return old }",
      "func home(x: inout () -> Void) { _ = trade(&x, whistle) }",
      "func away(x: inout () -> Void) { let last = trade(&x, anthem); last() }",
      "func same(_ cb: @escaping () -> Void) -> () -> Void { let held = cb; return held }",
      "func homeSame() { let got = same(whistle); got() }",
      "func awaySame() { let got = same(anthem); got() }",
    ]],
    ["a C# ref parameter", "Bench.cs", [
      "using System;",
      "class Bench {",
      "  static void whistle() {}",
      "  static void anthem() {}",
      "  static Action trade(ref Action slot, Action cb) { var old = slot; slot = cb; return old; }",
      "  static void home(ref Action x) { trade(ref x, whistle); }",
      "  static void away(ref Action x) { var last = trade(ref x, anthem); last(); }",
      "  static Action same(Action cb) { var held = cb; return held; }",
      "  static void homeSame() { var got = same(whistle); got(); }",
      "  static void awaySame() { var got = same(anthem); got(); }",
      "}",
    ]],
    ["a PHP static local, a global and a reference parameter", "bench.php", [
      "<?php",
      "function whistle() {}",
      "function anthem() {}",
      "function tradeStatic($cb) { static $kept = null; $old = $kept; $kept = $cb; return $old; }",
      "function tradeGlobal($cb) { global $kick; $old = $kick; $kick = $cb; return $old; }",
      "function tradeReference(&$slot, $cb) { $old = $slot; $slot = $cb; return $old; }",
      "function home($x) { tradeStatic(whistle(...)); tradeGlobal(whistle(...)); tradeReference($x, whistle(...)); }",
      "function awayStatic() { $last = tradeStatic(anthem(...)); $last(); }",
      "function awayGlobal() { $last = tradeGlobal(anthem(...)); $last(); }",
      "function awayReference($x) { $last = tradeReference($x, anthem(...)); $last(); }",
      "function same($cb) { $held = $cb; return $held; }",
      "function homeSame() { $got = same(whistle(...)); $got(); }",
      "function awaySame() { $got = same(anthem(...)); $got(); }",
    ]],
    ["a Python list and mapping", "bench.py", [
      "def whistle(): pass",
      "def anthem(): pass",
      "def trade_list(slots, cb):",
      "    slots.append(cb)",
      "    return slots[0]",
      "def trade_entry(table, key, cb):",
      "    old = table[key]",
      "    table[key] = cb",
      "    return old",
      "def home(x):",
      "    trade_list(x, whistle)",
      "    trade_entry(x, 1, whistle)",
      "def away_list(x):",
      "    last = trade_list(x, anthem)",
      "    last()",
      "def away_entry(x):",
      "    last = trade_entry(x, 1, anthem)",
      "    last()",
      "def same(cb):",
      "    held = cb",
      "    return held",
      "def home_same():",
      "    got = same(whistle)",
      "    got()",
      "def away_same():",
      "    got = same(anthem)",
      "    got()",
    ]],
  ];

  it.each(ways)("%s", async (_what, file, lines) => {
    const flows = (await flowsOf({ [file]: lines })).map((l) => l.replace(/Bench\./g, "").replace(/@\d+/, ""));
    const snake = lines.some((l) => l.includes("home_same"));
    const aways = lines.flatMap((l) => /\b(away_?(?!_?same)\w*)\s*\(/i.exec(l)?.[1] ?? []);
    expect(flows).toEqual([
      ...aways.flatMap((name) => [`${name} last -> anthem INFERRED`, `${name} last -> whistle INFERRED`]),
      `${snake ? "away_same" : "awaySame"} got -> anthem INFERRED`,
      `${snake ? "home_same" : "homeSame"} got -> whistle INFERRED`,
    ].sort());
  });

  it("a member of a local's object: this call's function, and another's only as a guess", async () => {
    expect(await flowsOf({
      "kit.js": [
        "function bundle(view) { const kit = {}; kit.run = view; return kit.run; }",
        "export function home() { function view() {} const got = bundle(view); got(); }",
        "export function away() { function view() {} const got = bundle(view); got(); }",
      ],
    })).toEqual([
      "away@3 got -> away.view INFERRED",
      "away@3 got -> home.view AMBIGUOUS",
      "home@2 got -> away.view AMBIGUOUS",
      "home@2 got -> home.view INFERRED",
    ]);
  });
});
