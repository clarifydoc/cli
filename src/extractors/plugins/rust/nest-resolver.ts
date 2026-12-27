import { posix } from "node:path";
import type { FileAnalysis } from "../../../types/analysis.js";
import type { RouteResolver } from "../../route-resolvers/base.js";
import type { ProjectContext } from "../../../types/project.js";
import { RUST_NEST_FACT, type RustNestFacts } from "./routes.js";
import { moduleOf, resolvePath } from "./rocket-mounts.js";
import { resolveRouterFunctions, type RouterCall } from "../shared/router-functions.js";
import { ownValue } from "../../shared/own-value.js";

/**
 * axum `.nest("/api", api::routes())` and actix `.configure(routes::cfg)` whose
 * callee lives in another file. Per file the plugin reports the nests and
 * configures (with the scope prefix they sit under), the fn each route line is
 * declared in and the `use` renames; this pass resolves each callee path to a
 * module and prefixes the routes of that fn — chained, so a nest inside a
 * nested fn composes. Same-file callees were composed per file already.
 */
/** A file under a crate's `examples/`, `benches/` or `tests/` is a program of its own: no nest names it by a module path. */
/** The most full prefixes one fn's routes are stated under; a fn placed under more leaves them as written. */
const MAX_PLACEMENTS = 8;
/** The deepest chain of nests read; a deeper one is left as written. */
const MAX_NEST_DEPTH = 8;

const TARGET_DIR_RE = /(?:^|\/)(?:examples|benches|tests)\//;

export const rustNestResolver: RouteResolver = {
  id: "rust-nests",
  languages: ["rust"],
  priority: 46,
  consumes: [RUST_NEST_FACT],
  resolve(analyses: FileAnalysis[], ctx: ProjectContext): void {
    interface Entry { file: FileAnalysis; facts: RustNestFacts; module: string }
    /** The directories holding a `Cargo.toml`: a crate's root, wherever its sources sit (`src/`, or `[lib] path = "lib.rs"`). */
    const cargoDirs = new Set<string>();
    for (const a of analyses) if (/(?:^|\/)Cargo\.toml$/.test(a.filePath)) cargoDirs.add(a.filePath.replace(/(?:^|\/)?Cargo\.toml$/, ""));
    /** The nearest crate root above a file ("" when none is analyzed: the files then share one key, as before). */
    const crateOf = (filePath: string): string => {
      for (let dir = filePath.includes("/") ? filePath.slice(0, filePath.lastIndexOf("/")) : ""; ; dir = dir.includes("/") ? dir.slice(0, dir.lastIndexOf("/")) : "") {
        if (cargoDirs.has(dir)) return dir;
        if (dir === "") return "";
      }
    };
    /** A file's module path inside its crate: `src/a/b.rs` and `a/b.rs` are both `a::b`; `lib.rs`, `main.rs`, `mod.rs` are their directory. */
    const modOf = (filePath: string): string => {
      const root = crateOf(filePath);
      const rel = root && filePath.startsWith(root + "/") ? filePath.slice(root.length + 1) : filePath;
      return moduleOf(rel.startsWith("src/") ? rel : "src/" + rel);
    };
    const byModule = new Map<string, Entry>();
    const byFile = new Map<string, Entry>();
    const entries: Entry[] = [];
    for (const a of analyses) {
      const facts = a.routeFacts?.find((r) => r.kind === RUST_NEST_FACT)?.data as RustNestFacts | undefined;
      if (!facts) continue;
      const e = { file: a, facts, module: modOf(a.filePath) };
      byModule.set(`${crateOf(a.filePath)}\0${e.module}`, e);
      byFile.set(a.filePath, e);
      entries.push(e);
    }
    if (!entries.some((e) => e.facts.calls.length > 0)) return;

    const localOf = (e: Entry, fn: string) => e.facts.local.find((l) => l.fn === fn);
    /** The outermost fn a same-file nest chain reaches, and the prefix that chain adds. */
    const rootOf = (e: Entry, fn: string): { root: string; prefix: string } => {
      let root = fn;
      let prefix = "";
      const seen = new Set<string>();
      for (let n = localOf(e, root); n && !seen.has(root); n = localOf(e, root)) {
        seen.add(root);
        prefix = n.prefix + prefix;
        root = n.owner;
      }
      return { root, prefix };
    };
    const knows = (e: Entry, fn: string): boolean =>
      Object.values(e.facts.owners).includes(fn) || e.facts.local.some((l) => l.fn === fn || l.owner === fn) || e.facts.calls.some((c) => c.owner === fn);

    /**
     * Entries by `crate directory name\0module` for the crate-name fallback, built once: a crate whose root is not under
     * `src/` is named by its directory (`-` for `_`). Files of `examples/`, `benches/` and `tests/` are left out.
     */
    const byCrateName = new Map<string, Entry[]>();
    for (const e of entries) {
      const root = crateOf(e.file.filePath);
      if (root === "" || TARGET_DIR_RE.test(e.file.filePath)) continue;
      const key = `${posix.basename(root).replace(/-/g, "_")}\0${e.module}`;
      (byCrateName.get(key) ?? byCrateName.set(key, []).get(key)!).push(e);
    }

    /** The (file, fn) a callee path names from `from`, when it is a fn that file's facts know. */
    const target = (callee: string, from: Entry): { entry: Entry; fn: string } | null => {
      const segs = callee.split("::");
      const head = ownValue(from.facts.uses, segs[0]!);
      const written = head ? [...head.split("::"), ...segs.slice(1)].join("::") : callee;
      const parts = written.split("::");
      const fnName = parts.pop()!;
      const usable = (e: Entry | undefined): e is Entry => e !== undefined && e !== from && knows(e, fnName);
      /** The one usable entry among `list`: a namesake is no answer. */
      const only = (list: Array<Entry | undefined>): Entry[] => {
        const found = list.filter(usable);
        return found.length === 1 ? found : [];
      };
      const crateKey = crateOf(from.file.filePath);
      const sameCrate = (path: string): Entry | undefined => {
        const mod = path.split("::");
        mod.pop();
        return byModule.get(`${crateKey}\0${mod.join("::")}`);
      };
      /** Strategies in order; the first to name one entry wins. Only the first applies to a bare name. */
      const strategies: Array<() => Entry[]> = [
        // The module in the same crate, as the `use` renames and `crate::` / `self::` / `super::` read it.
        () => {
          const hit: Entry[] = [];
          for (const c of new Set([resolvePath(written, from.module), written.replace(/^crate::/, "")])) {
            const e = sameCrate(c);
            if (usable(e) && !hit.includes(e)) hit.push(e);
          }
          return hit;
        },
        // Another crate (`league_api::routes`, a path through a workspace crate's name): the import resolver names the file,
        // following a module that only re-exports another (`pub use real_crate::groups::*`) by the fn's name.
        () => {
          const file = ctx.resolveImport?.(from.file.filePath, parts.join("::"), fnName);
          return file ? [byFile.get(file)].filter(usable) : [];
        },
        // A crate whose root is not under `src/`: the crate's directory name, then the one module of that name.
        () => only(byCrateName.get(`${parts[0]}\0${parts.slice(1).join("::")}`) ?? []),
        // A module loaded by `#[path = "…"] mod x;` in the calling file (an import of that file): the one candidate that file names.
        () => {
          const leaf = parts[parts.length - 1]!;
          const dir = posix.dirname(from.file.filePath);
          const named = new Set<string>();
          for (const imp of from.file.imports ?? []) {
            if (imp.source.endsWith(".rs") && /^\.\.?\//.test(imp.source) && imp.specifiers.includes(leaf)) named.add(posix.join(dir, imp.source));
          }
          return only(entries.filter((e) => named.has(e.file.filePath)));
        },
      ];
      for (const [k, strategy] of strategies.entries()) {
        if (k > 0 && parts.length === 0) break;
        const hits = strategy();
        if (hits.length === 1) return { entry: hits[0]!, fn: fnName };
        if (hits.length > 1) return null;
      }
      return null;
    };

    // Each nest becomes a call of the shared router-function pass (../shared/router-functions.ts): a fn's routes are
    // served at every prefix the nests reaching it compose, chained through the fn each nest sits in. A nest inside a
    // same-file chain is made by that chain's outermost fn (`rootOf`) and carries the chain's prefix, which the routes
    // already hold. `callee` is the key the pass joins on, already resolved here by module path.
    const keyOf = (e: Entry, fn: string) => `${e.file.filePath}#${fn}`;
    const calls: Array<{ caller: FileAnalysis; owner?: string; call: RouterCall }> = [];
    for (const e of entries) {
      for (const call of e.facts.calls) {
        const t = target(call.callee, e);
        if (!t || localOf(t.entry, t.fn)) continue; // a fn a same-file nest also names is left to that nest
        const up = rootOf(e, call.owner);
        calls.push({ caller: e.file, ...(up.root ? { owner: up.root } : {}), call: { callee: keyOf(t.entry, t.fn), prefix: up.prefix + call.prefix, relative: up.root !== "", guards: [] } });
      }
    }
    for (const e of entries) {
      for (const r of e.file.routes) {
        const owner = e.facts.owners[r.line ?? 0];
        if (owner === undefined || owner === "") continue;
        r.owner = `fn:${rootOf(e, owner).root}`;
      }
    }
    resolveRouterFunctions(analyses, {
      unitOf: (file) => file,
      target: (callee) => callee,
      calls: () => calls,
      maxPlacements: MAX_PLACEMENTS,
      maxDepth: MAX_NEST_DEPTH,
      keepRootPlacement: true,
    });
  },
};
