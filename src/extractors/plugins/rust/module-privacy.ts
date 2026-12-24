import type { ImportResolveContext } from "../../../types/language-plugin.js";
import { ancestorDirs } from "../shared/path-utils.js";
import { join as normalizedJoin } from "./foreign-bindings.js";
import { includedFile, parseModuleRef } from "./module-refs.js";
import { crateSrcOf, exactModuleFile, join, selfDirOf } from "./module-resolver.js";

/**
 * Rust privacy is the module's: a method without `pub` is named by the module its `impl` stands in and by every module
 * below it, in whatever file they are, and by nothing else; `pub(super)`, `pub(crate)` and `pub(in path)` widen that
 * module. `restrictedScope` reads which module a declaration names, `seesRestrictedRustMember` whether a file is
 * inside it. A file holds inline modules too, which are read as the whole file: the answer may say yes too often, never
 * no to a caller the compiler accepts. Leaf code.
 */

/** What declares an item: a function, or a type (`struct`, `enum`, `union`, `trait`). */
const ITEM = { fn: /\bfn\s+(?:r#)?([A-Za-z_]\w*)/g, type: /\b(?:struct|enum|union|trait)\s+(?:r#)?([A-Za-z_]\w*)/g } as const;

/**
 * The module the `fn name` (or, with `item` "type", the `struct name`) declared on the line at index `at` is kept to:
 * `self` without a `pub`, the path inside `pub(…)` (`super`, `crate`, `crate::league` of `pub(in crate::league)`),
 * undefined for a plain `pub` and for a head that is not all modifiers (a macro's `$vis fn`). A `pub` may stand alone
 * on the line above.
 */
export function restrictedScope(lines: readonly string[], at: number, name: string, item: keyof typeof ITEM = "fn"): string | undefined {
  const line = lines[at] ?? "";
  for (const m of line.matchAll(ITEM[item])) {
    if (m[1] !== name) continue;
    const before = line.slice(0, m.index);
    // What precedes the declaration on its line ends at a brace, a `;` or an attribute's `]`.
    const from = Math.max(before.lastIndexOf("{"), before.lastIndexOf("}"), before.lastIndexOf(";"), before.lastIndexOf("]")) + 1;
    const above = from === 0 ? (lines[at - 1] ?? "").trim() : "";
    const head = `${/^pub(?:\s*\([^)]*\))?$/.test(above) ? above : ""} ${before.slice(from)}`.replace(/\s+/g, " ").trim();
    const written = /^(pub(?: ?\(([^)]*)\))?)?(?: ?(?:default|const|async|unsafe|safe|gen|auto|extern(?: ?"[^"]*")?))*$/.exec(head);
    if (!written) return undefined;
    if (!written[1]) return "self";
    return written[2]?.trim().replace(/^in /, "").replace(/ /g, "") || undefined;
  }
  return undefined;
}

/**
 * Whether the item on the line at index `at` stands in the braces of a macro (`open! { struct Medal; }`), which may write it
 * out with another `pub`: what its line says settles nothing then. `endOf` answers where the block opened on a line ends.
 */
export function itemsInMacros(lines: readonly string[], endOf: (at: number) => number): (at: number) => boolean {
  const spans: Array<[number, number]> = [];
  for (let i = 0; i < lines.length; i++) {
    if (!MACRO_BLOCK.test(lines[i]!)) continue;
    const end = endOf(i) - 1;
    spans.push([i, end]);
    i = Math.max(i, end);
  }
  return (at) => spans.some(([from, to]) => from <= at && at <= to);
}

/** A macro call, or a `macro_rules!`, opening its braces where an item stands. */
const MACRO_BLOCK = /^\s*(?:\w+::)*\w+!\s*(?:\w+\s*)?\{/;

interface ModuleTree {
  /** The files declaring a file as their module (`mod pitch;`, `#[path = "…"] mod pitch;`). */
  parents: Map<string, Set<string>>;
  /** The files taking a file's text in as their own (`include!("pitch.rs")`): both are one module. */
  includers: Map<string, Set<string>>;
  /** What `modulesAbove` answered, per file. */
  above: Map<string, ReadonlySet<string>>;
}

function moduleTree(ctx: ImportResolveContext): ModuleTree {
  const tree: ModuleTree = { parents: new Map(), includers: new Map(), above: new Map() };
  const add = (to: Map<string, Set<string>>, child: string | null, file: string): void => {
    if (child === null || child === file || !ctx.files.has(child)) return;
    const list = to.get(child);
    if (list) list.add(file);
    else to.set(child, new Set([file]));
  };
  for (const file of ctx.files) {
    if (!file.endsWith(".rs")) continue;
    for (const written of ctx.pathReferencesOf?.(file) ?? []) {
      const ref = parseModuleRef(written);
      if (ref?.kind === "mod") {
        const path = ref.target.split("/");
        // A crate root outside the usual places and a `#[path]` file hold their children beside themselves.
        add(tree.parents, exactModuleFile(selfDirOf(file, ctx), path, ctx) ?? exactModuleFile(dirOf(file), path, ctx), file);
      } else if (ref?.kind === "include") add(tree.includers, includedFile(dirOf(file), ref.target, (f) => ctx.files.has(f)), file);
      else if (ref) add(tree.parents, normalizedJoin(dirOf(file), ref.target), file);
    }
  }
  return tree;
}

/** The file's own module and every module above it, by the declarations and by the directories (a `mod` a macro writes is in no declaration). */
function modulesAbove(file: string, tree: ModuleTree, ctx: ImportResolveContext): ReadonlySet<string> {
  const known = tree.above.get(file);
  if (known) return known;
  const out = new Set([file]);
  for (const f of out) {
    for (const up of parentsOf(f, tree, ctx)) out.add(up);
    for (const host of tree.includers.get(f) ?? []) out.add(host);
  }
  tree.above.set(file, out);
  return out;
}

/** The modules directly above a file: those declaring it, and the one its directory puts it below. */
function parentsOf(file: string, tree: ModuleTree, ctx: ImportResolveContext): string[] {
  const by = parentByDirectory(file, ctx);
  return [...(tree.parents.get(file) ?? []), ...(by ? [by] : [])];
}

/**
 * The nearest module file above `file` in the directories: `a/b/c.rs` is below `a/b.rs`, else `a/b/mod.rs` or a crate
 * root there, else what is above `a/b`. A crate root has none.
 */
function parentByDirectory(file: string, ctx: ImportResolveContext): string | null {
  if (/(?:^|\/)(?:lib|main)\.rs$/.test(file)) return null;
  for (const dir of ancestorDirs(file)) {
    for (const f of [`${dir}.rs`, ...["mod.rs", "lib.rs", "main.rs"].map((root) => join(dir, root))]) {
      if (f !== file && ctx.files.has(f)) return f;
    }
  }
  return null;
}

/** Whether a file is in the module `scope` names from `declaringFile`, or below it (`LanguagePluginManifest.seesRestrictedMember`). */
export function seesRestrictedRustMember(declaringFile: string, scope: string, fromFile: string, ctx: ImportResolveContext): boolean {
  const build = (): ModuleTree => moduleTree(ctx);
  const tree = ctx.memo ? ctx.memo("rust-module-tree", build) : build();
  const above = modulesAbove(fromFile, tree, ctx);
  const inside = (modules: ReadonlySet<string>): boolean => [...modules].some((m) => above.has(m));
  let modules = withIncluders([declaringFile], tree);
  const path = scope.split("::").filter((s) => s && s !== "self");
  while (path[0] === "super") {
    path.shift();
    modules = withIncluders([...modules, ...[...modules].flatMap((m) => parentsOf(m, tree, ctx))], tree);
  }
  if (inside(modules)) return true;
  if (path.length === 0) return false;
  // `crate`, `crate::league`: from each crate that builds the file (a `#[path]` can load it into several).
  const named = path[0] === "crate" ? path.slice(1) : path;
  const crates = cratesOf(declaringFile, tree, ctx);
  const callers = cratesOf(fromFile, tree, ctx);
  if (crates.size === 0 || callers.size === 0) return true;
  for (const src of crates) {
    let file: string | null = null;
    for (let k = named.length; k > 0 && !file; k--) file = exactModuleFile(src, named.slice(0, k), ctx);
    if (file ? inside(withIncluders([file], tree)) : callers.has(src)) return true;
  }
  return false;
}

/** The source directories of the crates a file is built into. */
function cratesOf(file: string, tree: ModuleTree, ctx: ImportResolveContext): Set<string> {
  return new Set([...modulesAbove(file, tree, ctx)].map((f) => crateSrcOf(f, ctx)).filter((src) => src !== null));
}

function withIncluders(files: readonly string[], tree: ModuleTree): Set<string> {
  const out = new Set(files);
  for (const f of out) for (const host of tree.includers.get(f) ?? []) out.add(host);
  return out;
}

const dirOf = (path: string): string => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
