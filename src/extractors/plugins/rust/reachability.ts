import { join } from "path";
import type { FileAnalysis } from "../../../types/analysis.js";
import type {
  ReachabilityHooks,
  ReachabilityLoadContext,
  ReachabilityModel,
} from "../../../types/language-plugin.js";
import { normalize, dirOf, readText } from "../shared/reachability-kit.js";

/**
 * How Cargo finds Rust files — the model dead-code analysis walks.
 *
 * Rust is the precise case: the compiler builds a crate from its root file
 * (`src/main.rs`, `src/lib.rs`, `src/bin/*.rs`, `tests/*.rs`, …) by following
 * `mod x;` declarations, and a `.rs` file no declaration reaches is not
 * compiled at all. `use` never loads a file — it names items in modules that
 * `mod` already declared — so it resolves to nothing here (the component
 * graph's `use` edges still count, which only adds reachability).
 *
 * Per-file references come from {@link extractRustModuleRefs}, in this
 * dialect: `mod:<name>` (a `mod name;`, nested under inline modules as
 * `mod:outer/name`), `path:<file>` (`#[path = "…"]`, also inside a
 * `cfg_attr`) and `include:<file>` (`include!("…")`), both relative to the
 * declaring file's directory.
 */

/** Crate-root files Cargo discovers by convention, relative to the crate. */
const CRATE_ROOT_RE =
  /^(?:src\/(?:main|lib)\.rs|src\/bin\/[^/]+\.rs|src\/bin\/[^/]+\/main\.rs|(?:examples|tests|benches)\/[^/]+\.rs|(?:examples|tests|benches)\/[^/]+\/main\.rs|build\.rs)$/;

export const rustReachability: ReachabilityHooks = { load: loadRustReachability };

async function loadRustReachability(ctx: ReachabilityLoadContext): Promise<ReachabilityModel> {
  const files = ctx.files;
  // Crates: project roots holding a Cargo.toml, innermost first.
  const crates: string[] = [];
  const manifestEntries: Array<{ file: string; reason: string }> = [];
  for (const root of [...new Set(["", ...ctx.roots])]) {
    const toml = await readText(join(ctx.projectRoot, root, "Cargo.toml"));
    if (toml === null) continue;
    crates.push(root);
    // `[[bin]] path = "…"`, `[lib] path`, `[[example]]`/`[[test]]`/`[[bench]]`
    // paths and a custom `build = "…"` script.
    for (const m of toml.matchAll(/^[^\S\r\n\u2028\u2029]*(path|build)\s*=\s*"([^"]+\.rs)"/gm)) {
      const file = normalize(root ? `${root}/${m[2]}` : m[2]!);
      if (files.has(file)) manifestEntries.push({ file, reason: `Cargo.toml ${m[1]}` });
    }
  }
  crates.sort((a, b) => b.length - a.length);
  manifestEntries.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const manifestFiles = new Set(manifestEntries.map((e) => e.file));

  const crateOf = (file: string): string | undefined =>
    crates.find((c) => c === "" || file.startsWith(c + "/"));
  const crateRootReason = (file: string): string | null => {
    if (manifestFiles.has(file)) return "Cargo.toml target";
    const crate = crateOf(file);
    if (crate === undefined) return null;
    const rel = crate ? file.slice(crate.length + 1) : file;
    return CRATE_ROOT_RE.test(rel) ? "Cargo crate root" : null;
  };

  return {
    manifestEntries,
    judgeExports: false,

    entryReason(analysis: FileAnalysis): string | null {
      const reason = crateRootReason(analysis.filePath);
      return reason && !/(?:^|\/)build\.rs$/.test(analysis.filePath) ? reason : null;
    },

    // Cargo runs the build script; it is no evidence of where the program starts.
    passiveReason(analysis: FileAnalysis): string | null {
      return /(?:^|\/)build\.rs$/.test(analysis.filePath) && crateRootReason(analysis.filePath) ? "Cargo build script" : null;
    },

    // `use` names items, never files.
    resolve: () => [],

    resolvePath(fromFile: string, ref: string): string[] {
      const dir = dirOf(fromFile);
      const file = /^(?:path|include):(.*)$/s.exec(ref)?.[1];
      if (file !== undefined) {
        const hit = normalize(`${dir}/${file}`);
        return files.has(hit) ? [hit] : [];
      }
      if (!ref.startsWith("mod:")) return [];
      // A crate root and a `mod.rs` declare their children beside themselves;
      // any other `foo.rs` declares them in `foo/`.
      const base = crateRootReason(fromFile) || /(?:^|\/)mod\.rs$/.test(fromFile)
        ? dir
        : `${dir ? `${dir}/` : ""}${fromFile.slice(dir ? dir.length + 1 : 0).replace(/\.rs$/, "")}`;
      const name = ref.slice(4);
      for (const candidate of [`${base}/${name}.rs`, `${base}/${name}/mod.rs`]) {
        const c = normalize(candidate);
        if (files.has(c)) return [c];
      }
      return [];
    },
  };
}

/**
 * `mod name;` declarations (not inline `mod name { … }` blocks), with the
 * inline modules they sit in, plus `#[path = "…"]` overrides and `include!`.
 *
 * A crate is built from its root (`src/main.rs`, `src/lib.rs`, `src/bin/*.rs`, `tests/*.rs`) by following `mod x;`
 * (nested under inline modules as `mod:outer/name`) and `#[path = "…"]`/`include!("…")` (`path:<file>`, `include:<file>`,
 * relative to the declaring file's directory); a path a `cfg_attr` states holds under its condition only, so it stands
 * beside `mod:name`; a `.rs` file no declaration reaches is not compiled. `use` never loads a file, so it resolves to
 * nothing here (component-graph `use` edges still count, which only adds reachability).
 */
export function extractRustModuleRefs(lines: string[]): string[] {
  const out: string[] = [];
  let pendingPath: string | null = null;
  let conditionalPaths: string[] = [];
  // The attribute being read, which may be written over several lines, and its open brackets.
  let attribute = "";
  let brackets = 0;
  // Inline modules currently open, with the brace depth each opened at.
  const inline: Array<{ name: string; depth: number }> = [];
  let depth = 0;
  for (const raw of lines) {
    const line = stripCommentsAndStrings(raw).trim();
    const original = raw.trim();
    const inAttribute = brackets > 0 || line.startsWith("#[");
    if (inAttribute) {
      attribute += `${original} `;
      for (const ch of line) {
        if (ch === "[") brackets++;
        else if (ch === "]") brackets--;
      }
      if (brackets <= 0) {
        const attr = /#\[\s*path\s*=\s*"([^"]+)"\s*\]/.exec(attribute);
        if (attr) pendingPath = attr[1]!;
        if (/#\[\s*cfg_attr\b/.test(attribute)) {
          for (const m of attribute.matchAll(/,\s*path\s*=\s*"([^"]+\.rs)"/g)) conditionalPaths.push(m[1]!);
        }
        attribute = "";
        brackets = 0;
      }
    }
    const decl = /^(?:#\[[^\]]*\]\s*)*(?:pub(?:\s*\([^)]*\))?\s+)?mod\s+(?:r#)?([A-Za-z_]\w*)\s*(;|\{)/.exec(line);
    if (decl) {
      if (decl[2] === ";") {
        const prefix = inline.map((m) => m.name).join("/");
        for (const path of conditionalPaths) out.push(`path:${path}`);
        out.push(pendingPath ? `path:${pendingPath}` : `mod:${prefix ? `${prefix}/` : ""}${decl[1]}`);
      } else {
        inline.push({ name: decl[1]!, depth });
      }
      pendingPath = null;
      conditionalPaths = [];
    } else if (line && !inAttribute) {
      // An attribute applies to the next item only.
      pendingPath = null;
      conditionalPaths = [];
    }
    for (const inc of original.matchAll(/\binclude!\s*\(\s*"([^"]+\.rs)"\s*\)/g)) out.push(`include:${inc[1]}`);
    for (const ch of line) {
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        while (inline.length > 0 && depth <= inline[inline.length - 1]!.depth) inline.pop();
      }
    }
  }
  return [...new Set(out)];
}

/** Line comments and string/char literal bodies removed, so their braces don't count. */
function stripCommentsAndStrings(line: string): string {
  return line
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .replace(/'(?:[^'\\]|\\.)'/g, "''")
    .replace(/\/\/.*$/, "");
}

