import { posix } from "path";
import type { ImportInfo } from "../../../types/analysis.js";
import type { ImportResolveContext } from "../../../types/language-plugin.js";

/**
 * Where a Rust `use` path's module lives, so a call to an imported function
 * (`use crate::util::{is_hidden}` … `is_hidden(p)`) reaches the file that
 * defines it:
 *   - `crate::a::b`   — under the importing crate's `src/` (its `lib.rs` / `main.rs`
 *     directory): `a/b.rs` or `a/b/mod.rs`;
 *     A file under a crate's `tests/`, `benches/` or `examples/` is in a crate of its own: `crate::` is that directory;
 *   - `self::x`, `super::x` — beside / above the importing module;
 *   - `other_crate::m` — a workspace crate whose directory is named so
 *     (`-` for `_`): `other-crate/src/m.rs`;
 *   - a module that does not declare the name but glob-re-exports a child
 *     (`pub use chat_sql::*` in `persistence/mod.rs`) answers with that child,
 *     and one that re-exports the item by name (`pub use inner::sweep;`) with
 *     the module that declares it.
 * A name the module path itself ends with (`use crate::util::is_hidden` written as
 * one path) is tried as the item of its parent module too. Leaf code.
 *
 * `crate::a::b` is under the importing crate's `src/` (the `lib.rs`/`main.rs` directory) as `a/b.rs` or `a/b/mod.rs`; a
 * file under a crate's `tests/`, `benches/` or `examples/` is in a crate of its own, so `crate::` is that directory;
 * `self::`/`super::` are beside/above; `other_crate::m` is the workspace crate whose directory is named so (`-` for
 * `_`). A module that does not declare the name but glob-re-exports a child (`pub use chat_sql::*`) answers with that
 * child, one re-exporting the item by name (`pub use inner::sweep;`) with the module that declares it. A name the path
 * itself ends with is also tried as the item of its parent module. A glob (`use crate::schema::*`, a workspace
 * crate's `x::*`) resolves through these rules, `self`/`super` globs are not followed, and `use crate::league::{Table}`
 * finds the file declaring each name through glob re-exports. A `#[path]` module's source `./x.rs::inner` resolves
 * `inner` below the file; a path-loaded file holds its children as a `mod.rs` does (a `mod inner;` it declares is
 * `inner.rs` beside it, which no `foo/inner.rs` answers, so its `pub use inner::X;` re-exports are followed).
 * `directoryIndexStems` is `mod`. Renames (`use … as`) are `ImportInfo.aliases`.
 */
export function resolveRustImport(importingFile: string, source: string, specifier: string | undefined, ctx: ImportResolveContext, depth = 0): string | null {
  // `#[path = "export.rs"] mod export_;` is an import of that file, relative to the declaring file's directory;
  // further segments (`./export.rs::inner`) are modules below it, which a file loaded by `#[path]` holds as a `mod.rs` does.
  if (source.startsWith(".")) {
    const at = source.indexOf("::");
    const parts = (importingFile.includes("/") ? importingFile.slice(0, importingFile.lastIndexOf("/")).split("/") : []);
    for (const seg of (at < 0 ? source : source.slice(0, at)).split("/")) {
      if (seg === "..") parts.pop();
      else if (seg !== "." && seg !== "") parts.push(seg);
    }
    const file = parts.join("/");
    if (!ctx.files.has(file)) return null;
    const below = at < 0 ? [] : source.slice(at + 2).replace(/\./g, "::").split("::").filter((s) => s && s !== "*");
    const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
    // The longest run of segments that is a module file (the rest names an item); none is the file itself.
    for (let k = below.length; k >= 1; k--) {
      if (exactModuleFile(dir, below.slice(0, k), ctx)) return finishModulePath(dir, below.slice(0, k), specifier, ctx, depth);
    }
    return file;
  }
  // A path may come joined with `.` (`crate::garage.tools`: a module path and the name an import binds).
  const segs = source.replace(/\./g, "::").split("::").filter((s) => s && s !== "*");
  if (segs.length === 0) return null;
  // `self` alone is the importing module itself; `mod tools;` names its child `tools`.
  if (segs.length === 1 && segs[0] === "self") {
    const child = specifier ? exactModuleFile(selfDirOf(importingFile, ctx), [specifier], ctx) : null;
    return child ?? importingFile;
  }
  let base = moduleDirOf(importingFile, segs[0]!, ctx);
  let rest = segs.slice(1);
  // Neither a path keyword nor a crate: a child module of the importing one (`pub use club_sql::*` in `persistence/mod.rs`).
  if (base === null) {
    base = selfDirOf(importingFile, ctx);
    rest = segs;
    if (!ctx.files.has(join(base, `${segs[0]}.rs`)) && !ctx.files.has(join(base, `${segs[0]}/mod.rs`))) {
      // A file loaded by `#[path]` holds its children as a `mod.rs` does: the `mod inner;` it declares itself,
      // which no `foo/inner.rs` answers, is `inner.rs` beside it.
      const beside = importingFile.includes("/") ? importingFile.slice(0, importingFile.lastIndexOf("/")) : "";
      const declared = ctx.namedImportOf?.(importingFile, segs[0]!)?.source === "self";
      if (!declared || (!ctx.files.has(join(beside, `${segs[0]}.rs`)) && !ctx.files.has(join(beside, `${segs[0]}/mod.rs`)))) return null;
      base = beside;
    }
  }
  // `super::super::x`: each `super` one module — one directory — up.
  const up = (d: string) => (d.includes("/") ? d.slice(0, d.lastIndexOf("/")) : "");
  let below = "";
  let dir = base;
  const climb = (): void => {
    below = lastSegment(dir);
    dir = up(dir);
  };
  if (segs[0] === "super") climb();
  let path = rest;
  while (segs[0] === "super" && path[0] === "super") {
    climb();
    path = path.slice(1);
  }
  return finishModulePath(dir, path, specifier, ctx, depth, below);
}

/** The module file the path `path` names below `dir`, then the file that declares `specifier` (re-exports followed). `below`: see `moduleFile`. */
function finishModulePath(dir: string, path: string[], specifier: string | undefined, ctx: ImportResolveContext, depth: number, below = ""): string | null {
  const module = moduleFile(dir, path, ctx, below);
  if (!module) return null;
  // `use crate::garage::tools;` binds the module `tools` itself.
  const child = specifier && !ctx.declares(module, specifier) ? exactModuleFile(dir, [...path, specifier], ctx) : null;
  if (child) return child;
  if (!specifier || ctx.declares(module, specifier)) return module;
  // `pub use inner::sweep;` — the module re-exports one item of another under its own name, which hides
  // the namesake a glob beside it brings (a test module's `use super::*` stands among the file's imports).
  const named = depth < MAX_REEXPORT_HOPS ? ctx.namedImportOf?.(module, specifier) : null;
  if (named && named.name === specifier) {
    const child = resolveRustImport(module, named.source, specifier, ctx, depth + 1);
    if (child && child !== module && ctx.declares(child, specifier)) return child;
  }
  // `pub use chat_sql::*` — the module re-exports a child's items.
  for (const glob of ctx.globImportsOf(module)) {
    const child = resolveRustImport(module, glob.replace(/::\*$/, ""), undefined, ctx, depth + 1);
    if (child && child !== module && ctx.declares(child, specifier)) return child;
  }
  return module;
}

/**
 * The name `name` carries in `targetFile` when the path `source` goes through inline modules of it: the path's
 * segments after the shortest prefix that names the target file (`crate::util::pitch` → `pitch` below `util.rs`),
 * joined to `name` as the plugin names a namesake function of an inline block (`pitch::helper`). Null for a path
 * that ends at the file itself.
 *
 * Names the function an import path's inline modules give it (`use crate::util::pitch::helper; helper()` →
 * `pitch::helper`, never a file-level namesake), asked for a bare cross-file call and a glob import.
 */
export function rustImportedItemName(importingFile: string, source: string, name: string, targetFile: string, ctx: ImportResolveContext): string | null {
  const segs = source.replace(/\./g, "::").split("::").filter((s) => s && s !== "*");
  for (let k = 1; k <= segs.length; k++) {
    if (resolveRustImport(importingFile, segs.slice(0, k).join("::"), undefined, ctx) !== targetFile) continue;
    const inline = segs.slice(k);
    if (inline.length === 0) return null;
    const named = `${inline.join("::")}::${name}`;
    return ctx.declares(targetFile, named) ? named : null;
  }
  return null;
}

/**
 * The directory a `crate::`-rooted path stays in: the importing crate's own; null for any other path. A namesake
 * outside the crate is no answer, but a module re-exporting another crate's item, module or glob hands it over.
 */
export function rustImportConfinement(importingFile: string, source: string, ctx: ImportResolveContext): string | null {
  if (!source.startsWith("crate::")) return null;
  const src = crateSrcOf(importingFile, ctx);
  if (src === null) return null;
  // A module on the written path that re-exports another crate's item, module or glob (`pub use other::m;`,
  // `pub use other::m as n;`, `pub use other::types::*;`) hands the path over: it is no longer confined.
  const segs = source.replace(/\./g, "::").split("::").slice(1).filter((x) => x && x !== "*");
  // Another crate's path: not a keyword, no child module of the module holding the `use`, and a workspace crate.
  const foreign = (from: string, holder: string): boolean => {
    const head = from.split("::")[0]!;
    return !["crate", "self", "super"].includes(head) && !exactModuleFile(selfDirOf(holder, ctx), [head], ctx) && workspaceCrate(head, ctx) !== null;
  };
  let cur: string | null = moduleFile(src, [], ctx);
  for (let i = 0; cur && i < segs.length; i++) {
    const next = exactModuleFile(src, segs.slice(0, i + 1), ctx);
    if (next) {
      cur = next;
      continue;
    }
    // The segment is no module of the crate: a re-export of the module holding the path may name it.
    const named = ctx.namedImportOf?.(cur, segs[i]!);
    if (named && foreign(named.source, cur)) return null;
    break;
  }
  if (cur && ctx.globImportsOf(cur).some((g) => foreign(g, cur!))) return null;
  return src;
}

/** The directory a path's first segment starts from; null when it names no project crate. */
function moduleDirOf(importingFile: string, head: string, ctx: ImportResolveContext): string | null {
  if (head === "crate") return crateSrcOf(importingFile, ctx);
  if (head === "self" || head === "super") return selfDirOf(importingFile, ctx);
  // A sibling module named outright from the crate root (2018 edition paths in a `mod.rs`/`lib.rs`).
  return workspaceCrate(head, ctx);
}

/** Cargo's directories of extra crates, each file directly inside one a crate root of its own. */
const TARGET_DIRS: ReadonlySet<string> = new Set(["tests", "benches", "examples"]);
const lastSegment = (dir: string): string => dir.slice(dir.lastIndexOf("/") + 1);

/**
 * The `src/` directory of the crate the file belongs to: the nearest ancestor holding `lib.rs` or `main.rs`. Under
 * `tests/`, `benches/` or `examples/` it is that directory unless the nearest such ancestor is a crate's `src/`
 * (a `src/tests/` module folder): `tests/<x>.rs` is a crate of its own whose `mod support;` and
 * `use crate::support::auth` name `tests/support/...`, never another crate's file.
 */
export function crateSrcOf(file: string, ctx: Pick<ImportResolveContext, "files">): string | null {
  let dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
  let target: string | undefined;
  for (;;) {
    if (target === undefined && TARGET_DIRS.has(lastSegment(dir))) target = dir;
    if (ctx.files.has(join(dir, "lib.rs")) || ctx.files.has(join(dir, "main.rs"))) return target !== undefined && lastSegment(dir) !== "src" ? target : dir;
    if (dir === "") return target ?? null;
    dir = dir.includes("/") ? dir.slice(0, dir.lastIndexOf("/")) : "";
  }
}

/** The directory a file's own child modules live in: `a/b.rs` → `a/b`, `a/mod.rs` / `lib.rs` → `a`. */
export function selfDirOf(file: string, ctx: Pick<ImportResolveContext, "files">): string {
  const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
  const base = file.slice(file.lastIndexOf("/") + 1).replace(/\.rs$/, "");
  // A crate root under `tests/` (`tests/kit.rs`): its child modules sit beside it, as a `main.rs`'s do.
  if (TARGET_DIRS.has(lastSegment(dir)) && crateSrcOf(file, ctx) === dir) return dir;
  return base === "mod" || base === "lib" || base === "main" ? dir : join(dir, base);
}

const crateIndex = new WeakMap<ReadonlySet<string>, Map<string, string | null>>();

/** A workspace crate by its name (`flowy_ai_pub` → `…/flowy-ai-pub/src`); null when absent or two crates share it. */
function workspaceCrate(name: string, ctx: ImportResolveContext): string | null {
  // The crate whose Cargo.toml names it so (`league_clubs` is the package `league-clubs`, in `crates/clubs`).
  for (const pkg of new Set([name, name.replace(/_/g, "-")])) {
    const root = ctx.packageRoot?.("cargo", pkg);
    const src = root === null || root === undefined ? null : join(root, "src");
    if (src !== null && (ctx.files.has(join(src, "lib.rs")) || ctx.files.has(join(src, "main.rs")))) return src;
  }
  let index = crateIndex.get(ctx.files);
  if (!index) {
    index = new Map();
    for (const f of ctx.files) {
      const m = /^(?:(.*)\/)?([^/]+)\/src\/lib\.rs$/.exec(f);
      if (!m) continue;
      const key = m[2]!.replace(/-/g, "_");
      const src = (m[1] ? `${m[1]}/` : "") + `${m[2]}/src`;
      index.set(key, index.has(key) ? null : src);
    }
    crateIndex.set(ctx.files, index);
  }
  if (index.has(name)) return index.get(name) ?? null;
  // A package named with a prefix its directory drops (`league_api_utils` in `crates/api/api_utils`):
  // the crate whose directory name is the longest `_`-bounded tail of the name.
  let best: string | null = null;
  let bestLen = 0;
  let tie = false;
  for (const [key, src] of index) {
    if (!src || !name.endsWith(`_${key}`)) continue;
    if (key.length > bestLen) {
      best = src;
      bestLen = key.length;
      tie = false;
    } else if (key.length === bestLen) tie = true;
  }
  return tie ? null : best;
}

/**
 * `a/b.rs` or `a/b/mod.rs` under `dir`; for an empty path the directory's own `lib.rs`/`mod.rs`, else the `<dir>.rs`
 * beside it. `below`: the module a `super` path climbed from, which that file must declare (`mod bay;`, also with
 * `#[path = "league/bay.rs"]`): a file another one loads by `#[path]` has its loader above it, not the module its
 * directory is named after.
 */
function moduleFile(dir: string, path: string[], ctx: ImportResolveContext, below = ""): string | null {
  if (path.length === 0) {
    for (const f of ["lib.rs", "mod.rs", "main.rs"]) if (ctx.files.has(join(dir, f))) return join(dir, f);
    const beside = `${dir}.rs`;
    if (!dir || !ctx.files.has(beside)) return null;
    const declared = below ? ctx.namedImportOf?.(beside, below)?.source : "self";
    return declared === "self" || declared === `./${lastSegment(dir)}/${below}.rs` || declared === `./${lastSegment(dir)}/${below}/mod.rs` ? beside : null;
  }
  const rel = path.join("/");
  for (const f of [`${rel}.rs`, `${rel}/mod.rs`]) if (ctx.files.has(join(dir, f))) return join(dir, f);
  // The last segment is an item, not a module (`use crate::util::is_hidden`).
  return path.length > 1 ? moduleFile(dir, path.slice(0, -1), ctx, below) : moduleFile(dir, [], ctx, below);
}

/** `a/b.rs` or `a/b/mod.rs` under `dir`, exactly — no fallback to a parent module. */
export function exactModuleFile(dir: string, path: string[], ctx: Pick<ImportResolveContext, "files">): string | null {
  const rel = path.join("/");
  for (const f of [`${rel}.rs`, `${rel}/mod.rs`]) if (ctx.files.has(join(dir, f))) return join(dir, f);
  return null;
}

/**
 * The modules a file declares with `mod x;`, name → file: below the file (`home.rs` → `home/x.rs`), else beside it,
 * where a crate root of any name (`src/bin/kit.rs`) and a file loaded by `#[path]` hold theirs. `#[path = "…"] mod x;`
 * names the file itself.
 */
export function rustChildModules(importingFile: string, imports: readonly ImportInfo[], files: ReadonlySet<string>): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  const ctx = { files };
  const beside = importingFile.includes("/") ? importingFile.slice(0, importingFile.lastIndexOf("/")) : "";
  for (const imp of imports) {
    const loaded = imp.source.startsWith("./") || imp.source.startsWith("../") ? posix.normalize(join(beside, imp.source)) : null;
    if (!loaded && imp.source !== "self") continue;
    for (const name of imp.specifiers) {
      const file = loaded ? (files.has(loaded) ? loaded : null) : exactModuleFile(selfDirOf(importingFile, ctx), [name], ctx) ?? exactModuleFile(beside, [name], ctx);
      if (file && file !== importingFile && !out.has(name)) out.set(name, file);
    }
  }
  return out;
}

/** Re-exports followed from one module to the next (`pub use a::x` → `pub use b::x` …). */
const MAX_REEXPORT_HOPS = 4;

export const join = (dir: string, f: string): string => (dir ? `${dir}/${f}` : f);
