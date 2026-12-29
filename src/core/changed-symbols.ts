import { readFile } from "fs/promises";
import { dirname, join } from "path";
import { readFileSides, type AnalyzedSide } from "./analyzed-side.js";
import { byOrdinal } from "./ordinal.js";
import { insideRoot } from "./inside-root.js";
import { compareExtractorVersions } from "./manifest.js";
import { grouped } from "./grouped.js";
import type { Confidence, FileAnalysis, ImportInfo, ProjectAnalysis, SymbolLink } from "../types/analysis.js";
import { GIT_SAFE_DIFF, execGit } from "./git-safe.js";
import { dependentsOf, importersOf } from "./importers.js";
import { manifestFor } from "../extractors/registry.js";
import { bareSymbol, functionIds, lastPartStart } from "./owner-paths.js";
import { stateNode, usageGate } from "./symbol-graph.js";
import { ownValue } from "../extractors/shared/own-value.js";
import { engineCheck, requireEngine } from "./engine-switch.js";
import { parseJson } from "./cut-text.js";

/** New-side line ranges a diff changed, per project-relative file (1-based, inclusive). */
export type ChangedHunks = Map<string, Array<[number, number]>> & {
  /**
   * Lines a diff deleted outright (no line added in their place), per file, as OLD-side
   * ranges. They are the function's that held them on the old side, never a neighbour's
   * on the new one — see `symbolsInHunks`.
   */
  deleted?: Map<string, Array<[number, number]>>;
  /**
   * The old side of a diff parsed for the new side: deletes/edits as their old-side lines, a
   * pure insertion as the line it follows. The Map itself stays new-side for patch coverage;
   * `symbolsInHunks` reads `pairs` where there are any.
   */
  old?: Map<string, Array<[number, number]>>;
  /** Every hunk with both its sides, in file order: what `symbolsInHunks` judges each side's lines by. */
  pairs?: Map<string, HunkPair[]>;
  /** The object ids the diff states for a file's two sides; null where the file does not exist on that side. */
  blobs?: Map<string, { old?: string | null; new?: string | null }>;
};

/** 1-based, inclusive. An empty range is the gap between two lines: `[k + 1, k]` lies after line `k`. */
type LineRange = [number, number];

/** One hunk: the lines it takes from the old side and those it puts on the new one; one of them is empty for a pure insertion or deletion. */
export interface HunkPair {
  old: LineRange;
  new: LineRange;
  /** The side's lines are all blank, or the last of them is (absent: neither, or the diff's text was not read). */
  oldBlank?: "all" | "last";
  newBlank?: "all" | "last";
}

const isGap = ([s, e]: LineRange): boolean => e < s;

/** Whether one of `ranges` holds a line of `from..to`. */
const touches = (ranges: readonly LineRange[], from: number, to = from): boolean => ranges.some(([a, b]) => a <= to && b >= from);

/**
 * Parse `git diff -U0` output into changed line ranges of the NEW side (or,
 * with `side: "old"`, of the old one — for an edit not made yet, judged
 * against the analysis of the file as it is). A pure deletion on the new
 * side (`+12,0`) has no new line to mark — git's `12` is the line BEFORE the
 * gap, which may be the previous function's last line — so it is kept apart
 * as the old-side lines removed (`deleted`); every hunk that touches old lines
 * also records those ranges on `old` for symbol matching. A pure insertion on
 * the old side marks the line it follows.
 */
/** A git C-quoted path (`"spill\\303\\251.ts"`) as the file name it spells; any other text unchanged. */
export function unquoteGitPath(text: string): string {
  if (text.length < 2 || !text.startsWith('"') || !text.endsWith('"')) return text;
  const bytes: number[] = [];
  const named: Record<string, number> = { a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11 };
  // By character: half of an emoji has no bytes of its own.
  const body = [...text.slice(1, -1)];
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c !== "\\") {
      bytes.push(...Buffer.from(c, "utf8"));
      continue;
    }
    const n = body[++i] ?? "";
    if (/[0-7]/.test(n)) {
      const oct = /^[0-7]{1,3}/.exec(body.slice(i, i + 3).join(""))![0];
      bytes.push(parseInt(oct, 8) & 0xff);
      i += oct.length - 1;
    } else if (Object.hasOwn(named, n)) bytes.push(ownValue(named, n)!);
    else bytes.push(...Buffer.from(n, "utf8"));
  }
  return Buffer.from(bytes).toString("utf8");
}

/** The prefix pair a `diff --git` line states: `a/x b/x`, or mnemonic `i/x w/x`; none for `--no-prefix` (`x x`). */
function prefixPair(rest: string): [string, string] | null {
  const m = /^("(?:[^"\\]|\\.)*"|\S+) ("(?:[^"\\]|\\.)*"|\S+)$/.exec(rest);
  if (!m) return ["a/", "b/"];
  const x = unquoteGitPath(m[1]!);
  const y = unquoteGitPath(m[2]!);
  const px = /^[a-z0-9]\//.exec(x)?.[0];
  const py = /^[a-z0-9]\//.exec(y)?.[0];
  if (px && py && x.slice(2) === y.slice(2) && px !== py) return [px, py];
  // `x x` with no prefix on either side: the paths are whole (a `b/` directory keeps its name).
  if (x === y) return null;
  return ["a/", "b/"];
}

export function parseUnifiedHunks(diff: string, side: "new" | "old" = "new"): ChangedHunks {
  const out: ChangedHunks = new Map();
  let file: string | null = null;
  let oldFile: string | null = null;
  let gone = false;
  // A `--- x` / `+++ x` pair is a file header; a lone body line that reads that way (a removed `-- x` comment) is not.
  const lines = diff.split("\n");
  let headerOpen = false;
  let prefixes: [string, string] | null = ["a/", "b/"];
  let ids: [string, string] | null = null;
  const strip = (p: string, pre: string | undefined): string => (pre && p.startsWith(pre) ? p.slice(pre.length) : p);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith("diff --git ")) {
      prefixes = prefixPair(line.slice(11));
      ids = null;
      continue;
    }
    const index = /^index ([0-9a-f]+)\.\.([0-9a-f]+)/.exec(line);
    if (index) {
      ids = [index[1]!, index[2]!];
      continue;
    }
    if (line.startsWith("--- ") && lines[i + 1]?.startsWith("+++ ")) {
      headerOpen = true;
      const p = unquoteGitPath(line.slice(4).trim());
      oldFile = p === "/dev/null" ? null : strip(p, prefixes?.[0]);
      continue;
    }
    if (headerOpen && line.startsWith("+++ ")) {
      headerOpen = false;
      const p = unquoteGitPath(line.slice(4).trim());
      gone = p === "/dev/null" && oldFile !== null && side === "new";
      file = p === "/dev/null" ? (gone ? oldFile : null) : strip(p, prefixes?.[1]);
      if (file) (out.blobs ??= new Map()).set(file, { ...(oldFile === null ? { old: null } : ids ? { old: ids[0] } : {}), ...(gone ? { new: null } : ids ? { new: ids[1] } : {}) });
      continue;
    }
    const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!m || !file) continue;
    const oldStart = Number(m[1]);
    const oldCount = m[2] === undefined ? 1 : Number(m[2]);
    const newStart = Number(m[3]);
    const newCount = m[4] === undefined ? 1 : Number(m[4]);
    // The hunk's own text, where it is there whole (`-U0`): its lines are never read as headers.
    const body = hunkBody(lines, i + 1, oldCount, newCount);
    if (body) i = body.end;
    const pairs = (out.pairs ??= new Map());
    (pairs.get(file) ?? pairs.set(file, []).get(file)!).push({
      old: oldCount ? [oldStart, oldStart + oldCount - 1] : [oldStart + 1, oldStart],
      new: newCount ? [newStart, newStart + newCount - 1] : [newStart + 1, newStart],
      ...(body?.old ? { oldBlank: body.old } : {}),
      ...(body?.new ? { newBlank: body.new } : {}),
    });
    const [start, count] = side === "old" ? [oldStart, oldCount] : [newStart, newCount];
    // When reading the new side, record old-side ranges for symbol matching:
    // deletes/edits as the lines they touched; a pure insertion as the line it follows.
    if (side === "new") {
      const old = (out.old ??= new Map());
      const match: [number, number] =
        oldCount > 0
          ? [oldStart, oldStart + oldCount - 1]
          : [Math.max(1, oldStart), Math.max(1, oldStart)];
      (old.get(file) ?? old.set(file, []).get(file)!).push(match);
    }
    // A deleted file (`+++ /dev/null`) is keyed by its old path and carries its old lines on `old` only: they are
    // lines of the analysed side, no new-side lines (patch coverage reads the Map itself).
    if (gone) continue;
    if (count === 0 && side === "new") {
      if (oldCount > 0) {
        const deleted = (out.deleted ??= new Map());
        (deleted.get(file) ?? deleted.set(file, []).get(file)!).push([oldStart, oldStart + oldCount - 1]);
      }
      continue;
    }
    const range: [number, number] = count === 0 ? [Math.max(1, start), Math.max(1, start)] : [start, start + count - 1];
    (out.get(file) ?? out.set(file, []).get(file)!).push(range);
  }
  return out;
}

/** The text of a `-U0` hunk from `lines[at]` on: the last line it takes, and which side's lines are blank. Null when it is not there whole. */
function hunkBody(lines: readonly string[], at: number, oldCount: number, newCount: number): { end: number; old?: HunkPair["oldBlank"]; new?: HunkPair["newBlank"] } | null {
  let i = at;
  const run = (sign: string, count: number): HunkPair["oldBlank"] | null | undefined => {
    let blank = 0;
    let last = false;
    for (let n = 0; n < count; n++, i++) {
      const line = lines[i];
      if (line === undefined || line[0] !== sign) return null;
      last = line.trim().length === 1;
      if (last) blank++;
    }
    if (lines[i]?.startsWith("\\")) i++;
    return count > 0 && blank === count ? "all" : last ? "last" : undefined;
  };
  const old = run("-", oldCount);
  if (old === null) return null;
  const now = run("+", newCount);
  return now === null ? null : { end: i - 1, old, new: now };
}

/** A function or method a diff changed, named the way call links name it (`Class.method`). */
export interface ChangedSymbol {
  file: string;
  /** As the analysis spells it, with its lines there; for an `absent` one, as the side of the change that holds it does. */
  symbol: string;
  line: number;
  endLine: number;
  /**
   * The analysis does not hold the function: the change adds it (analyzed before the change), or removes it (analyzed
   * after it), or `unknown` where it read neither side and cannot tell. Nothing is known of its callers.
   */
  absent?: "added" | "removed" | "unknown";
  /** The analysis read neither side of the change in this file: the name is right, its lines and callers are of another version. */
  uncertain?: true;
}

/**
 * A class or interface a diff changed outside any of its methods (a field, a required member, its
 * heritage line): the type is what the change touches, not a function.
 */
export interface ChangedClass {
  file: string;
  name: string;
  kind: "class" | "interface" | "enum" | "type";
  /** Declared for its subclasses to complete (`ClassInfo.abstract`, or an interface). */
  interfaceLike: boolean;
  line: number;
  endLine: number;
}

/**
 * What a change did to the members of a type `symbolsInHunks` reported at class level: names it added
 * and names it removed, re-typed or re-parameterized (`*`: the type itself is gone).
 */
export interface ClassChange extends ChangedClass {
  /** A property was among the added members (a new required field breaks what builds the type). */
  addedField?: boolean;
  added: string[];
  changed: string[];
}

/** What `symbolsInHunks` reads of a file: its spans, where its import block is, and whether it hands imports on. */
export type HunkSpans = Pick<FileAnalysis, "functions" | "classes"> & {
  imports?: ReadonlyArray<{ line: number }>;
  /** The names the file forwards from what it imports (a re-export, or an export named like an import): an edit to its imports can change what it offers them. */
  reexports?: string[];
  /** The file's language: whether its plugin states module-level names decides how the lines above a function are read. */
  language?: FileAnalysis["language"];
  /** The names the file binds at its top level and the lines each owns (`FileAnalysis.moduleNames`). */
  moduleNames?: ReadonlyArray<{ name: string; line: number; endLine: number }>;
  /** `FileAnalysis.inlineModules`: the module blocks whose functions an id spells through them. */
  inlineModules?: FileAnalysis["inlineModules"];
};

/** What a change's two sides hold, where both were read: `symbolsInHunks` without it has the analyzed file alone. */
export interface HunkSides {
  /** The old side's spans, per file. */
  before: ReadonlyMap<string, HunkSpans>;
  /** The new side's. */
  now: ReadonlyMap<string, HunkSpans>;
  /** Which side the analysis read. */
  analyzed: (file: string) => AnalyzedSide;
}

/** Where a line of one side is on the other: the line an unchanged one is there, or the hunk (its index in `pairs`) that holds it. */
function lineAcross(pairs: readonly HunkPair[], from: "old" | "new"): (line: number) => { line: number } | { hunk: number } {
  const to = from === "old" ? "new" : "old";
  const at = pairs.map((p, hunk) => ({ hunk, start: p[from][0], end: p[from][1], next: p[to][1] - p[from][1] })).sort((a, b) => a.start - b.start || a.end - b.end);
  return (line) => {
    let lo = 0;
    let hi = at.length;
    // The last hunk that starts at or before the line (a gap `[k + 1, k]` lies before line `k + 1`).
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (at[mid]!.start <= line) lo = mid + 1;
      else hi = mid;
    }
    const last = at[lo - 1];
    if (!last) return { line };
    return line <= last.end ? { hunk: last.hunk } : { line: line + last.next };
  };
}

/** A function of one side, with what finds it again on another. */
interface SpanFn extends ChangedSymbol {
  /** Its id with no line number in it: a callback is named by the line it stands on (`<watch@12>`), which every edit above it moves. */
  key: string;
  /** Its own name so, under its class's: what an overload keeps when its parameter types, which the id spells, change. */
  own: string;
  /** The id holds a line, so one of the same spelling elsewhere need not be this function. */
  namedByLine: boolean;
}

/** A name without the line an extractor writes into the name of what has none (`<watch@12>`, `example at line 12`). */
const lineless = (name: string): string => name.replace(/(@|\bat line )\d+(?=[>#.]|$)/g, "$1");

/** One file's spans, with what judging many hunks against them needs once. */
interface SideSpans {
  spans: HunkSpans;
  fns: SpanFn[];
  types: ChangedClass[];
  byLine: Map<number, SpanFn[]>;
  /** The functions of each `SpanFn.key`, in line order. */
  byKey: Map<string, SpanFn[]>;
  /** First and last line of the file's import block. */
  imports: LineRange | null;
}

function sideSpans(file: string, a: HunkSpans): SideSpans {
  const types: ChangedClass[] = a.classes
    .filter((c) => c.endLine >= c.line)
    .map((c) => ({ file, name: c.name, kind: c.kind ?? "class", interfaceLike: c.kind === "interface" || !!c.abstract, line: c.line, endLine: c.endLine }));
  // Named as the links name them (`Cup.League.Table.rank`).
  const fns: SpanFn[] = functionIds(a)
    .filter(({ fn, owner }) => (owner || fn.name !== "<setup>") && fn.endLine >= fn.line)
    .map(({ symbol, fn, owner }) => {
      const key = lineless(symbol);
      return { file, symbol, line: fn.line, endLine: fn.endLine, key, own: lineless(owner ? `${owner.name}.${fn.name}` : fn.name), namedByLine: key !== symbol };
    });
  // Only top-level imports bound the block: an import inside a function or type body would stretch it
  // over every module-level line above it (a constant edited there must keep its importers).
  let imports: LineRange | null = null;
  if (a.functions.length || a.classes.length) {
    const bodies = [...fns, ...types];
    for (const { line } of a.imports ?? []) {
      if (bodies.some((x) => x.line < line && line <= x.endLine)) continue;
      imports = imports ? [Math.min(imports[0], line), Math.max(imports[1], line)] : [line, line];
    }
  }
  return { spans: a, fns, types, byLine: grouped(fns, (f) => f.line), byKey: grouped([...fns].sort((x, y) => x.line - y.line), (f) => f.key), imports };
}

/**
 * The functions both sides of a change hold, one to one, each mapped to the other's: first those of one name whose
 * first line is the same unchanged line, or stands in the same hunk (an edited signature), then what is left of a name
 * in line order (moved in the file). An unchanged first line alone says nothing, it may be an annotation above a method
 * that was replaced; and a callback named by its line is never matched by that name alone.
 */
function twinFunctions(old: SideSpans, next: SideSpans, pairs: readonly HunkPair[]): Map<SpanFn, SpanFn> {
  const twins = new Map<SpanFn, SpanFn>();
  const pair = (o: SpanFn, n: SpanFn | undefined): void => {
    if (n) twins.set(o, n).set(n, o);
  };
  const free = (fns: readonly SpanFn[]): SpanFn[] => fns.filter((f) => !twins.has(f));
  // Where a first line is on both sides: the new side's line, or the hunk that holds it.
  const toNew = lineAcross(pairs, "old");
  const toOld = lineAcross(pairs, "new");
  const oldPlace = (line: number): string => {
    const at = toNew(line);
    return "hunk" in at ? `hunk ${at.hunk}` : `${at.line}`;
  };
  const newPlace = (line: number): string => {
    const at = toOld(line);
    return "hunk" in at ? `hunk ${at.hunk}` : `${line}`;
  };
  for (const name of [(f: SpanFn) => f.key, (f: SpanFn) => f.own]) {
    const there = grouped(free(next.fns), (f) => `${newPlace(f.line)}\0${name(f)}`);
    for (const [at, fns] of grouped(free(old.fns), (f) => `${oldPlace(f.line)}\0${name(f)}`)) fns.forEach((o, i) => pair(o, there.get(at)?.[i]));
  }
  for (const [key, fns] of old.byKey) {
    if (fns[0]!.namedByLine) continue;
    const there = free(next.byKey.get(key) ?? []);
    free(fns).forEach((o, i) => pair(o, there[i]));
  }
  return twins;
}

/**
 * The functions of an analysis that read neither side, for those of one side: by name, the n-th of a name for the n-th
 * where both hold as many. Else the first, but none for a callback named by its line: which one it is, nothing says.
 */
function namedIn(held: SideSpans, side: SideSpans): Map<SpanFn, SpanFn> {
  const out = new Map<SpanFn, SpanFn>();
  for (const [key, fns] of side.byKey) {
    const there = held.byKey.get(key);
    if (there && (there.length === fns.length || !fns[0]!.namedByLine)) fns.forEach((f, i) => out.set(f, there.length === fns.length ? there[i]! : there[0]!));
  }
  return out;
}

const inImportBlock = ({ imports }: SideSpans, [s, e]: LineRange): boolean => !!imports && s >= imports[0] && e <= imports[1];

const innermost = <T extends { line: number; endLine: number }>(spans: readonly T[], [s, e]: LineRange): T | undefined =>
  spans.filter((sp) => sp.line <= e && sp.endLine >= s).sort((x, y) => x.endLine - x.line - (y.endLine - y.line))[0];

/**
 * The functions and methods whose spans the changed lines touch — the
 * innermost one for each hunk. Lines outside every span (imports, module
 * code, a whole new file) change the file, not a symbol: they are returned
 * as `moduleLevel`, and the file-level impact covers them.
 *
 * With the hunks' two sides (`ChangedHunks.pairs`) each side's lines are judged by that side's own spans (`sides`),
 * whichever of them the analysis read, and the functions found are then named as the analysis names them: a function
 * is the same one across the sides as `twinFunctions` pairs them. A pure insertion has lines on the
 * new side only, so what it changes on the old one is the function (or type) it lies strictly inside, never the
 * neighbour whose last line it follows; a pure deletion likewise. Without `sides` the analyzed file is the old side.
 * Hunks with no pairs (a hand-built range list) are matched by their old ranges, else as written.
 */
export function symbolsInHunks(
  analyses: ReadonlyMap<string, HunkSpans>,
  hunks: ChangedHunks,
  sides: HunkSides = { before: analyses, now: new Map(), analyzed: () => "unknown" },
): { symbols: ChangedSymbol[]; moduleLevel: string[]; classLevel: ChangedClass[]; moduleOnly: string[]; importOnly: string[]; forwarded: Map<string, string[]>; bound: Map<string, string[]> } {
  const bound = new Map<string, Set<string>>();
  const importOnly = new Set<string>();
  const forwarded = new Map<string, Set<string>>();
  const symbols = new Map<string, ChangedSymbol>();
  const moduleLevel = new Set<string>();
  // Hunks in a type's body but in none of its methods; and files with a hunk in neither a method nor a type.
  const classLevel = new Map<string, ChangedClass>();
  const moduleOnly = new Set<string>();
  const reported = new Set<string>();
  // Symbols whose row is the changed function itself, not another of its name.
  const exact = new Set<string>();
  const plain = ({ file, symbol, line, endLine }: ChangedSymbol): ChangedSymbol => ({ file, symbol, line, endLine });

  /** What the lines `s..e` of one side touch: its functions, handed to `hit`, else the file-level facts above. */
  const judge = (file: string, side: SideSpans, [s, e]: LineRange, blank: HunkPair["oldBlank"], hit: (fn: SpanFn) => void): void => {
    const { spans: a, fns, types } = side;
    const inner = innermost(fns, [s, e]);
    if (inner) {
      hit(inner);
      // A range that covers other functions whole (a deleted file, a block cut out) changes each of them, not just the smallest it touches.
      for (const fn of fns) if (fn !== inner && fn.line >= s && fn.endLine <= e) hit(fn);
      return;
    }
    // Blank lines outside every function say nothing beside another edit of the file, but for those inside a
    // module-level name's text (its lines run on over the blank ones below it, which are not).
    if (blank === "all" && !a.moduleNames?.some((n) => n.line < s && e < n.endLine)) return;
    // A range wholly inside the lines of module-level names changes those names: the files that import them are
    // the ones to look at. This is judged before the import block, so a constant between two imports is a constant.
    const owned = ownedNames(a.moduleNames, s, e);
    if (owned) {
      const set = bound.get(file) ?? bound.set(file, new Set()).get(file)!;
      for (const n of owned) set.add(n);
      return;
    }
    // Edits inside the file's import block change what IT imports, not what it offers its importers —
    // unless the file declares nothing and is only a barrel of imports.
    const inImports = inImportBlock(side, [s, e]);
    // Lines right above a definition — a decorator written (or being written) there —
    // are that definition's: the change is to it, whoever calls it. A blank last line parts them from it. (Inside a type
    // they stay the type's: a member added between two others is judged by the type's comparison.) Only where the language's plugin states its module-level
    // names (`statesModuleNames`, the `moduleNames` hook): there a constant above a function is a name of its own, so the line is no constant.
    const below = blank || !(a.language && manifestFor(a.language)?.statesModuleNames) || inImports || types.some((t) => t.line <= s && e <= t.endLine) ? undefined : side.byLine.get(e + 1)?.[0];
    if (below) {
      hit(below);
      return;
    }
    moduleLevel.add(file);
    if (inImports) {
      importOnly.add(file);
      for (const n of a.reexports ?? []) (forwarded.get(file) ?? forwarded.set(file, new Set()).get(file)!).add(n);
      return;
    }
    const type = innermost(types, [s, e]);
    if (type) classLevel.set(`${file}::${type.name}`, type);
    else moduleOnly.add(file);
  };

  const fileLevel = (file: string): void => {
    moduleLevel.add(file);
    moduleOnly.add(file);
  };
  // A file whose diff only deletes lines has no entry in `hunks`: its deletions still count.
  const files = new Set([...hunks.keys(), ...(hunks.deleted?.keys() ?? []), ...(hunks.old?.keys() ?? [])]);
  for (const file of files) {
    const pairs = hunks.pairs?.get(file);
    if (!pairs) {
      const a = analyses.get(file);
      if (!a) {
        fileLevel(file);
        continue;
      }
      const side = sideSpans(file, a);
      for (const range of writtenRanges(hunks, file)) judge(file, side, range, undefined, (fn) => symbols.set(`${file}::${fn.symbol}`, plain(fn)));
      continue;
    }
    const before = sides.before.get(file);
    const now = sides.now.get(file);
    const analyzed = sides.analyzed(file);
    // A file the change adds whole is new to everybody, not a list of changed functions; and one the analysis
    // never held (left out of it) is nothing it can name functions of.
    if (hunks.blobs?.get(file)?.old === null || !(before || now) || (analyzed === "unknown" && !analyses.has(file))) {
      fileLevel(file);
      continue;
    }
    const old = before && sideSpans(file, before);
    const next = now && sideSpans(file, now);
    const held = analyzed === "new" ? next : analyzed === "other" ? (analyses.has(file) ? sideSpans(file, analyses.get(file)!) : undefined) : old;
    const twins = old && next ? twinFunctions(old, next, pairs) : new Map<SpanFn, SpanFn>();
    const [heldNew, heldOld] = analyzed === "other" && held ? [next && namedIn(held, next), old && namedIn(held, old)] : [];
    /** Reports a function one side's lines touch, under the name and lines the analysis has for it. */
    const report = (of: "old" | "new") => (fn: SpanFn): void => {
      const [was, is] = of === "old" ? [fn, twins.get(fn)] : [twins.get(fn), fn];
      const own = analyzed === "other" ? ((is && heldNew?.get(is)) ?? (was && heldOld?.get(was))) : analyzed === "new" ? is : was;
      // One of two definitions of a name: the analysis holds the name, by the other.
      const found = own ?? (fn.namedByLine ? undefined : held?.byKey.get(fn.key)?.[0]);
      const absent = analyzed === "other" && (fn.namedByLine || (is && was)) ? "unknown" : is ? "added" : "removed";
      const row: ChangedSymbol = found ? plain(found) : { ...plain(is ?? fn), absent };
      const key = `${file}::${row.symbol}`;
      reported.add(file);
      if (!own && exact.has(key)) return;
      if (own) exact.add(key);
      symbols.set(key, analyzed === "other" ? { ...row, uncertain: true } : row);
    };
    for (const pair of pairs) {
      if (!isGap(pair.old)) {
        if (old) judge(file, old, pair.old, pair.oldBlank, report("old"));
        else if (isGap(pair.new)) fileLevel(file);
      } else if (old) {
        const inside = innermost(old.fns, pair.old);
        const type = inside || pair.newBlank === "all" ? undefined : innermost(old.types, pair.old);
        if (inside) report("old")(inside);
        else if (type) {
          moduleLevel.add(file);
          classLevel.set(`${file}::${type.name}`, type);
        } else if (!next) judge(file, old, pair.old, pair.newBlank, report("old"));
      }
      if (!isGap(pair.new)) {
        if (next) judge(file, next, pair.new, pair.newBlank, report("new"));
        else if (!old) fileLevel(file);
      } else if (next) {
        const inside = innermost(next.fns, pair.new);
        if (inside) report("new")(inside);
      }
    }
    // Only such blank lines: the file's own change, as any other line outside a function.
    if (!moduleLevel.has(file) && !bound.has(file) && !reported.has(file)) fileLevel(file);
  }
  return {
    symbols: [...symbols.values()].sort((x, y) => byOrdinal(x.file, y.file) || x.line - y.line),
    moduleLevel: [...moduleLevel].sort(byOrdinal),
    classLevel: [...classLevel.values()].sort((x, y) => byOrdinal(x.file, y.file) || x.line - y.line),
    moduleOnly: [...moduleOnly].sort(byOrdinal),
    importOnly: [...importOnly].sort(byOrdinal),
    forwarded: new Map([...forwarded].map(([f, names]) => [f, [...names]])),
    bound: new Map([...bound].map(([f, names]) => [f, [...names].sort(byOrdinal)])),
  };
}

/**
 * The names whose lines contain all of `s..e`, or null when a line of the range belongs to none of them (a statement
 * that binds no name, a gap the extractor did not state). Lines must be covered without a hole.
 */
function ownedNames(spans: HunkSpans["moduleNames"], s: number, e: number): string[] | null {
  if (!spans?.length) return null;
  const hit = spans.filter((n) => n.line <= e && n.endLine >= s).sort((x, y) => x.line - y.line);
  if (!hit.length) return null;
  let covered = s - 1;
  for (const n of hit) {
    if (n.line > covered + 1) return null;
    covered = Math.max(covered, n.endLine);
  }
  return covered >= e ? [...new Set(hit.map((n) => n.name))] : null;
}

const RANK: Record<Confidence, number> = { EXTRACTED: 2, INFERRED: 1, AMBIGUOUS: 0 };
const weaker = (a: Confidence, b: Confidence): Confidence => (RANK[a] <= RANK[b] ? a : b);

/** A caller the changed symbols reach in reverse, how far, and how sure the weakest hop is. */
export interface SymbolCaller {
  file: string;
  symbol: string;
  line: number;
  depth: number;
  confidence: Confidence;
  /**
   * Where this caller stands with the change (impact only): `updated` — the
   * change edits it too; `covered` — a test calls it (`coveredBy`), or a
   * coverage report says its lines ran; `test` — it is a test itself;
   * `unverified` — neither, so nothing says it still works.
   */
  standing?: "updated" | "covered" | "test" | "unverified";
  /** The nearest test that calls it, when `standing` is `covered` by call. */
  coveredBy?: { file: string; symbol: string };
}

/**
 * Who calls the changed symbols, walking call links backwards: direct callers
 * (depth 1) and those 2–4 hops away, each with the weakest confidence along
 * its best path. A caller that is a route anchor (`route:POST /orders`) is
 * an affected route. Navigational links (interface → implementation fan-out)
 * are not calls and are not followed.
 */
export function reverseSymbolReach(
  links: readonly SymbolLink[],
  changed: readonly ChangedSymbol[],
  maxDepth = 4,
  /**
   * Whether the walk goes on from a caller it reached (`file::symbol`, never a changed symbol)
   * to that caller's own caller along `link` — false keeps a hub's many callers out.
   */
  follow?: (key: string, link: SymbolLink) => boolean,
): SymbolCaller[] {
  const callersOf = new Map<string, SymbolLink[]>();
  for (const l of links) {
    // An import's `(reference)` row names a file using a symbol, not a call.
    if (l.navigational || l.sourceSymbol.startsWith("(")) continue;
    const key = `${l.targetFile}::${l.targetSymbol}`;
    (callersOf.get(key) ?? callersOf.set(key, []).get(key)!).push(l);
  }
  // A caller above a shared child is one only through the bindings it states there (`SymbolLink.viaUsage`).
  const gate = usageGate(links);
  const best = new Map<string, SymbolCaller>();
  let frontier: Array<{ key: string; confidence: Confidence; state: string }> = changed.map((c) => ({ key: `${c.file}::${c.symbol}`, confidence: "EXTRACTED" as Confidence, state: "" }));
  const seen = new Set(frontier.map((f) => f.key));
  for (let depth = 1; depth <= maxDepth && frontier.length > 0; depth++) {
    const next: typeof frontier = [];
    for (const { key, confidence, state } of frontier) {
      for (const l of callersOf.get(key) ?? []) {
        if (depth > 1 && follow && !follow(key, l)) continue;
        const callerKey = `${l.sourceFile}::${l.sourceSymbol}`;
        const to = gate.active ? gate.reverse(state, key, callerKey) : "";
        if (to === null) continue;
        const conf = weaker(confidence, l.confidence ?? "INFERRED");
        const prev = best.get(callerKey);
        if (!prev || prev.depth > depth || (prev.depth === depth && RANK[conf] > RANK[prev.confidence])) {
          best.set(callerKey, { file: l.sourceFile, symbol: l.sourceSymbol, line: l.sourceLine, depth, confidence: conf });
        }
        const node = stateNode(callerKey, to);
        if (!seen.has(node)) {
          seen.add(node);
          next.push({ key: callerKey, confidence: conf, state: to });
        }
      }
    }
    frontier = next;
  }
  return [...best.values()].sort((x, y) => x.depth - y.depth || RANK[y.confidence] - RANK[x.confidence] || byOrdinal(x.file, y.file) || x.line - y.line);
}

/** What the impact reads of one file's analysis. (Functions keep their params: `signatureChanges` compares them.) */
function hunkSpans(a: FileAnalysis): HunkSpans {
  const imported = new Set((a.imports ?? []).flatMap((i) => [...i.specifiers, ...Object.keys(i.aliases ?? {})]));
  const reexports = (a.exports ?? []).filter((e) => e.kind === "re-export" || imported.has(e.name)).flatMap((e) => (e.sourceName ? [e.name, e.sourceName] : [e.name]));
  return { functions: a.functions ?? [], classes: a.classes ?? [], imports: (a.imports ?? []).map((i) => ({ line: i.line })), ...(a.language ? { language: a.language } : {}), ...(a.inlineModules?.length ? { inlineModules: a.inlineModules } : {}), ...(reexports.length ? { reexports } : {}), ...(a.moduleNames?.length ? { moduleNames: a.moduleNames } : {}) };
}

/** Read the per-file analyses of some files from an analysis directory (`<dir>/<file>.json`); missing ones are skipped. */
export async function loadFileAnalyses(analysisDir: string, files: readonly string[]): Promise<Map<string, HunkSpans>> {
  const out = new Map<string, HunkSpans>();
  await Promise.all(files.map(async (f) => {
    try {
      const a = parseJson(await readFile(join(analysisDir, `${f}.json`), "utf8")) as FileAnalysis;
      out.set(f, hunkSpans(a));
    } catch {
      // Not analyzed (new since the analysis, or not a source file).
    }
  }));
  return out;
}

/** A function whose callers a change can break: removed, moved, hidden, or its parameters or return type changed. */
export interface SignatureChange {
  file: string;
  symbol: string;
  line: number;
  /**
   * `moved`: gone from this file, and the change added the same function —
   * same name, same parameters — to exactly one other file (`movedTo`).
   */
  kind: "removed" | "moved" | "arity" | "param-type" | "visibility" | "return-type";
  /**
   * Required parameters before and after (`arity`); the parameters whose declared type changed, as
   * `name: Type` (`param-type`); the declared return types (`return-type`); `exported` and `private`
   * (`visibility` — no longer exported or public, so a caller in another file loses it).
   */
  before?: number | string;
  after?: number | string;
  /**
   * `removed`: a function the change added to the same file with the same parameters — possibly
   * the same function renamed. Callers still break; the fix is the new name.
   */
  renamedTo?: string;
  /** `moved`: the file the function now lives in. */
  movedTo?: string;
  /** Callers the analysis is sure of (EXTRACTED links). */
  callers: number;
  /**
   * Other files importing it by name (`removed`, `moved`, `visibility`): an import of a name the
   * file no longer exports breaks though nothing in the importer calls it. Absent when none does.
   */
  importers?: number;
  /**
   * Overrides of the method (below its class) the change leaves declaring the old signature
   * (`arity`, `param-type`, `return-type`): they no longer override what they meant to.
   */
  staleOverrides?: Array<{ file: string; symbol: string; line: number }>;
  /**
   * The change breaks those callers as they are written. For a move, only the
   * callers in files the change leaves alone: one it edits is taken to follow
   * the function to its new place.
   */
  breaking: boolean;
}

type Spans = HunkSpans;

/**
 * "removed (possibly renamed to placeOrder)", "moved to src/orders.ts", "1 → 2 required parameters",
 * "takes id: Uuid, was id: string", "no longer exported or public", "returns Order, was Order | null".
 */
export function describeSignatureChange(c: Pick<SignatureChange, "kind" | "before" | "after" | "renamedTo" | "movedTo">): string {
  if (c.kind === "removed") return c.renamedTo ? `removed (possibly renamed to ${c.renamedTo})` : "removed";
  if (c.kind === "moved") return `moved to ${c.movedTo}`;
  if (c.kind === "param-type") return `takes ${c.after}, was ${c.before}`;
  if (c.kind === "visibility") return "no longer exported or public";
  if (c.kind === "return-type") return `returns ${c.after}, was ${c.before}`;
  return `${c.before} → ${c.after} required parameters`;
}

/**
 * What a signature change leaves broken besides its callers, for a report line: "imported by 2 files",
 * "overridden by SportsCar.start (src/sports-car.ts:4), still on the old signature". Empty when nothing.
 */
export function signatureChangeTail(c: Pick<SignatureChange, "importers" | "staleOverrides">): string {
  const parts: string[] = [];
  if (c.importers) parts.push(`imported by ${c.importers} file${c.importers === 1 ? "" : "s"}`);
  const o = c.staleOverrides ?? [];
  if (o.length) {
    const shown = o.slice(0, 3).map((x) => `${x.symbol} (${x.file}:${x.line})`).join(", ");
    parts.push(`overridden by ${shown}${o.length > 3 ? ` and ${o.length - 3} more` : ""}, still on the old signature`);
  }
  return parts.join("; ");
}

/** Every function and method of a file by the name call links use, with its parameters. */
interface Signature {
  line: number;
  required: number;
  total: number;
  variadic: boolean;
  params: string;
  /** Each parameter's name and declared type as written, `type` null when it declares none. */
  typed: Array<{ name: string; type: string | null; key: string | null }>;
  returnType: string | null;
  returnKey: string | null;
  exported?: boolean;
}

function signatures(a: Spans): Map<string, Signature> {
  const out = new Map<string, Signature>();
  const add = (name: string, fn: { line: number; params?: Array<{ name: string; type?: string | null; defaultValue: string | null }>; returnType?: string | null; isExported?: boolean }) => {
    const params = (fn.params ?? []).filter((p) => p.name !== "self" && p.name !== "this" && p.name !== "cls");
    const variadic = params.some((p) => /^\.\.\.|^\*/.test(p.name));
    out.set(name, {
      line: fn.line,
      required: params.filter((p) => p.defaultValue === null && !/^\.\.\.|^\*|\?$/.test(p.name)).length,
      total: params.length,
      variadic,
      // What a rename keeps: the parameters' names and types, in order.
      params: params.map((p) => `${p.name}:${p.type ?? ""}`).join(","),
      returnType: fn.returnType?.trim().replace(/^:\s*/, "") || null,
      returnKey: normType(fn.returnType),
      typed: params.map((p) => ({ name: p.name, type: p.type?.trim() || null, key: normType(p.type) })),
      ...(typeof fn.isExported === "boolean" ? { exported: fn.isExported } : {}),
    });
  };
  for (const { symbol, fn, owner } of functionIds(a)) if (owner || fn.name !== "<setup>") add(symbol, fn);
  return out;
}

/**
 * The callbacks of `prev` that are named by their line (`<watch@12>`) and stand in `next` under another: the n-th of a
 * name for the n-th where both hold as many, `unsure` where some are left but not all. `keys` are the names met.
 */
function byLineAgain(prev: ReadonlyMap<string, Signature>, next: ReadonlyMap<string, Signature>): { now: Map<string, Signature>; unsure: Set<string>; keys: Set<string> } {
  const named = (side: ReadonlyMap<string, Signature>) => grouped([...side].filter(([name]) => lineless(name) !== name).sort(([, x], [, y]) => x.line - y.line), ([name]) => lineless(name));
  const now = new Map<string, Signature>();
  const unsure = new Set<string>();
  const was = named(prev);
  const is = named(next);
  for (const [key, rows] of was) {
    const there = is.get(key);
    if (!there) continue;
    rows.forEach(([name], i) => (there.length === rows.length ? now.set(name, there[i]![1]) : unsure.add(name)));
  }
  return { now, unsure, keys: new Set(was.keys()) };
}

/**
 * What a change does to the signatures callers depend on: the stored
 * analysis is the "before", a fresh parse of the working tree the "after".
 * A function that is gone, or whose required parameters changed, is
 * reported; it is `breaking` when a caller the analysis is sure of still
 * calls it (a removal) or calls it with a count the new signature no longer
 * accepts — the arity is judged by parameter count, since a call link does
 * not carry its arguments, so an added required parameter breaks and a
 * removed one with a default does not.
 */
export function signatureChanges(
  before: ReadonlyMap<string, Spans>,
  after: ReadonlyMap<string, Spans>,
  links: readonly SymbolLink[],
  options: {
    /** The overrides below each method of `before`, keyed `${file}::${Class.method}` (`overridesOfMethods`). */
    overrides?: ReadonlyMap<string, ReadonlyArray<{ file: string; symbol: string; line: number }>>;
    /**
     * Whether the diff edits a line (old side) of a file. A call on an edited line is rewritten by the same change,
     * so a removal or re-typing leaves it nothing to be stranded by; a function calling itself never counts.
     */
    edited?: (file: string, line: number) => boolean;
  } = {},
): SignatureChange[] {
  // Files importing each symbol by name, its own file aside.
  const importerFiles = new Map<string, Set<string>>();
  for (const l of links) {
    if (l.sourceSymbol !== "(reference)" || l.sourceFile === l.targetFile) continue;
    const key = `${l.targetFile}::${l.targetSymbol}`;
    (importerFiles.get(key) ?? importerFiles.set(key, new Set()).get(key)!).add(l.sourceFile);
  }
  const importersOf = (file: string, symbol: string) => importerFiles.get(`${file}::${symbol}`) ?? new Set<string>();
  const importerCount = (n: number) => (n ? { importers: n } : {});
  const sureCallers = new Map<string, number>();
  // A function handed on by name (`passes`) still needs to exist and be visible, but that site
  // passes it no arguments: only invoking callers judge an arity change.
  const sureInvokers = new Map<string, number>();
  const callerFiles = new Map<string, Set<string>>();
  // Callers the change itself leaves alone: the ones it can strand.
  const openCallers = new Map<string, number>();
  for (const l of links) {
    if (l.navigational || l.sourceSymbol.startsWith("(") || l.confidence !== "EXTRACTED") continue;
    const key = `${l.targetFile}::${l.targetSymbol}`;
    const rewritten = options.edited && ((l.sourceSymbol === l.targetSymbol && l.sourceFile === l.targetFile) || options.edited(l.sourceFile, l.sourceLine));
    if (!rewritten) openCallers.set(key, (openCallers.get(key) ?? 0) + 1);
    sureCallers.set(key, (sureCallers.get(key) ?? 0) + 1);
    if (l.relation !== "passes" && l.relation !== "decorates") sureInvokers.set(key, (sureInvokers.get(key) ?? 0) + 1);
    (callerFiles.get(key) ?? callerFiles.set(key, new Set()).get(key)!).add(l.sourceFile);
  }
  const before_ = new Map([...before].map(([file, spans]) => [file, signatures(spans)]));
  const after_ = new Map([...after].map(([file, spans]) => [file, signatures(spans)]));
  // Every function the change added, by name: one gone from its file may have moved to another.
  const addedTo = new Map<string, Array<{ file: string; sig: Signature }>>();
  for (const [file, next] of after_) {
    const prev = before_.get(file);
    for (const [name, sig] of next) {
      if (prev?.has(name)) continue;
      (addedTo.get(name) ?? addedTo.set(name, []).get(name)!).push({ file, sig });
    }
  }
  const out: SignatureChange[] = [];
  for (const [file, prev] of before_) {
    const next = after_.get(file);
    if (!next) continue;
    const again = byLineAgain(prev, next);
    // Functions the change added to this file: a removed one with the same parameters may be it, renamed.
    const added = [...next].filter(([name]) => !prev.has(name) && !again.keys.has(lineless(name)));
    const sameClass = (a: string, b: string) => a.slice(0, lastPartStart(a)) === b.slice(0, lastPartStart(b));
    for (const [symbol, sig] of prev) {
      // Some callbacks of the name are left and nothing says which: no statement about this one.
      if (again.unsure.has(symbol)) continue;
      const callers = sureCallers.get(`${file}::${symbol}`) ?? 0;
      const open = openCallers.get(`${file}::${symbol}`) ?? 0;
      const cur = again.now.get(symbol) ?? next.get(symbol);
      // The same function — name and parameters — added to exactly one other file: a move, not a removal.
      const moved = cur ? [] : (addedTo.get(symbol) ?? []).filter((m) => m.file !== file && m.sig.params === sig.params);
      const importers = importersOf(file, symbol);
      // Overrides the change leaves as they were: in a file it does not touch, or still declaring the old parameters.
      const stale = () => {
        const rows = (options.overrides?.get(`${file}::${symbol}`) ?? []).filter((o) => {
          const now = after_.get(o.file);
          if (!now) return true;
          const theirs = now.get(o.symbol);
          if (theirs) return shape(theirs) === shape(sig);
          // An overload's id follows its siblings (`Referee.blow(int)` is `Referee.blow` once it is alone): the method may
          // stand under an id the change made.
          const was = before_.get(o.file);
          return [...now].some(([id, s2]) => !was?.has(id) && bareSymbol(id) === bareSymbol(o.symbol) && shape(s2) === shape(sig));
        });
        return rows.length ? { staleOverrides: rows.map((o) => ({ file: o.file, symbol: o.symbol, line: o.line })) } : {};
      };
      if (moved.length === 1) {
        const stranded = [...(callerFiles.get(`${file}::${symbol}`) ?? []), ...importers].filter((f) => f !== file && !after.has(f));
        out.push({ file, symbol, line: sig.line, kind: "moved", movedTo: moved[0]!.file, callers, ...importerCount(importers.size), breaking: stranded.length > 0 });
      } else if (!cur) {
        // Only an unambiguous match: one added function, same class, same parameters (and some to compare).
        const twins = added.filter(([name, s2]) => sameClass(name, symbol) && s2.params === sig.params && (sig.total > 0 || s2.returnKey === sig.returnKey));
        out.push({ file, symbol, line: sig.line, kind: "removed", callers, ...importerCount(importers.size), breaking: open > 0 || importers.size > 0, ...(twins.length === 1 ? { renamedTo: twins[0]![0] } : {}) });
      } else if (cur.required !== sig.required && !cur.variadic) {
        const invokers = sureInvokers.get(`${file}::${symbol}`) ?? 0;
        const overrides = stale();
        out.push({ file, symbol, line: cur.line, kind: "arity", before: sig.required, after: cur.required, callers: invokers, ...overrides, breaking: (invokers > 0 && cur.required > sig.required) || !!overrides.staleOverrides });
      } else if (sig.exported === true && cur.exported === false) {
        // Callers in its own file keep it; the others lose it, and so does every file importing it.
        const outside = [...(callerFiles.get(`${file}::${symbol}`) ?? []), ...importers].filter((f) => f !== file);
        out.push({ file, symbol, line: cur.line, kind: "visibility", before: "exported", after: "private", callers, ...importerCount(importers.size), breaking: outside.length > 0 });
      } else if (typeChanges(sig, cur)) {
        // Same parameters by position, a declared type changed: a caller passes what the old one took.
        const { before: was, after: now } = typeChanges(sig, cur)!;
        const overrides = stale();
        out.push({ file, symbol, line: cur.line, kind: "param-type", before: was, after: now, callers, ...overrides, breaking: open > 0 || !!overrides.staleOverrides });
      } else if (sig.returnKey && cur.returnKey && sig.returnKey !== cur.returnKey) {
        // A caller that uses the result was written against the old type.
        const overrides = stale();
        out.push({ file, symbol, line: cur.line, kind: "return-type", before: sig.returnType ?? sig.returnKey, after: cur.returnType ?? cur.returnKey, callers, ...overrides, breaking: open > 0 || !!overrides.staleOverrides });
      }
    }
  }
  return out.sort((x, y) => Number(y.breaking) - Number(x.breaking) || byOrdinal(x.file, y.file) || x.line - y.line);
}

/**
 * The parameters whose declared type changed between two signatures of the same
 * arity, position by position, as `name: Type` lists; null when none did. A
 * parameter that declares no type on either side is not a change.
 */
function typeChanges(was: Signature, now: Signature): { before: string; after: string } | null {
  if (was.typed.length !== now.typed.length) return null;
  const before: string[] = [];
  const after: string[] = [];
  was.typed.forEach((p, i) => {
    const q = now.typed[i]!;
    if (!p.key || !q.key || p.key === q.key) return;
    before.push(`${p.name}: ${p.type}`);
    after.push(`${q.name}: ${q.type}`);
  });
  return before.length ? { before: before.join(", "), after: after.join(", ") } : null;
}

/** What an override shares with the method it overrides: parameter count and types, and the return type — never the names. */
function shape(sig: Signature): string {
  return `${sig.total}|${sig.typed.map((t) => t.key ?? "").join(",")}|${sig.returnKey ?? ""}`;
}

/** A declared type compared as written, whitespace aside. */
function normType(t: string | null | undefined): string | null {
  const s = (t ?? "").replace(/\s+/g, "").replace(/^:/, "");
  return s ? s : null;
}

/**
 * `signatureChanges` with the overrides of each changed method found first — from the class graph
 * and the per-file analyses in `analysisDir` (those of `before` as they are) — so an override the
 * change leaves on the old signature is judged with the callers.
 */
export async function judgeSignatures(
  analysisDir: string,
  before: ReadonlyMap<string, Spans>,
  after: ReadonlyMap<string, Spans>,
  summary: Pick<ProjectAnalysis, "symbolLinks" | "classGraph">,
  edited?: (file: string, line: number) => boolean,
): Promise<SignatureChange[]> {
  const { overridesOfMethods } = await import("./overrides.js");
  const links = summary.symbolLinks ?? [];
  const loaded = new Map<string, Spans | null>();
  const classesOf = async (f: string) => {
    if (before.has(f)) return before.get(f)!;
    if (!loaded.has(f)) loaded.set(f, (await loadFileAnalyses(analysisDir, [f])).get(f) ?? null);
    return loaded.get(f) ?? null;
  };
  const overrides = await overridesOfMethods(summary.classGraph, links, before, classesOf);
  return signatureChanges(before, after, links, { overrides, ...(edited ? { edited } : {}) });
}

/**
 * What the change did to each type it touched at class level, by comparing the type before and after:
 * the member names it added, and those it removed or re-typed. A type the edit could not be read
 * again for reads as wholly changed (`*`), so nothing narrows on a guess.
 */
export function classChanges(before: ReadonlyMap<string, Spans>, after: ReadonlyMap<string, Spans>, touched: readonly ChangedClass[]): ClassChange[] {
  const members = (c: Spans["classes"][number]): Map<string, string> => {
    const m = new Map<string, string>();
    for (const p of c.properties ?? []) m.set(p.name, `p:${p.type ?? ""}:${p.visibility ?? ""}`);
    for (const f of c.methods ?? []) m.set(f.name, `m:${f.params?.length ?? 0}:${f.returnType ?? ""}`);
    return m;
  };
  return touched.map((t) => {
    const was = before.get(t.file)?.classes.find((c) => c.name === t.name);
    const now = after.get(t.file)?.classes.find((c) => c.name === t.name);
    // The change adds the type to a file whose old side was read: nobody loses anything by it.
    if (!was && now && before.has(t.file)) return { ...t, added: ["*"], changed: [] };
    if (!was || !now) return { ...t, added: [], changed: ["*"] };
    const a = members(was);
    const b = members(now);
    const added = [...b.keys()].filter((k) => !a.has(k));
    const changed = [...a].filter(([k, v]) => b.get(k) !== v).map(([k]) => k);
    if ((was.extends ?? "") !== (now.extends ?? "") || [...(was.implements ?? [])].sort().join() !== [...(now.implements ?? [])].sort().join()) changed.push("<heritage>");
    return { ...t, added, changed, ...(added.some((k) => b.get(k)?.startsWith("p:")) ? { addedField: true } : {}) };
  });
}

/** A file's changed ranges as the parser recorded them: the old-side ones, else the Map as written (a hand-built range list). */
function writtenRanges(hunks: ChangedHunks, file: string): LineRange[] {
  const oldSide = [...(hunks.old?.get(file) ?? []), ...(hunks.deleted?.get(file) ?? [])];
  return oldSide.length > 0 ? oldSide : [...(hunks.get(file) ?? [])];
}

/**
 * Whether the diff edits a line of a file, in the lines of the side the analysis read. For a version that is neither side
 * `other` answers (`editedInOther`); without it none is known to be edited.
 */
export function editedLines(
  hunks: ChangedHunks,
  analyzed: (file: string) => AnalyzedSide = () => "unknown",
  other: (file: string, pairs: readonly HunkPair[]) => (line: number) => boolean = () => () => false,
): (file: string, line: number) => boolean {
  const byFile = new Map<string, (line: number) => boolean>();
  const within = (ranges: readonly LineRange[]) => (line: number): boolean => touches(ranges, line);
  const judgeOf = (file: string): ((line: number) => boolean) => {
    const pairs = hunks.pairs?.get(file);
    if (!pairs) return within(writtenRanges(hunks, file));
    const side = analyzed(file);
    return side === "other" ? other(file, pairs) : within(pairs.map((p) => (side === "new" ? p.new : p.old)));
  };
  return (file, line) => (byFile.get(file) ?? byFile.set(file, judgeOf(file)).get(file)!)(line);
}

/**
 * Whether the change edits a line of a version of the file that is neither of its sides. The line is found on a side by
 * its place in the function around it, where that function has as many lines there; else the change edits the line
 * when it edits the function, or when neither side holds that any more. Outside every function: when it edits lines there.
 */
function editedInOther(file: string, held: HunkSpans | undefined, before: HunkSpans | undefined, now: HunkSpans | undefined, pairs: readonly HunkPair[]): (line: number) => boolean {
  const version = held && sideSpans(file, held);
  const sides = ([["old", before], ["new", now]] as const).flatMap(([of, spans]) => {
    if (!version || !spans) return [];
    const side = sideSpans(file, spans);
    const ranges = pairs.flatMap((p) => (isGap(p[of]) || p[of === "old" ? "oldBlank" : "newBlank"] === "all" ? [] : [p[of]]));
    return [{ there: namedIn(side, version), ranges, outside: ranges.some((r) => !innermost(side.fns, r) && !inImportBlock(side, r)) }];
  });
  return (line) => {
    const fn = version && innermost(version.fns, [line, line]);
    if (!fn) return sides.some((s) => s.outside);
    const found = sides.flatMap(({ there, ranges }) => (there.has(fn) ? [{ at: there.get(fn)!, ranges }] : []));
    const alike = found.find(({ at }) => at.endLine - at.line === fn.endLine - fn.line);
    if (alike) return touches(alike.ranges, alike.at.line + line - fn.line);
    return found.some(({ at, ranges }) => touches(ranges, at.line, at.endLine)) || (sides.length > 0 && found.length === 0);
  };
}

/**
 * The change at the level of functions and types, for `computeImpactDiff`'s `symbols`: what the diff's lines
 * touched in `files`, the signatures that changed and the members a type gained or lost. The analysis in `analysisDir`
 * may have read either side of the change (`readFileSides`, by content hash): the side it did not read is parsed here, so
 * both orders — analyze then edit, edit then analyze — name the same functions. `contents` is an edit not made yet;
 * without it the diff's new side is the working tree (or the staged version).
 */
export async function symbolsOfChange(
  root: string,
  analysisDir: string,
  summary: Pick<ProjectAnalysis, "symbolLinks" | "classGraph" | "componentGraph" | "fileReferences" | "starReexports" | "provenance">,
  touched: readonly string[],
  hunks: ChangedHunks,
  contents?: ReadonlyMap<string, string | null>,
) {
  // Git's index can hold a path that climbs out of the root: such a file is no part of the project.
  const files = touched.filter((f) => insideRoot(root, f) !== null);
  const held = await loadFileAnalyses(analysisDir, files);
  const sides = await readFileSides(root, analysisDir, files, hunks, contents);
  const analyzed = (file: string): AnalyzedSide => sides.get(file)?.analyzed ?? "unknown";
  // Every touched file, new ones too: a function that left one file may have moved into another.
  const elsewhere = new Map<string, string | Buffer | null>(contents ?? [...sides].flatMap(([f, s]) => (s.newElsewhere && s.new ? [[f, s.new] as const] : [])));
  const after = await analyzeWorkingFiles(root, files, elsewhere);
  // The old side is the analysis where it read that side, else what git holds of it.
  const oldTexts = new Map([...sides].flatMap(([f, s]) => (s.old && (s.analyzed === "new" || s.analyzed === "other") ? [[f, s.old] as const] : [])));
  const parsed = await analyzeWorkingFiles(root, [...oldTexts.keys()], oldTexts);
  const before = new Map([...held].filter(([f]) => analyzed(f) === "old" || analyzed(f) === "unknown"));
  for (const [f, spans] of parsed) before.set(f, spans);
  const now = new Map([...after].map(([f, spans]) => [f, (analyzed(f) === "new" && held.get(f)) || spans] as const));
  const found = symbolsInHunks(held, hunks, { before, now, analyzed });
  const other = (file: string, pairs: readonly HunkPair[]) => editedInOther(file, held.get(file), before.get(file), now.get(file), pairs);
  const otherVersion = files.filter((f) => analyzed(f) === "other").sort(byOrdinal);
  const read = analysisReader(analysisDir);
  const stars = await starForwarders(analysisDir, summary, files, read);
  return {
    changed: found.symbols,
    moduleLevel: found.moduleLevel,
    moduleOnly: found.moduleOnly,
    importOnly: found.importOnly,
    forwarded: Object.fromEntries(found.forwarded),
    boundReaders: await boundReaders(analysisDir, summary, found.bound, read),
    starForwarders: stars.forwarders,
    ...(stars.stale ? { starReexportsStale: true } : {}),
    ...(otherVersion.length ? { otherVersion } : {}),
    signatureChanges: await judgeSignatures(analysisDir, before, after, summary, editedLines(hunks, analyzed, other)),
    classChanges: classChanges(before, after, found.classLevel),
    hunks,
  };
}

/** The words a module path or import source is written with, split at dots and slashes (`pkg.settings`, `./settings.js` → `pkg`, `settings`, `js`). */
const pathWords = (path: string): string[] => path.split(/[./\\]+/).filter(Boolean);

/**
 * Whether a file's imports can read one of `names` from the module at `target`: a row that lists a name, a star
 * import, or a row that takes the whole module (a namespace, a default, a bare `import m`, `from p import module`)
 * and spells its name. Which row reaches `target` is not resolved, so any row naming the name counts — never fewer
 * files than the ones that import it. A file with no row that even spells the module's name (an edge no import states)
 * is kept: nothing says it does not read the name.
 */
function mayRead(imports: readonly ImportInfo[], target: string, names: ReadonlySet<string>): boolean {
  const stem = pathWords(target.split("/").pop() ?? target)[0] ?? "";
  let relates = false;
  for (const i of imports) {
    if (i.executes) continue;
    // An include's header stem reads as a name it spells: a header named like the edited name may declare it.
    const listed = [...i.specifiers, ...(i.includeStem ? [i.includeStem] : []), ...Object.values(i.aliases ?? {})];
    if (listed.some((n) => names.has(n)) || i.specifiers.includes("*")) return true;
    const spelled = i.specifiers.includes(stem) || i.includeStem === stem || pathWords(i.source).includes(stem);
    if (!spelled) continue;
    relates = true;
    if (i.isNamespace || i.isDefault || i.specifiers.length === 0 || i.specifiers.includes(stem)) return true;
  }
  return !relates;
}

/**
 * For files whose edit changed module-level names (`bound`: file → names), the files that read them: importers whose
 * imports name one, or take the module whole — and, through an importer that forwards the name (a re-export), the
 * importers of that file in turn. An importer the analysis has no record of stays. Importers come from
 * `componentGraph` (every importing file, whatever the length of `affectedFiles`).
 */
/** A reader of the per-file analyses under `analysisDir`, each read once (null when it is missing or unreadable). */
export function analysisReader(analysisDir: string): (file: string) => Promise<FileAnalysis | null> {
  const loaded = new Map<string, Promise<FileAnalysis | null>>();
  return (f) => {
    let p = loaded.get(f);
    if (!p) {
      p = readFile(join(analysisDir, `${f}.json`), "utf8").then((t) => parseJson(t) as FileAnalysis, () => null);
      loaded.set(f, p);
    }
    return p;
  };
}

export async function boundReaders(
  analysisDir: string,
  summary: Pick<ProjectAnalysis, "componentGraph" | "fileReferences">,
  bound: ReadonlyMap<string, readonly string[]>,
  analysisOf = analysisReader(analysisDir),
): Promise<Record<string, string[]>> {
  if (!bound.size) return {};
  const importers = dependentsOf(summary);
  const out: Record<string, string[]> = {};
  for (const [file, names] of bound) {
    const readers = new Set<string>();
    const seen = new Set<string>([file]);
    let frontier: Array<{ file: string; names: ReadonlySet<string> }> = [{ file, names: new Set(names) }];
    for (let depth = 0; depth < 4 && frontier.length; depth++) {
      const next: typeof frontier = [];
      for (const hop of frontier) {
        for (const importer of importers.get(hop.file) ?? []) {
          if (seen.has(importer)) continue;
          const a = await analysisOf(importer);
          if (a && !mayRead(a.imports ?? [], hop.file, hop.names)) continue;
          seen.add(importer);
          readers.add(importer);
          // A file that hands the names on — a re-export or export of one, a star re-export — offers them to its own importers (under the name it gives them).
          const handed = new Set<string>();
          for (const e of a?.exports ?? []) {
            if (e.name === "*") for (const n of hop.names) handed.add(n);
            else if (hop.names.has(e.name) || (e.sourceName && hop.names.has(e.sourceName))) handed.add(e.name), e.sourceName && handed.add(e.sourceName);
          }
          if (!a) for (const n of hop.names) handed.add(n);
          if (handed.size) next.push({ file: importer, names: handed });
        }
      }
      frontier = next;
    }
    out[file] = [...readers].sort(byOrdinal);
  }
  return out;
}

/** The extractor that first wrote `ProjectAnalysis.starReexports`: a summary older than this cannot say where a star export leads. */
export const STAR_REEXPORTS_SINCE = "1.722.0";

/** What `starForwarders` found: the forwarders, and whether an old summary left a star export it could not follow. */
export interface StarForwarders {
  forwarders: Record<string, string[]>;
  /** A star export in reach has no recorded target and the summary predates `starReexports`: re-run the analysis. */
  stale: boolean;
}

/** The message every consumer shows when `StarForwarders.stale` is set. */
export const STAR_REEXPORTS_STALE_NOTE = `this analysis predates star re-export resolution (extractor ${STAR_REEXPORTS_SINCE}): files that re-export a changed module whole were not followed — re-run the analysis`;

/**
 * The files that hand a module's names on whole — Python `from .hooks import *` in a package file, JS/TS
 * `export * from "./hooks"` / `export * as ns from` — among the files that (transitively) import `files`, each
 * with the files it forwards. A forwarder names no member, so no call or import-by-name link reaches the module
 * through it; what the module loses, it loses too. Importers come from `componentGraph`; the module a star
 * export names is the file the analysis resolved it to (`starReexports`). A source with no recorded target is
 * not guessed from path words: in a summary written before the field existed it sets `stale`.
 */
export async function starForwarders(
  analysisDir: string,
  summary: Pick<ProjectAnalysis, "componentGraph" | "starReexports" | "provenance">,
  files: readonly string[],
  analysisOf = analysisReader(analysisDir),
): Promise<StarForwarders> {
  const importers = importersOf(summary.componentGraph);
  const seen = new Set(files);
  const out: Record<string, string[]> = {};
  for (let frontier = [...files]; frontier.length; ) {
    const next: string[] = [];
    for (const f of frontier) for (const from of importers.get(f) ?? []) if (!seen.has(from)) (seen.add(from), next.push(from));
    frontier = next;
  }
  const closure = [...seen];
  const analyses: Array<FileAnalysis | null> = [];
  for (let i = 0; i < closure.length; i += 32) analyses.push(...(await Promise.all(closure.slice(i, i + 32).map(analysisOf))));
  const version = summary.provenance?.extractorVersion;
  const old = !summary.starReexports && version !== undefined && (compareExtractorVersions(version, STAR_REEXPORTS_SINCE) ?? 0) < 0;
  let stale = false;
  for (let k = 0; k < closure.length; k++) {
    const f = closure[k]!;
    const a = analyses[k];
    if (!a) continue;
    const stars = (a.exports ?? []).filter((e) => e.name === "*" && e.source);
    if (!stars.length) continue;
    const targets = new Set<string>();
    for (const e of stars) {
      const resolved = ownValue(ownValue(summary.starReexports, f), e.source!);
      if (resolved) targets.add(resolved);
      else if (old) stale = true;
    }
    if (targets.size) out[f] = [...targets].sort(byOrdinal);
  }
  return { forwarders: out, stale };
}

/**
 * Parse the working-tree version of some files, in memory, the way the
 * analysis did — the "after" side of `signatureChanges`. Files the analysis
 * cannot read are skipped. As in an analysis, an engine that is asked for and
 * not there is an error before the first file, and so is a difference between
 * two of them once all files are read.
 */
export async function analyzeWorkingFiles(projectRoot: string, files: readonly string[], contents?: ReadonlyMap<string, string | Buffer | null>): Promise<Map<string, Spans>> {
  const [{ analyzeFile }, { getLanguageForFile }, { isShebangScriptPlace, shebangScriptAt }, { mkdtemp, rm, mkdir, writeFile }, { tmpdir }, { existsSync }] = await Promise.all([
    import("./file-analyzer.js"),
    import("../parsers/language-map.js"),
    import("./file-discovery.js"),
    import("fs/promises"),
    import("os"),
    import("fs"),
  ]);
  requireEngine();
  const enginesAgree = engineCheck();
  const out = new Map<string, Spans>();
  const scratch = await mkdtemp(join(tmpdir(), "clarifydoc-after-"));
  try {
    for (const f of files) {
      // A path from a diff: it is read, and its proposed content written, only inside the two roots.
      if (insideRoot(projectRoot, f) === null) continue;
      let language = getLanguageForFile(f);
      if (!language) {
        // An extension-less script, by its `#!` line where discovery reads one: the proposed text, else the working tree.
        if (!isShebangScriptPlace(f)) continue;
        const proposed = contents?.get(f);
        const gone = contents?.has(f) ? proposed === null || proposed === undefined : !existsSync(join(projectRoot, f));
        // Deleted: whatever it held is gone (a file the analysis never read had nothing to lose).
        if (gone) {
          out.set(f, { functions: [], classes: [] });
          continue;
        }
        language = shebangScriptAt(projectRoot, f, proposed?.toString());
        if (!language) continue;
      }
      // Proposed content is parsed from a scratch copy; null proposes deleting the file.
      let absolutePath = join(projectRoot, f);
      if (contents?.has(f)) {
        const text = contents.get(f);
        if (text === null || text === undefined) {
          out.set(f, { functions: [], classes: [] });
          continue;
        }
        absolutePath = join(scratch, "proposed", f);
        await mkdir(dirname(absolutePath), { recursive: true });
        await writeFile(absolutePath, text);
      }
      // A file the change deleted: every function it had is gone (and there is nothing to parse).
      if (!contents?.has(f) && !existsSync(absolutePath)) {
        out.set(f, { functions: [], classes: [] });
        continue;
      }
      const res = await analyzeFile({
        file: { absolutePath, relativePath: f, language },
        frameworkIds: [],
        projectId: "root",
        outputOpts: { outputDir: scratch, pretty: false },
        verbose: false,
        projectRoot,
        tsconfigAliases: new Map(),
      }).catch(() => null);
      if (res) out.set(f, hunkSpans(res.analysis));
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  enginesAgree();
  return out;
}

/**
 * The lines an edit not made yet would change, in the coordinates of the
 * file as it is now — what the stored analysis describes. From
 * `git diff --no-index -U0` when git is there; else the span between the
 * common prefix and suffix (one region: an over-approximation for several
 * separate edits, never an under-one). A missing current file is all new.
 */
export async function proposedHunks(projectRoot: string, proposals: ReadonlyMap<string, string | null>): Promise<ChangedHunks> {
  const [{ mkdtemp, rm, writeFile: write }, { tmpdir }, { existsSync }] = await Promise.all([
    import("fs/promises"),
    import("os"),
    import("fs"),
  ]);
  const out: ChangedHunks = new Map();
  const pairs = (out.pairs = new Map<string, HunkPair[]>());
  const scratch = await mkdtemp(join(tmpdir(), "clarifydoc-edit-"));
  try {
    for (const [file, next] of proposals) {
      const path = join(projectRoot, file);
      const before = existsSync(path) ? await readFile(path, "utf-8") : null;
      if (before === null) continue;
      const lines = before.split("\n").length;
      if (next === null) {
        out.set(file, [[1, lines]]);
        pairs.set(file, [{ old: [1, lines], new: [1, 0] }]);
        continue;
      }
      if (next === before) continue;
      const a = join(scratch, "a");
      const b = join(scratch, "b");
      await write(a, before);
      await write(b, next);
      // Exit 1 means "they differ" — the answer, not a failure.
      const diff = await execGit(scratch, ["diff", "--no-index", "-U0", "--no-color", ...GIT_SAFE_DIFF, a, b], { outsideRepository: true, okCode: 1 }).then((r) => r.stdout, () => null);
      const parsed = diff !== null ? parseUnifiedHunks(diff.replace(/^\+\+\+ .*$/m, `+++ b/${file}`), "old") : null;
      const ranges = parsed?.get(file);
      if (ranges?.length) {
        out.set(file, ranges);
        pairs.set(file, parsed!.pairs?.get(file) ?? []);
        continue;
      }
      const x = before.split("\n");
      const y = next.split("\n");
      let p = 0;
      while (p < x.length && p < y.length && x[p] === y[p]) p++;
      let q = 0;
      while (q < x.length - p && q < y.length - p && x[x.length - 1 - q] === y[y.length - 1 - q]) q++;
      const start = Math.min(p + 1, lines);
      out.set(file, [[start, Math.max(start, x.length - q)]]);
      pairs.set(file, [{ old: [p + 1, x.length - q], new: [p + 1, y.length - q] }]);
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  return out;
}
