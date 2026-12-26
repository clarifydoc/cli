import type { DeclaredPackage } from "../../../types/language-plugin.js";
import { parseJson } from "../../../core/cut-text.js";

/**
 * Readers for the lockfiles that sit beside a manifest: the versions the
 * package manager actually INSTALLED, keyed by package name (lowercased). A
 * manifest declares a range (`^4.17.0`); a vulnerability database needs the
 * exact version, and taking a range's lower bound is a guess that reports
 * advisories the install does not have.
 */

/** Record each package's installed version from `locked` (name → version), as `resolvedVersion`. */
export function withLocked(pkgs: DeclaredPackage[], locked: ReadonlyMap<string, string> | null): DeclaredPackage[] {
  if (!locked || locked.size === 0) return pkgs;
  for (const p of pkgs) {
    const v = locked.get(p.name.toLowerCase());
    if (v) p.resolvedVersion = v;
  }
  return pkgs;
}

/** Set each package's `license` from a name → licence map read off its lockfile. */
export function withLicenses(pkgs: DeclaredPackage[], licenses: ReadonlyMap<string, string> | null): DeclaredPackage[] {
  if (!licenses || licenses.size === 0) return pkgs;
  for (const p of pkgs) {
    const l = licenses.get(p.name.toLowerCase());
    if (l) p.license = l;
  }
  return pkgs;
}

/** A lock's JSON, parsed once for a caller that reads it several times (`parseLockJson`); null when the text is no JSON. */
export type ParsedLockJson = { value: unknown } | null;

/** `package-lock.json`'s text parsed once, to hand to `parsePackageLock` and `packageLockLicenses` for each member of a workspace. */
export function parseLockJson(text: string): ParsedLockJson {
  try {
    return { value: parseJson(text) };
  } catch {
    return null;
  }
}

/** The licences npm writes into `package-lock.json` (v2+: `packages["node_modules/x"].license`). */
export function packageLockLicenses(text: string, json?: ParsedLockJson): Map<string, string> {
  const out = new Map<string, string>();
  try {
    const lock = (json ? json.value : parseJson(text)) as { packages?: Record<string, { license?: unknown }> };
    for (const [path, entry] of Object.entries(lock.packages ?? {})) {
      const m = /^node_modules\/((?:@[^/]+\/)?[^/]+)$/.exec(path);
      if (m && typeof entry?.license === "string") out.set(m[1]!.toLowerCase(), entry.license);
    }
  } catch {
    /* not JSON: no licences */
  }
  return out;
}

/** The licences in `composer.lock` (`packages[].license: ["MIT"]`), several joined with OR. */
export function composerLockLicenses(text: string): Map<string, string> {
  const out = new Map<string, string>();
  try {
    const lock = parseJson(text) as { packages?: Array<{ name?: unknown; license?: unknown }>; "packages-dev"?: Array<{ name?: unknown; license?: unknown }> };
    for (const p of [...(lock.packages ?? []), ...(lock["packages-dev"] ?? [])]) {
      const ls = Array.isArray(p.license) ? p.license.filter((x): x is string => typeof x === "string") : [];
      if (typeof p.name === "string" && ls.length) out.set(p.name.toLowerCase(), ls.length === 1 ? ls[0]! : `(${ls.join(" OR ")})`);
    }
  } catch {
    /* not JSON: no licences */
  }
  return out;
}

/** `[[package]] name = "x" version = "y"` blocks: Cargo.lock, poetry.lock, uv.lock. */
export function parseTomlPackageLock(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const block of text.split(/^\[\[package\]\]\s*$/m).slice(1)) {
    const name = /^name\s*=\s*"([^"]+)"/m.exec(block)?.[1];
    const version = /^version\s*=\s*"([^"]+)"/m.exec(block)?.[1];
    // A name locked at two versions: no one installed version to report.
    if (name && version) {
      const key = name.toLowerCase();
      if (out.has(key) && out.get(key) !== version) out.set(key, "");
      else out.set(key, version);
    }
  }
  for (const [k, v] of out) if (!v) out.delete(k);
  return out;
}

/** npm `package-lock.json` (lockfile v1, v2, v3): the top-level installs, and a workspace `member`'s own nested ones over them. */
export function parsePackageLock(text: string, member?: string, parsed?: ParsedLockJson): Map<string, string> {
  const out = new Map<string, string>();
  const read = parsed === undefined ? parseLockJson(text) : parsed;
  if (!read) return out;
  const lock = read.value as { packages?: Record<string, { version?: string }>; dependencies?: Record<string, { version?: string }> };
  if (lock.packages) {
    for (const [path, entry] of Object.entries(lock.packages)) {
      // `node_modules/a`, not `node_modules/a/node_modules/b` (a nested copy).
      const m = /^node_modules\/((?:@[^/]+\/)?[^/]+)$/.exec(path);
      if (m && typeof entry?.version === "string") out.set(m[1]!.toLowerCase(), entry.version);
    }
    if (member) {
      const prefix = `${member}/node_modules/`;
      for (const [path, entry] of Object.entries(lock.packages)) {
        const name = path.startsWith(prefix) ? path.slice(prefix.length) : "";
        if (/^(?:@[^/]+\/)?[^/]+$/.test(name) && typeof entry?.version === "string") out.set(name.toLowerCase(), entry.version);
      }
    }
  } else if (lock.dependencies) {
    for (const [name, entry] of Object.entries(lock.dependencies)) {
      if (typeof entry?.version === "string") out.set(name.toLowerCase(), entry.version);
    }
  }
  return out;
}

/** Yarn classic `yarn.lock`: `"name@range", name@range2:` then `  version "x"`. */
export function parseYarnLock(text: string): Map<string, string> {
  const out = new Map<string, string>();
  let names: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line && !line.startsWith(" ") && !line.startsWith("#") && line.endsWith(":")) {
      names = line.slice(0, -1).split(",").map((s) => s.trim().replace(/^"|"$/g, ""))
        .map((spec) => spec.slice(0, spec.lastIndexOf("@") > 0 ? spec.lastIndexOf("@") : spec.length).toLowerCase());
      continue;
    }
    const v = /^\s+version:?\s+"?([^"\s]+)"?/.exec(line);
    if (v && names.length) {
      for (const n of names) if (!out.has(n)) out.set(n, v[1]!);
      names = [];
    }
  }
  return out;
}

/** Composer `composer.lock`: `packages` and `packages-dev`, versions without the `v`. */
export function parseComposerLock(text: string): Map<string, string> {
  const out = new Map<string, string>();
  let json: { packages?: Array<{ name?: string; version?: string }>; "packages-dev"?: Array<{ name?: string; version?: string }> };
  try {
    json = parseJson(text) as typeof json;
  } catch {
    return out;
  }
  for (const p of [...(json.packages ?? []), ...(json["packages-dev"] ?? [])]) {
    if (typeof p.name === "string" && typeof p.version === "string") out.set(p.name.toLowerCase(), p.version.replace(/^v(?=\d)/, ""));
  }
  return out;
}

/** Pipenv `Pipfile.lock`: `default` and `develop`, `"==x"` versions. */
export function parsePipfileLock(text: string): Map<string, string> {
  const out = new Map<string, string>();
  let json: { default?: Record<string, { version?: string }>; develop?: Record<string, { version?: string }> };
  try {
    json = parseJson(text) as typeof json;
  } catch {
    return out;
  }
  for (const group of [json.default, json.develop]) {
    for (const [name, entry] of Object.entries(group ?? {})) {
      const v = /^==\s*(.+)$/.exec(entry?.version ?? "")?.[1];
      if (v) out.set(name.toLowerCase(), v);
    }
  }
  return out;
}

/**
 * pnpm `pnpm-lock.yaml`: one importer's (default the root's, `importer` a workspace member's directory) direct dependencies — lockfile
 * v6/v9 (`importers: .: dependencies: name: { specifier, version }`) and v5
 * (top-level `dependencies: name: version`). A version's peer suffix
 * (`1.2.3(react@18.2.0)`) is dropped.
 */
export function parsePnpmLock(text: string, importer = "."): Map<string, string> {
  const out = new Map<string, string>();
  const lines = text.split(/\r?\n/);
  let inRoot = false;
  let inDeps = false;
  let current: string | null = null;
  const importers = /^importers:\s*$/m.test(text);
  for (const line of lines) {
    const indent = line.length - line.trimStart().length;
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    if (importers) {
      if (indent === 0) { inRoot = false; inDeps = false; continue; }
      if (indent === 2) { inRoot = t.replace(/^['"]|['"]:$|:$/g, "") === importer; inDeps = false; continue; }
      if (!inRoot) continue;
      if (indent === 4) { inDeps = /^(?:dependencies|devDependencies|optionalDependencies):$/.test(t); continue; }
      if (!inDeps) continue;
      if (indent === 6) { current = t.replace(/:$/, "").replace(/^['"]|['"]$/g, ""); continue; }
      const v = /^version:\s*['"]?([^'"(\s]+)/.exec(t);
      if (indent === 8 && v && current) out.set(current.toLowerCase(), v[1]!);
    } else {
      if (indent === 0) { inDeps = /^(?:dependencies|devDependencies|optionalDependencies):$/.test(t); continue; }
      const m = /^['"]?([^'":]+)['"]?:\s*['"]?([^'"(\s]+)/.exec(t);
      // v5 joins the peer suffix with `_` (`1.0.0_vite@5.0.0`).
      if (inDeps && indent === 2 && m) out.set(m[1]!.toLowerCase(), m[2]!.split("_")[0]!);
    }
  }
  return out;
}
