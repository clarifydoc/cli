import type { ImportResolveContext } from "../../../types/language-plugin.js";
import { relativeModulePath } from "../shared/path-utils.js";
import { pythonStandardImport } from "./standard-library.js";
import { isDottedName, isModuleText } from "./identifiers.js";

/**
 * Resolve a dotted Python module (`app.api.routes`) to a file in the project.
 *
 * Two things make this harder than the relative case. The module path is
 * absolute from a source root the analysis never learns (it may be the project
 * root, or `src/`, or a package directory), so every ancestor of the importing
 * file is tried as a candidate root, nearest first. And `from pkg import mod`
 * puts the module the caller means in the *specifier*, not the source — so
 * `pkg/<specifier>.py` is tried before `pkg.py` itself.
 *
 * Bounded work: (depth of the importing file) × 4 set lookups, no scan of the
 * project. A bare third-party import (`from fastapi import APIRouter`) simply
 * misses every candidate and returns null, which is the correct answer.
 * Leaf code: the static manifest uses it.
 */
export function resolvePythonModule(
  importingFile: string,
  src: string,
  hasFile: (path: string) => boolean,
  specifier: string | undefined,
): string | null {
  if (!isModuleText(src)) return null;
  const modulePath = src.replace(/\./g, "/");
  const dir = importingFile.includes("/") ? importingFile.slice(0, importingFile.lastIndexOf("/")) : "";

  // Ancestors of the importing file, nearest first, then the project root.
  const roots: string[] = [];
  for (let d = dir; d !== ""; d = d.includes("/") ? d.slice(0, d.lastIndexOf("/")) : "") {
    roots.push(d);
  }
  roots.push("");

  for (const root of roots) {
    const base = root ? `${root}/${modulePath}` : modulePath;
    const candidates = specifier
      ? [`${base}/${specifier}.py`, `${base}/${specifier}/__init__.py`, `${base}.py`, `${base}/__init__.py`]
      : [`${base}.py`, `${base}/__init__.py`];
    for (const candidate of candidates) {
      if (hasFile(candidate) && candidate !== importingFile) return candidate;
    }
  }
  return null;
}

/**
 * The project file a Python import names (`LanguagePluginManifest.resolveImport`):
 * `from clubs.models import Club` → `clubs/models.py`, `import league.sub.fixtures
 * as fx` → `league/sub/fixtures.py`, `from league import base` → `league/base.py`,
 * `from .sub import fixtures` → the module beside the importer. The standard
 * library and packages name no file (null). Leaf code: it reads only `ctx`.
 */
export function resolvePythonImport(importingFile: string, source: string, specifier: string | undefined, ctx: Pick<ImportResolveContext, "files">): string | null {
  if (!source) return null;
  const hasFile = (p: string) => ctx.files.has(p);
  if (!source.startsWith(".")) {
    if (pythonStandardImport(importingFile, source, hasFile)) return null;
    return resolvePythonModule(importingFile, source, hasFile, specifier) ?? underAnotherRoot(importingFile, source, specifier, ctx.files);
  }
  const dir = importingFile.includes("/") ? importingFile.slice(0, importingFile.lastIndexOf("/")) : "";
  const joined = normalizeJoin(dir, relativeModulePath(source));
  // `from . import graph` / `from .pkg import mod` name the module in the specifier.
  const candidates = specifier ? [`${joined}/${specifier}.py`, `${joined}/${specifier}/__init__.py`] : [];
  candidates.push(`${joined}.py`, `${joined}/__init__.py`, `${joined}.pyw`);
  for (const candidate of candidates) {
    if (ctx.files.has(candidate)) return candidate;
  }
  return null;
}

/**
 * A Python import read from the file set alone (`LanguagePluginManifest.resolveImportByFiles`): a dotted import by
 * `resolvePythonModule`; a relative one only where the specifier names a module below it (`from . import graph` →
 * `./graph.py`), any other relative import left to the generic path rules. Asked for `.py` importers only.
 */
export function resolvePythonImportByFiles(importingFile: string, source: string, specifier: string | undefined, hasFile: (path: string) => boolean): string | null | undefined {
  if (!importingFile.endsWith(".py")) return undefined;
  if (!source.startsWith(".") && !source.startsWith("/")) return resolvePythonModule(importingFile, source, hasFile, specifier);
  if (!specifier) return undefined;
  const dir = importingFile.includes("/") ? importingFile.slice(0, importingFile.lastIndexOf("/")) : "";
  const joined = normalizeJoin(dir, relativeModulePath(source));
  for (const ext of [`/${specifier}.py`, `/${specifier}/__init__.py`]) {
    if (hasFile(joined + ext)) return joined + ext;
  }
  return undefined;
}

/** Join a directory and a relative path, resolving `.` and `..` segments, posix-style. */
function normalizeJoin(dir: string, rel: string): string {
  const out: string[] = [];
  for (const part of `${dir}/${rel}`.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

/** Python files by the last two parts of their path, per project file set (built on first use). */
const filesByEnd = new WeakMap<ReadonlySet<string>, Map<string, string[]>>();
/** `league/models.py` of `src/league/models.py`: `models.py` and `__init__.py` alone name hundreds of files. */
const endOf = (path: string): string => path.slice(path.lastIndexOf("/", path.lastIndexOf("/") - 1) + 1);

/**
 * A dotted module no ancestor of the importer roots, found under another source root
 * (`e2e/seed.py` importing `league.models` from `src/league/models.py`): the ONE file whose
 * path ends with the path the import spells. Two segments at least — a bare `utils` names
 * too much —, and never a choice between two.
 */
function underAnotherRoot(importingFile: string, source: string, specifier: string | undefined, files: ReadonlySet<string>): string | null {
  if (!source.includes(".") || !isDottedName(source)) return null;
  let byEnd = filesByEnd.get(files);
  if (!byEnd) {
    byEnd = new Map();
    for (const f of files) {
      if (!f.endsWith(".py")) continue;
      const end = endOf(f);
      (byEnd.get(end) ?? byEnd.set(end, []).get(end)!).push(f);
    }
    filesByEnd.set(files, byEnd);
  }
  const modulePath = source.replace(/\./g, "/");
  const spelled = specifier ? [`${modulePath}/${specifier}.py`, `${modulePath}/${specifier}/__init__.py`] : [];
  spelled.push(`${modulePath}.py`, `${modulePath}/__init__.py`);
  for (const path of spelled) {
    const hits = (byEnd.get(endOf(path)) ?? []).filter((f) => f !== importingFile && f.endsWith(`/${path}`));
    if (hits.length === 1) return hits[0]!;
    if (hits.length > 1) return null;
  }
  return null;
}
