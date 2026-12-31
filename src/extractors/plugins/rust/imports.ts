import type { ImportInfo } from "../../../types/analysis.js";
import { splitTopLevel as splitTopLevelWith } from "../../shared/split-top-level.js";

/**
 * Rust `use` declarations, whole: a declaration may span lines and nest braces
 * (`use league_db_schema::{\n  source::{site::Site, community::Community},\n  traits::Crud,\n};`),
 * and the per-line pattern read only the single-line ones — a file importing
 * its models in the common multi-line form imported nothing, so its
 * `Site::read(…)` calls had no type to resolve against. Each leaf is an import
 * of its parent path naming the leaf (or its `as` alias, with the leaf in
 * `aliases`): `{ source: "league_db_schema::source::site", specifiers: ["Site"] }`; a glob
 * (`traits::*`) imports the module itself with no specifier. Imports of one
 * declaration sharing a parent path are grouped; `use a::b::{self, C}` also imports `b` from `a`, as `use a::b;` does.
 * A `mod x;` declaration is an
 * import of `x` from `self`.
 */
export function extractRustImports(lines: string[]): ImportInfo[] {
  const text = lines.join("\n");
  const out: ImportInfo[] = [];
  // `mod tools;` loads the child module `tools.rs` / `tools/mod.rs` and binds its name:
  // an import of `tools` from the module itself (`self`).
  if (text.includes("mod ")) {
    for (const m of text.matchAll(/^[ \t]*((?:#\[[^\]\n]*\][ \t]*)*)(?:pub(?:\([^)]*\))?\s+)?mod\s+(?:r#)?([A-Za-z_]\w*)\s*;/gm)) {
      const line = text.slice(0, m.index).split("\n").length;
      // `#[path = "export.rs"] mod export_;` loads that file, relative to the declaring file's directory — on this
      // line or the attribute lines above it.
      const above = text.slice(0, m.index).split("\n").slice(-4).join("\n");
      const attr = /#\[\s*path\s*=\s*"([^"]+)"\s*\]/.exec(m[1]!) ?? [...above.matchAll(/#\[\s*path\s*=\s*"([^"]+)"\s*\][ \t\r]*(?:\n[ \t\r]*(?:#\[[^\]\n]*\][ \t\r]*|\/\/[^\n]*)?)*$/g)].at(-1);
      const file = attr?.[1];
      out.push({ source: file ? (file.startsWith(".") ? file : `./${file}`) : "self", specifiers: [m[2]!], isDefault: false, isNamespace: false, isType: false, line });
    }
  }
  if (!text.includes("use ")) return out;
  const re = /^[ \t]*(?:pub(?:\([^)]*\))?\s+)?use\s+([^;]+);/gm;
  for (const m of text.matchAll(re)) {
    const line = text.slice(0, m.index).split("\n").length;
    const bySource = new Map<string, string[]>();
    const aliasesBySource = new Map<string, Record<string, string>>();
    const globSources = new Set<string>();
    for (const leaf of useLeaves(m[1]!)) {
      const alias = /^(.*)@as@(\w+)$/.exec(leaf);
      const path = (alias ? alias[1]! : leaf).replace(/::$/, "");
      const name = alias ? alias[2]! : path.slice(path.lastIndexOf("::") + 2);
      if (path.endsWith("*")) {
        const source = path.replace(/::\*$/, "");
        if (!bySource.has(source)) bySource.set(source, []);
        // `use super::*` / `use self::*` is the surrounding module's own scope, not a module's re-exports.
        if (!/^(?:self|super(?:::super)*)$/.test(source)) globSources.add(source);
        continue;
      }
      const cut = path.lastIndexOf("::");
      // `use serde;` / `use self::x` alone: the path is the import.
      const source = cut < 0 ? path : path.slice(0, cut);
      const list = bySource.get(source) ?? bySource.set(source, []).get(source)!;
      if (cut >= 0 && !list.includes(name)) list.push(name);
      // `Car as Motor`: the file names the module's `Car` as `Motor`.
      const original = path.slice(cut + 2);
      if (alias && cut >= 0 && name !== "_" && name !== original) {
        (aliasesBySource.get(source) ?? aliasesBySource.set(source, {}).get(source)!)[name] = original;
      }
    }
    for (const [source, specifiers] of bySource) {
      const aliases = aliasesBySource.get(source);
      out.push({ source, specifiers, isDefault: false, isNamespace: specifiers.length === 0, isType: false, line, ...(aliases ? { aliases } : {}), ...(globSources.has(source) ? { glob: true as const } : {}) });
    }
  }
  return out;
}

/** The paths of one `use`, its lists opened: `a::{b::C, d as e}` → `a::b::C`, `a::d@as@e`. ` as ` survives the whitespace collapse as a marker. */
export function useLeaves(written: string): string[] {
  return expand(written.replace(/\/\/[^\n]*/g, "").replace(/\s+as\s+/g, "@as@").replace(/\s+/g, ""));
}

/** `a::{b::{c,d},e}` → `a::b::c`, `a::b::d`, `a::e`. */
function expand(body: string): string[] {
  const open = body.indexOf("{");
  if (open < 0) return [body];
  let depth = 0;
  let close = -1;
  for (let i = open; i < body.length; i++) {
    if (body[i] === "{") depth++;
    else if (body[i] === "}" && --depth === 0) {
      close = i;
      break;
    }
  }
  if (close < 0) return [];
  const prefix = body.slice(0, open);
  const out: string[] = [];
  for (const part of splitTop(body.slice(open + 1, close))) {
    if (!part) continue;
    // A bare `{self}` is the list's own path (`use a::b;`); `{self as sq}` keeps its `a::b::self` leaf, bound as `sq`.
    for (const leaf of expand(part)) out.push(leaf === "self" ? prefix.replace(/::$/, "") : prefix + leaf);
  }
  return out;
}

function splitTop(s: string): string[] {
  return splitTopLevelWith(s, { brackets: "{}", quotes: "", tail: "keep" });
}
