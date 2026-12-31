import type { FunctionInfo } from "../../../types/analysis.js";
import { ownValue } from "../../shared/own-value.js";
import { extractRustImports } from "./imports.js";
import { splitRustList } from "./lexicon.js";
import { bindsPart, stripRustTypeModifiers } from "./params.js";

/**
 * What a web or desktop framework hands a handler its shared state in: each gives its value's members out as its own
 * (`Deref`), so `store.sign()` on a `store: web::Data<ClubStore>` is `ClubStore.sign`. Known by the whole path, since a
 * project's own `State<T>` is a type like any other.
 */
const WRAPPERS: ReadonlySet<string> = new Set([
  "activitypub_federation::config::Data",
  "actix_web::web::Data",
  "axum::Extension",
  "axum::extract::Extension",
  "axum::extract::State",
  "poem::web::Data",
  "rocket::State",
  "tauri::State",
]);

/** A file that names none of these has no such wrapper. */
const FRAMEWORK = /\b(?:activitypub_federation|actix_web|axum|poem|rocket|tauri)\b/;

/** The names a file's `use` lines give to items and modules, each with its whole path (`TauriState` → `tauri::State`); null where it names no such framework. */
export type UsedPaths = ReadonlyMap<string, string>;

export function usedPaths(lines: string[]): UsedPaths | null {
  if (!lines.some((l) => FRAMEWORK.test(l))) return null;
  const out = new Map<string, string>();
  for (const { source, specifiers, aliases } of extractRustImports(lines)) {
    for (const name of specifiers) if (!out.has(name)) out.set(name, `${source}::${ownValue(aliases, name) ?? name}`);
  }
  return out;
}

/** The type a state wrapper holds, as written: `TauriState<'_, super::squad::State>` → `super::squad::State`. Null for any other type. */
export function wrappedState(type: string, used: UsedPaths): string | null {
  const m = /^(?:&\s*(?:'\w+\s+)?(?:mut\s+)?)?(\w+)((?:::\w+)*)\s*<([^]*)>$/.exec(type);
  if (!m || !WRAPPERS.has((used.get(m[1]!) ?? m[1]!) + m[2]!)) return null;
  const held = splitRustList(m[3]!).map((a) => a.trim()).find((a) => a && !a.startsWith("'"));
  return held ? stripRustTypeModifiers(held) : null;
}

/** A parameter that is a state wrapper answers as what is in it: a `localTypes` entry says so, and the parameter keeps its type as written. */
export function addWrappedStates(fn: FunctionInfo, used: UsedPaths): void {
  for (const p of fn.params) {
    const type = p.type && !bindsPart(p) ? wrappedState(p.type, used) : null;
    if (type && !fn.localTypes?.some((l) => l.name === p.name)) (fn.localTypes ??= []).push({ name: p.name, type });
  }
}
