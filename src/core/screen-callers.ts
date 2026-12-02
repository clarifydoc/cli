import type { ScreenInfo, SymbolLink } from "../types/analysis.js";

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
    s.invokedBy = [...rows.values()].sort(
      (a, b) => (a.filePath < b.filePath ? -1 : a.filePath > b.filePath ? 1 : a.line - b.line || (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0)),
    );
  }
  return found.size;
}
