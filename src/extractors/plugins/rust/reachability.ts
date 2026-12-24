import { join } from "path";
import type { FileAnalysis } from "../../../types/analysis.js";
import type {
  ReachabilityHooks,
  ReachabilityLoadContext,
  ReachabilityModel,
} from "../../../types/language-plugin.js";
import { normalize, dirOf, readText } from "../shared/reachability-kit.js";
import { includedFile, parseModuleRef } from "./module-refs.js";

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
 * The references of each file are `extractRustModuleRefs`' ([module-refs.ts](module-refs.ts)).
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
      const parsed = parseModuleRef(ref);
      if (!parsed) return [];
      if (parsed.kind !== "mod") {
        const hit = parsed.kind === "include" ? includedFile(dir, parsed.target, (f) => files.has(f)) : normalize(`${dir}/${parsed.target}`);
        return hit !== null && files.has(hit) ? [hit] : [];
      }
      // A crate root and a `mod.rs` declare their children beside themselves;
      // any other `foo.rs` declares them in `foo/`.
      const base = crateRootReason(fromFile) || /(?:^|\/)mod\.rs$/.test(fromFile)
        ? dir
        : `${dir ? `${dir}/` : ""}${fromFile.slice(dir ? dir.length + 1 : 0).replace(/\.rs$/, "")}`;
      for (const candidate of [`${base}/${parsed.target}.rs`, `${base}/${parsed.target}/mod.rs`]) {
        const c = normalize(candidate);
        if (files.has(c)) return [c];
      }
      return [];
    },
  };
}
