import type { PackageScope } from "../../../types/analysis.js";
import type { DeclaredPackage, ManifestFileContext, PackageManagerSpec } from "../../../types/language-plugin.js";
import { declared, tomlSectionValue, tomlTableStrings } from "../shared/declared-package.js";
import { workspaceRootOf } from "../../shared/workspace-packages.js";
import { parseTomlPackageLock, withLocked } from "../shared/lockfiles.js";

/**
 * The directory (and package) a dependency's table names under another key (`stands = { package = "kit", path = "../kit" }`).
 * A renamed package without a path is the registry's published one, even where the workspace holds a crate of that name.
 */
function cargoStandsFor(table: string): DeclaredPackage["standsFor"] {
  const value = (key: string): string | undefined => new RegExp(`(?:^|,)\\s*${key}\\s*=\\s*"([^"]+)"`).exec(table)?.[1];
  const name = value("package");
  const path = value("path");
  return path ? { path, ...(name ? { package: name } : {}) } : undefined;
}

/** Cargo: `Cargo.toml` dependency tables (flat lists and `[dependencies.foo]` tables). */
function parseCargo(text: string, declaredIn: string): DeclaredPackage[] {
  const out: DeclaredPackage[] = [];
  const lines = text.split(/\r?\n/);
  let scope: PackageScope | null = null;
  // A `[dependencies.foo]` table declares the package across several lines;
  // hold it open until the next section (or EOF) so its `version = "…"` is read.
  let pending: { name: string; scope: PackageScope; version: string | null; keys: string[] } | null = null;
  const add = (name: string, version: string | null, scope: PackageScope, table: string): void => {
    const standsFor = cargoStandsFor(table);
    out.push({ ...declared(name, version, "cargo", scope, declaredIn), ...(standsFor ? { standsFor } : {}) });
  };
  const flush = () => { if (pending) { add(pending.name, pending.version, pending.scope, pending.keys.join(",")); pending = null; } };

  for (const raw of lines) {
    const line = raw.replace(/#.*$/, "").trim();
    const section = line.match(/^\[([^\]]+)\]$/);
    if (section) {
      flush();
      const s = section[1]!.trim();
      const table = s.match(/^(dev-|build-)?dependencies\.(.+)$/);
      if (table) {
        scope = null; // inside a table block, not a flat list
        pending = { name: table[2]!, scope: table[1] ? "dev" : "prod", version: null, keys: [] };
      } else if (s === "dependencies" || s.endsWith(".dependencies")) scope = "prod";
      else if (s === "dev-dependencies" || s.endsWith(".dev-dependencies")) scope = "dev";
      else if (s === "build-dependencies" || s.endsWith(".build-dependencies")) scope = "dev";
      else scope = null;
      continue;
    }
    if (pending) {
      const v = line.match(/^version\s*=\s*"([^"]+)"/);
      if (v) pending.version = v[1]!;
      pending.keys.push(line);
      continue;
    }
    if (!scope) continue;
    // name = "1.2" | name = { version = "1.2", ... }
    const dep = line.match(/^([A-Za-z0-9_-]+)\s*=\s*(.+)$/);
    if (!dep) continue;
    const rhs = dep[2]!;
    const version = rhs.match(/^"([^"]+)"/)?.[1] ?? rhs.match(/version\s*=\s*"([^"]+)"/)?.[1] ?? null;
    add(dep[1]!, version, scope, rhs.startsWith("{") ? rhs.slice(1) : "");
  }
  flush();
  return out;
}

/** The `Cargo.lock` of the `[workspace]` above the manifest whose `members` cover its directory and `exclude` does not, parsed once per run, or null. */
async function workspaceLock(file: ManifestFileContext): Promise<ReadonlyMap<string, string> | null> {
  const root = await workspaceRootOf(file, async (read) => {
    const text = await read("Cargo.toml");
    return text && /^\[workspace\][ \t]*$/m.test(text) ? [...tomlTableStrings(text, "workspace", "members"), ...tomlTableStrings(text, "workspace", "exclude").map((g) => `!${g}`)] : null;
  });
  const lock = await root?.read("Cargo.lock");
  return lock ? root!.memo("Cargo.lock", () => parseTomlPackageLock(lock)) : null;
}

export const cargoPackageManager: PackageManagerSpec = {
  ecosystem: "cargo",
  manifests: [{
    files: ["Cargo.toml"],
    async parse(text, file) {
      const own = await file.readSibling("Cargo.lock");
      return withLocked(parseCargo(text, file.declaredIn), own !== null ? (own ? parseTomlPackageLock(own) : null) : await workspaceLock(file));
    },
    // `[package] name = "x"` — not a workspace-only manifest's `[workspace.package]`.
    selfName: (text) => tomlSectionValue(text, ["package"], "name"),
    // `[lib] name = "league_lib"`: what an importer writes when the crate's name differs from its package's
    // (`use league_lib::kickoff`); it names the manifest's own directory.
    localPackages: (text) => {
      const lib = tomlSectionValue(text, ["lib"], "name");
      return lib ? [{ name: lib, path: "." }] : [];
    },
  }],
  // `serde_json::Value` → `serde-json`: a crate is imported with `_` for its `-`.
  importKey(s) {
    const head = s.split("::")[0]!.toLowerCase();
    if (["crate", "self", "super", "std", "core", "alloc"].includes(head)) return null;
    return head.replace(/_/g, "-");
  },
  packageKey: (name) => name.toLowerCase().replace(/_/g, "-"),
  assertsUnused: true,
};
