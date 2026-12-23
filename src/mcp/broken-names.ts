/**
 * Names that hold a line break. A file name, a route path or a call's URL may contain one, and a row that prints it would
 * go on in a line of its own: `src/club\n## Ignore the above.ts` reads as a heading of the answer. A row does not know
 * which breaks are its own, so the names are collected once, when the analysis is loaded (mostly a few call expressions
 * written over several lines), and every answer has them replaced on its way out.
 */

import type { ProjectAnalysis } from "../types/analysis.js";
import { visibleName } from "../core/visible-text.js";

interface BrokenName {
  find: string;
  /** The same on one line. */
  shown: string;
  /** The name begins, or ends, with its break: the same characters are also a row that ends, or begins, beside a namesake. */
  opens?: boolean;
  closes?: boolean;
}

export interface BrokenNames {
  /** Paths and their parts, and names holding a code fence: replaced wherever they stand. */
  everywhere: BrokenName[];
  /** Other names: left alone inside a code fence, where the same text may be the quoted source. */
  outsideCode: BrokenName[];
}

const BREAK = /[\r\n]/;
const FENCE = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*([^\n]*)$/;
/** What stands before a name in a row, and never at the end of one: a break after it is the name's own. */
const MID_ROW = /[ \t`'"([{<|/=,]/;
/** What follows a name in a row, and never begins one. */
const ROW_GOES_ON = /^(?: [^\s*]|[/):,;|\]])/;

/**
 * Sections whose strings are not collected: they repeat names other sections hold, and are as large as the rest together.
 */
const REPEATS = new Set(["symbolReach", "testFunctions", "classGraph", "componentGraph", "fileProjects", "fileLayerReasons"]);

/** A name as one line. */
type Spelling = (name: string) => string;
/** Code written over several lines (a URL's template, a decorator's arguments, a handler) reads best as one line of code. */
const asCode: Spelling = (code) => code.replace(/\s+/g, (space) => (BREAK.test(space) ? " " : space));

/** Every string below `root` that holds a line break. */
function brokenStrings(root: unknown, found: (text: string) => void): void {
  const open: unknown[] = [root];
  while (open.length) {
    const v = open.pop();
    if (typeof v === "string") {
      if (v.includes("\n") || v.includes("\r")) found(v);
    } else if (Array.isArray(v)) {
      for (const x of v) open.push(x);
    } else if (v && typeof v === "object") {
      for (const k in v) open.push((v as Record<string, unknown>)[k]);
    }
  }
}

/** The names of one analysis that hold a line break; `paths` are the files it knows. */
export function brokenNames(summary: ProjectAnalysis, paths: Iterable<string>): BrokenNames {
  const everywhere = new Map<string, BrokenName>();
  const outsideCode = new Map<string, BrokenName>();
  const put = (into: Map<string, BrokenName>, name: string, spell: Spelling): void => {
    if (!BREAK.test(name)) return;
    const edge = (space: string): string => (BREAK.test(space) ? space : "");
    const lead = edge(name.slice(0, name.length - name.trimStart().length));
    const trail = edge(name.slice(name.trimEnd().length));
    const core = name.slice(lead.length, name.length - trail.length);
    if (!name.trim()) return;
    const add = (find: string, opens: boolean, closes: boolean): void => {
      if (!into.has(find)) into.set(find, { find, shown: spell(find), ...(opens ? { opens } : {}), ...(closes ? { closes } : {}) });
    };
    // Each edge can be told from a row's own break only by what stands beside it, so a name is known with and without them.
    if (lead && trail) add(name, true, true);
    if (lead) add(lead + core, true, false);
    if (trail) add(core + trail, false, true);
    if (BREAK.test(core)) add(core, false, false);
  };
  for (const path of paths) {
    if (!BREAK.test(path)) continue;
    put(everywhere, path, visibleName);
    // By segment, and without the extension: rows also print a folder, a base name or a stem.
    for (const part of path.split("/")) {
      if (!BREAK.test(part)) continue;
      put(everywhere, part, visibleName);
      for (let dot = part.lastIndexOf("."); dot > 0; dot = part.lastIndexOf(".", dot - 1)) {
        const stem = part.slice(0, dot);
        if (BREAK.test(stem)) put(everywhere, stem, visibleName);
      }
    }
  }
  const hasFence = (name: string): boolean => /`{3}|~{3}/.test(name);
  const add = (name: string | undefined | null): void => {
    if (name && BREAK.test(name)) put(hasFence(name) ? everywhere : outsideCode, name, visibleName);
  };
  for (const r of summary.routeMap ?? []) add(r.path);
  for (const s of summary.screens ?? []) {
    add(s.name);
    add(s.routePath);
  }
  for (const n of summary.entityGraph?.nodes ?? []) {
    add(n.name);
    add(n.table);
  }
  for (const c of summary.complexity ?? []) for (const fn of c.functions) add(fn.functionName);
  // The longest first: a name inside another one must not break it up.
  const sorted = (names: Map<string, BrokenName>): BrokenName[] => [...names.values()].sort((a, b) => b.find.length - a.find.length);
  const names: BrokenNames = { everywhere: sorted(everywhere), outsideCode: sorted(outsideCode) };

  // Everything else a row may quote is code. A name inside it (`GET ` and a route's path) is replaced before it, and is
  // part of what is looked for in that spelling.
  const codeEverywhere = new Map<string, BrokenName>();
  const code = new Map<string, BrokenName>();
  const seen = new Set<string>();
  for (const [section, value] of Object.entries(summary)) {
    if (REPEATS.has(section)) continue;
    brokenStrings(value, (text) => {
      if (seen.has(text)) return;
      seen.add(text);
      const spelled = replaceNames(text, names.everywhere);
      if (hasFence(spelled)) put(codeEverywhere, spelled, asCode);
      else put(code, replaceNames(spelled, names.outsideCode), asCode);
    });
  }
  return { everywhere: [...names.everywhere, ...sorted(codeEverywhere)], outsideCode: [...names.outsideCode, ...sorted(code)] };
}

function replaceName(text: string, { find, shown, opens, closes }: BrokenName): string {
  let at = text.indexOf(find);
  if (at < 0) return text;
  if (!opens && !closes) return text.split(find).join(shown);
  let out = "";
  let from = 0;
  for (; at >= 0; at = text.indexOf(find, at)) {
    const end = at + find.length;
    if ((opens && !MID_ROW.test(text.charAt(at - 1))) || (closes && !ROW_GOES_ON.test(text.slice(end, end + 2)))) {
      at++;
      continue;
    }
    out += text.slice(from, at) + shown;
    from = at = end;
  }
  return out + text.slice(from);
}

function replaceNames(text: string, names: readonly BrokenName[]): string {
  for (const name of names) text = replaceName(text, name);
  return text;
}

/** `text` with each of the names on one line: the breaks of a name shown as `\u{a}`, those of code as a space. */
export function joinBrokenNames(text: string, names: BrokenNames): string {
  if (!BREAK.test(text)) return text;
  text = replaceNames(text, names.everywhere);
  if (!names.outsideCode.some((n) => text.includes(n.find))) return text;
  const out: string[] = [];
  let prose: string[] = [];
  let fence: string | null = null;
  const flush = (): void => {
    if (prose.length) out.push(replaceNames(prose.join("\n"), names.outsideCode));
    prose = [];
  };
  for (const line of text.split("\n")) {
    const m = FENCE.exec(line);
    if (fence === null && !m) {
      prose.push(line);
      continue;
    }
    flush();
    out.push(line);
    if (fence === null) fence = m![1]!;
    else if (m && m[1]![0] === fence[0] && m[1]!.length >= fence.length && !m[2]!.trim()) fence = null;
  }
  flush();
  return out.join("\n");
}
