import type { FileAnalysis } from "../../../types/analysis.js";
import type { RouteResolver } from "../../route-resolvers/base.js";
import type { ProjectContext } from "../../../types/project.js";
import { RUST_NEST_FACT, type RustNestFacts } from "./routes.js";
import { moduleOf, resolvePath } from "./rocket-mounts.js";

/**
 * axum `.nest("/api", api::routes())` and actix `.configure(routes::cfg)` whose
 * callee lives in another file. Per file the plugin reports the nests and
 * configures (with the scope prefix they sit under), the fn each route line is
 * declared in and the `use` renames; this pass resolves each callee path to a
 * module and prefixes the routes of that fn — chained, so a nest inside a
 * nested fn composes. Same-file callees were composed per file already.
 */
/** A file under a crate's `examples/`, `benches/` or `tests/` is a program of its own: no nest names it by a module path. */
const TARGET_DIR_RE = /(?:^|\/)(?:examples|benches|tests)\//;

export const rustNestResolver: RouteResolver = {
  id: "rust-nests",
  languages: ["rust"],
  priority: 46,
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

    /** The (file, fn) a callee path names from `from`, when it is a fn that file's facts know. */
    const target = (callee: string, from: Entry): { entry: Entry; fn: string } | null => {
      const segs = callee.split("::");
      const head = from.facts.uses[segs[0]!];
      const written = head ? [...head.split("::"), ...segs.slice(1)].join("::") : callee;
      const candidates = new Set([resolvePath(written, from.module), written.replace(/^crate::/, "")]);
      const hits: Array<{ entry: Entry; fn: string }> = [];
      const add = (entry: Entry | undefined, fn: string): void => {
        if (entry && entry !== from && knows(entry, fn) && !hits.some((h) => h.entry === entry)) hits.push({ entry, fn });
      };
      for (const c of candidates) {
        const parts = c.split("::");
        const fn = parts.pop()!;
        add(byModule.get(`${crateOf(from.file.filePath)}\0${parts.join("::")}`), fn);
      }
      const parts = written.split("::");
      const fnName = parts.pop()!;
      // Another crate (`league_api::routes`, a path through a workspace crate's name): the import resolver names the file,
      // following a module that only re-exports another (`pub use real_crate::groups::*`) by the fn's name.
      if (hits.length === 0 && parts.length > 0) {
        const file = ctx?.resolveImport?.(from.file.filePath, parts.join("::"), fnName);
        if (file) add(byFile.get(file), fnName);
      }
      // A crate whose root is not under `src/` and a module loaded by `#[path]`: the crate's directory name, then the one module of that name.
      if (hits.length === 0 && parts.length > 0) {
        const norm = (n: string) => n.replace(/-/g, "_");
        const found = entries.filter((e) => {
          if (e === from || !knows(e, fnName) || TARGET_DIR_RE.test(e.file.filePath)) return false;
          const root = crateOf(e.file.filePath);
          if (root === "" || !cargoDirs.has(root)) return false;
          const crate = norm(root.slice(root.lastIndexOf("/") + 1));
          const mod = e.module ? e.module.split("::") : [];
          return parts[0] === crate && mod.join("::") === parts.slice(1).join("::");
        });
        if (found.length === 1) add(found[0], fnName);
      }
      // A module loaded by `#[path = "…"] mod x;` in the calling file (an import of that file): the one candidate that file names.
      if (hits.length === 0 && parts.length > 0) {
        const leaf = parts[parts.length - 1]!;
        const dir = from.file.filePath.includes("/") ? from.file.filePath.slice(0, from.file.filePath.lastIndexOf("/")) : "";
        const named = new Set<string>();
        for (const imp of from.file.imports ?? []) {
          if (!imp.source.endsWith(".rs") || !/^\.\.?\//.test(imp.source) || !imp.specifiers.includes(leaf)) continue;
          const out: string[] = dir ? dir.split("/") : [];
          for (const seg of imp.source.split("/")) {
            if (seg === "..") out.pop();
            else if (seg !== "." && seg !== "") out.push(seg);
          }
          named.add(out.join("/"));
        }
        const found = entries.filter((e) => e !== from && named.has(e.file.filePath) && knows(e, fnName));
        if (found.length === 1) add(found[0], fnName);
      }
      return hits.length === 1 ? hits[0]! : null;
    };

    /** Every nest naming one (file, root fn): `file\0fn` → distinct prefixes with the nest that carries them. */
    const incoming = new Map<string, Array<{ prefix: string; from: Entry; owner: string }>>();
    for (const e of entries) {
      for (const call of e.facts.calls) {
        const t = target(call.callee, e);
        if (!t || localOf(t.entry, t.fn)) continue; // a fn a same-file nest also names is left to that nest
        const key = `${t.entry.file.filePath}\0${t.fn}`;
        const list = incoming.get(key) ?? incoming.set(key, []).get(key)!;
        list.push({ prefix: call.prefix, from: e, owner: call.owner });
      }
    }

    const totalFor = (e: Entry, root: string, depth = 0): string => {
      if (depth > 8) return "";
      const list = incoming.get(`${e.file.filePath}\0${root}`);
      if (!list || new Set(list.map((l) => l.prefix + "\0" + l.from.file.filePath + l.owner)).size > 1) return "";
      const n = list[0]!;
      const up = rootOf(n.from, n.owner);
      return totalFor(n.from, up.root, depth + 1) + up.prefix + n.prefix;
    };

    for (const e of entries) {
      e.file.routes = e.file.routes.map((r) => {
        const owner = e.facts.owners[r.line ?? 0];
        if (owner === undefined || owner === "") return r;
        const add = totalFor(e, rootOf(e, owner).root);
        if (!add) return r;
        return { ...r, path: `${add.replace(/\/+$/, "")}/${r.path.replace(/^\/+/, "")}`.replace(/\/{2,}/g, "/").replace(/\/$/, "") || "/" };
      });
    }
  },
};
