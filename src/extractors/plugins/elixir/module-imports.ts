import type { ImportResolveContext } from "../../../types/language-plugin.js";

/** A module name as `alias` / `import` / `use` / `require` write it (`League.Clubs.MatchReport`). */
const MODULE_NAME = /^[A-Z]\w*(?:\.[A-Z]\w*)*$/;
const ELIXIR_FILE = /\.exs?$/;

/** How many leading directories two paths share. */
function sharedDirectories(a: string, b: string): number {
  const x = a.split("/");
  const y = b.split("/");
  const max = Math.min(x.length, y.length) - 1;
  let n = 0;
  while (n < max && x[n] === y[n]) n++;
  return n;
}

/** The candidate sharing the most leading directories with `from`; null when two share as many (no guess). */
function closest(candidates: readonly string[], from: string): string | null {
  let best: string | null = null;
  let bestScore = -1;
  let tied = false;
  for (const c of candidates) {
    const score = sharedDirectories(c, from);
    if (score > bestScore) {
      best = c;
      bestScore = score;
      tied = false;
    } else if (score === bestScore) tied = true;
  }
  return tied ? null : best;
}

/**
 * The file an Elixir `alias` / `import` / `use` / `require` names: the file declaring that module, by its whole
 * name (`alias League.Clubs.MatchReport` → the file whose `defmodule League.Clubs.MatchReport` it is). Elixir ties
 * no module to a path, so neither the path nor the last segment decides: `League.Repo` never reaches a namesake
 * `League.Audit.Repo`, and `MatchReport` reaches `match_report.ex`. A module nested in another's body
 * (`defmodule Report` inside `defmodule League.Clubs`) is found in the file declaring both. Several declarers: the
 * one sharing the most leading directories with the importer; a tie, or no declarer, names no file (null), and a
 * module the project does not declare (`Ecto.Query`) is not the project's.
 */
export function resolveElixirModule(importingFile: string, source: string, _specifier: string | undefined, ctx: ImportResolveContext): string | null {
  if (!ctx.declaredBy || !MODULE_NAME.test(source)) return null;
  const pick = (files: readonly string[]) => closest(files.filter((f) => f !== importingFile && ELIXIR_FILE.test(f)), importingFile);
  const whole = ctx.declaredBy(source);
  if (whole.length > 0) return pick(whole);
  const parts = source.split(".");
  for (let k = parts.length - 1; k >= 1; k--) {
    const inner = parts.slice(k).join(".");
    const outer = ctx.declaredBy(parts.slice(0, k).join(".")).filter((f) => ctx.declares(f, inner));
    if (outer.length > 0) return pick(outer);
  }
  return null;
}
