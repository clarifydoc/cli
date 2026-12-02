import type { ScreenInfo, SymbolLink } from "../types/analysis.js";
import { byOrdinal } from "./ordinal.js";

/**
 * Who starts a screen: an `entry` link (`SymbolLink.entry`: a call that names a program or map by name) that lands on the function the screen is declared as — the same file, the
 * function named like the screen — from another file, with the call that makes it. A plugin that states a screen
 * and the function that stands for it with one name (a BMS map is both) gets the callers of that function as the
 * screen's `invokedBy`; a screen no function of its name stands for has none, and neither does one only its own
 * file calls. A plain call or a component rendering another is not an entry (the component graph holds those), nor is a navigational or non-call edge.
 *
 * Sets `ScreenInfo.invokedBy`, one row per caller symbol and call name, ordered by file and line, and returns how many
 * screens now have one. Language-agnostic: it reads only the file, the name and the link.
 */
export function linkScreenCallers(screens: ScreenInfo[], symbolLinks: readonly SymbolLink[]): number {
  if (screens.length === 0 || symbolLinks.length === 0) return 0;
  const byTarget = new Map<string, ScreenInfo[]>();
  for (const s of screens) {
    const key = `${s.filePath}\0${s.name}`;
    const list = byTarget.get(key);
    if (list) list.push(s);
    else byTarget.set(key, [s]);
  }
  const found = new Map<ScreenInfo, Map<string, NonNullable<ScreenInfo["invokedBy"]>[number]>>();
  for (const l of symbolLinks) {
    if (!l.entry || l.navigational || (l.relation && l.relation !== "calls")) continue;
    if (l.sourceFile === l.targetFile) continue;
    const hit = byTarget.get(`${l.targetFile}\0${l.targetSymbol}`);
    if (!hit) continue;
    for (const s of hit) {
      let rows = found.get(s);
      if (!rows) found.set(s, (rows = new Map()));
      const key = `${l.sourceFile}\0${l.sourceSymbol}\0${l.callName}`;
      if (!rows.has(key)) rows.set(key, { filePath: l.sourceFile, symbol: l.sourceSymbol, line: l.sourceLine, callName: l.callName });
    }
  }
  for (const [s, rows] of found) {
    s.invokedBy = [...rows.values()].sort((a, b) => byOrdinal(a.filePath, b.filePath) || a.line - b.line || byOrdinal(a.symbol, b.symbol));
  }
  return found.size;
}

/**
 * Where a screen leads when its program hands control on: a screen `S` that a function starts, where that function and the
 * function making a transfer (`CallInfo.transfer`, CICS `XCTL`, an `entry` link) are one, or one reaches the other through
 * calls inside their file (a `PERFORM` chain), gets in `navigatesTo` the name of each screen the transfer's target file
 * starts (`T`, as a screen is found by its name). A second screen of the same file whose function neither is nor reaches
 * the transferring one is not paired. A target file that starts no screen adds nothing — an `XCTL` to a program that sends
 * no map, or a `LINK` / `CALL` (which return, no transfer), leaves `navigatesTo` as it was. A screen never leads to itself.
 * Runs after `linkScreenCallers` (it reads `invokedBy`).
 *
 * `isTransfer` says whether a link's call is one; returns how many screens gained an entry. Language-agnostic: it reads
 * only files, names and the links.
 */
export function linkScreenTransfers(
  screens: ScreenInfo[],
  symbolLinks: readonly SymbolLink[],
  isTransfer: (link: SymbolLink) => boolean,
): number {
  const startedBy = new Map<string, ScreenInfo[]>();
  for (const s of screens) {
    for (const row of s.invokedBy ?? []) {
      const list = startedBy.get(row.filePath);
      if (!list) startedBy.set(row.filePath, [s]);
      else if (!list.includes(s)) list.push(s);
    }
  }
  if (startedBy.size === 0) return 0;
  // The calls inside one file, symbol to symbols: what "reaches" follows.
  let calls: Map<string, Map<string, string[]>> | undefined;
  const reaches = (file: string, from: string, to: string): boolean => {
    if (from === to) return true;
    if (!calls) {
      calls = new Map();
      for (const l of symbolLinks) {
        if (l.sourceFile !== l.targetFile || l.entry || (l.relation && l.relation !== "calls")) continue;
        let byFile = calls.get(l.sourceFile);
        if (!byFile) calls.set(l.sourceFile, (byFile = new Map()));
        const list = byFile.get(l.sourceSymbol);
        if (list) list.push(l.targetSymbol);
        else byFile.set(l.sourceSymbol, [l.targetSymbol]);
      }
    }
    const adj = calls.get(file) ?? new Map<string, string[]>();
    const seen = new Set([from]);
    const stack = [from];
    while (stack.length > 0) {
      for (const next of adj.get(stack.pop()!) ?? []) {
        if (next === to) return true;
        if (!seen.has(next)) { seen.add(next); stack.push(next); }
      }
    }
    return false;
  };
  const gained = new Set<ScreenInfo>();
  for (const l of symbolLinks) {
    if (!l.entry || l.navigational || (l.relation && l.relation !== "calls") || l.sourceFile === l.targetFile) continue;
    const from = startedBy.get(l.sourceFile);
    const to = startedBy.get(l.targetFile);
    if (!from || !to || !isTransfer(l)) continue;
    for (const s of from) {
      const near = (s.invokedBy ?? []).some((r) => r.filePath === l.sourceFile && (reaches(l.sourceFile, l.sourceSymbol, r.symbol) || reaches(l.sourceFile, r.symbol, l.sourceSymbol)));
      if (!near) continue;
      for (const t of to) {
        if (t === s || s.navigatesTo.includes(t.name)) continue;
        s.navigatesTo.push(t.name);
        gained.add(s);
      }
    }
  }
  return gained.size;
}
