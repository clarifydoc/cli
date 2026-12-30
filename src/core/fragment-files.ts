/**
 * Fragment files — a `.def` X-macro table, an `.inc` body — that a plugin reads only where a file of its family includes
 * them (`LanguagePluginManifest.includedFragments`). Discovery lists every file of such an extension, then asks here which
 * ones some includer names; an unclaimed `.def` is a Windows module definition, an unclaimed `.inc` a make fragment or a
 * Pascal switch file, and neither is read as code. Language-agnostic: how an include is spelled is the plugin's.
 */

import { readFileSync } from "fs";
import { posix } from "path";
import type { Language } from "../types/analysis.js";
import { FRAGMENT_CLAIMS, manifestFor, type FragmentClaim } from "../extractors/registry.js";
import { extensionOf } from "./file-extension.js";

/** Whether `path` is a file of an extension some plugin reads only when included. */
export function isFragmentCandidate(path: string): boolean {
  return FRAGMENT_CLAIMS.has(extensionOf(path));
}

/** How `language` reads a claimed fragment, and whether the file is a data table (its macro calls are no function calls). */
export function fragmentClaim(path: string, language: Language): FragmentClaim | undefined {
  return FRAGMENT_CLAIMS.get(extensionOf(path))?.find((c) => c.language === language);
}

/** An include as written, cleaned of separators and a leading `./`; null for a path no include may mean (absolute, drive, NUL). */
function cleanSpelling(spelled: string): string | null {
  const cleaned = spelled.replace(/\\/g, "/").replace(/^\.\//, "");
  return !cleaned || cleaned.includes("\0") || /^[/]/.test(cleaned) || /^[A-Za-z]:/.test(cleaned) ? null : cleaned;
}

/** One extension's candidates, indexed once: a membership set and the paths by final path segment, in candidate order. */
interface FragmentIndex {
  files: ReadonlySet<string>;
  byName: ReadonlyMap<string, readonly string[]>;
}

function indexFragments(files: readonly string[]): FragmentIndex {
  const byName = new Map<string, string[]>();
  for (const f of files) {
    const name = f.slice(f.lastIndexOf("/") + 1);
    (byName.get(name) ?? byName.set(name, []).get(name)!).push(f);
  }
  return { files: new Set(files), byName };
}

/**
 * The candidate an include written `spelled` from a file in `fromDir` means: the file at that path from the includer's
 * directory; else, only when exactly one candidate's path ends with it, that file (an include directory completes the
 * path). Two files ending alike name nothing.
 */
function named(spelled: string, fromDir: string, index: FragmentIndex): string | undefined {
  const cleaned = cleanSpelling(spelled);
  if (!cleaned) return undefined;
  const beside = posix.normalize(posix.join(fromDir, cleaned));
  if (index.files.has(beside)) return beside;
  if (cleaned.startsWith("../")) return undefined;
  const ends = (index.byName.get(cleaned.slice(cleaned.lastIndexOf("/") + 1)) ?? []).filter((c) => c === cleaned || c.endsWith(`/${cleaned}`));
  return ends.length === 1 ? ends[0] : undefined;
}

/** A file's text, or null when it cannot be read. */
function readOrNull(absolutePath: string): string | null {
  try {
    return readFileSync(absolutePath, "utf8");
  } catch {
    return null;
  }
}

/**
 * The candidates (paths from `root`) that a file of their family includes, each with the language that reads it:
 * `includers` are the discovered files, with their language; each claimed fragment is read for includes in turn (a table
 * including another). Reads only files of a family a candidate extension belongs to, and none when there is no candidate.
 */
export function claimedFragments(
  root: string,
  candidates: readonly string[],
  includers: ReadonlyArray<{ relativePath: string; absolutePath: string; language: Language }>,
  read: (absolutePath: string) => string | null = readOrNull,
): Map<string, Language> {
  const claimed = new Map<string, Language>();
  if (candidates.length === 0) return claimed;
  const byExt = new Map<string, string[]>();
  for (const c of candidates) {
    const ext = extensionOf(c);
    (byExt.get(ext) ?? byExt.set(ext, []).get(ext)!).push(c);
  }
  const indexes = new Map([...byExt].map(([ext, files]) => [ext, indexFragments(files)]));
  const queue: Array<{ relativePath: string; absolutePath: string; language: Language; family: string }> = [];
  const families = new Set([...byExt.keys()].flatMap((e) => FRAGMENT_CLAIMS.get(e)!.map((c) => c.family)));
  for (const f of includers) {
    const family = manifestFor(f.language)?.family;
    if (family && families.has(family)) queue.push({ relativePath: f.relativePath, absolutePath: f.absolutePath, language: f.language, family });
  }
  for (let i = 0; i < queue.length; i++) {
    const from = queue[i]!;
    const text = read(from.absolutePath);
    if (!text) continue;
    const dir = posix.dirname(from.relativePath);
    for (const [ext, index] of indexes) {
      for (const claim of FRAGMENT_CLAIMS.get(ext)!) {
        if (claim.ownFilesOnly ? claim.language !== from.language : claim.family !== from.family) continue;
        for (const spelled of claim.includes(text, ext)) {
          const file = claim.resolve ? claim.resolve(from.relativePath, spelled, index.files) : named(spelled, dir, index);
          if (!file || claimed.has(file) || file === from.relativePath) continue;
          claimed.set(file, claim.language);
          queue.push({ relativePath: file, absolutePath: `${root}/${file}`, language: claim.language, family: claim.family });
        }
      }
    }
  }
  return claimed;
}
