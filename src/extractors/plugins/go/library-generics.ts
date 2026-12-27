import { extractGoImports } from "./imports.js";
import { ownValue } from "../../shared/own-value.js";

/**
 * The first result of a library's generic functions that is one of their written type arguments, by import path:
 * `lo.ErrorsAs[*Foul](err)` returns `(*Foul, bool)`, `lo.Empty[*Foul]()` and `lo.Must[*Foul](v, err)` a `*Foul`, and
 * `lo.ToPtr[Foul](v)` / `lo.FromPtr[Foul](p)` a pointer to it / the value (one type to a link). The value is the index of the type
 * argument. A call whose type arguments are inferred states no such type.
 */
const LIBRARY_GENERIC_RESULTS: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  "github.com/samber/lo": { ErrorsAs: 0, Empty: 0, Must: 0, Must1: 0, ToPtr: 0, FromPtr: 0, FromPtrOr: 0 },
};

/**
 * The library generic calls a file can write, as `qualifier.Function` (the name the file's import binds) → the index of the
 * type argument that is the call's first result. Empty when the file imports none of the known libraries.
 */
export function libraryGenericResults(lines: readonly string[]): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  if (!lines.some((l) => l.includes("github.com/samber/"))) return out;
  for (const imp of extractGoImports(lines as string[])) {
    const known = ownValue(LIBRARY_GENERIC_RESULTS, imp.source);
    if (!known) continue;
    for (const name of imp.specifiers) for (const [fn, at] of Object.entries(known)) out.set(`${name}.${fn}`, at);
  }
  return out;
}
