import { extractGoImports } from "./imports.js";
import { ownValue } from "../../shared/own-value.js";
import { splitTopLevel } from "../../shared/split-top-level.js";
import { matchingClose } from "./syntax.js";

/**
 * Where a library's generic function takes the type of its first result from: the index of a type argument that the call
 * writes, or what stands before the type that its callback takes first.
 */
export type LibraryGenericResult = number | "" | "[]";

/**
 * The first result of a library's generic functions, by import path. A written type argument: `lo.ErrorsAs[*Foul](err)`
 * returns `(*Foul, bool)`, `lo.Empty[*Foul]()` and `lo.Must[*Foul](v, err)` a `*Foul`, and `lo.ToPtr[Foul](v)` /
 * `lo.FromPtr[Foul](p)` a pointer to it / the value (one type to a link). What the callback takes:
 * `lo.Find(clubs, func(c Club) bool { … })` returns `(Club, bool)`, `lo.Filter(clubs, func(c Club, _ int) bool { … })` a `[]Club`.
 * Any other call whose type arguments are inferred states no such type.
 */
const LIBRARY_GENERIC_RESULTS: Readonly<Record<string, Readonly<Record<string, LibraryGenericResult>>>> = {
  "github.com/samber/lo": { ErrorsAs: 0, Empty: 0, Must: 0, Must1: 0, ToPtr: 0, FromPtr: 0, FromPtrOr: 0, Find: "", Filter: "[]" },
};

/**
 * The library generic calls a file can write, as `qualifier.Function` (the name the file's import binds) → what gives the
 * type of the call's first result. Empty when the file imports none of the known libraries.
 */
export function libraryGenericResults(lines: readonly string[]): ReadonlyMap<string, LibraryGenericResult> {
  const out = new Map<string, LibraryGenericResult>();
  if (!lines.some((l) => l.includes("github.com/samber/"))) return out;
  for (const imp of extractGoImports(lines as string[])) {
    const known = ownValue(LIBRARY_GENERIC_RESULTS, imp.source);
    if (!known) continue;
    for (const name of imp.specifiers) for (const [fn, at] of Object.entries(known)) out.set(`${name}.${fn}`, at);
  }
  return out;
}

/** What the function literal that a call ends with takes first: `Club` of `lo.Find(clubs, func(c Club) bool { … })`. */
export function callbackTakes(call: string): string | null {
  const text = call.trim().replace(/;\s*$/, "");
  const open = text.indexOf("(");
  if (matchingClose(text, open) !== text.length - 1) return null;
  const callback = splitTopLevel(text.slice(open + 1, -1), { trim: true, dropBlank: true }).at(-1) ?? "";
  return /^func\s*\(\s*[A-Za-z_]\w*\s+([^\s,()]+)\s*[,)]/.exec(callback)?.[1] ?? null;
}
