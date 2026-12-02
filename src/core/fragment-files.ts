/**
 * Fragment files — a `.def` X-macro table, an `.inc` body — that a plugin reads only where a file of its family includes
 * them (`LanguagePluginManifest.includedFragments`). Discovery lists every file of such an extension, then asks here which
 * ones some includer names; an unclaimed `.def` is a Windows module definition, an unclaimed `.inc` a make fragment or a
 * Pascal switch file, and neither is read as code. Language-agnostic: how an include is spelled is the plugin's.
 */

import { readFileSync } from "fs";
import { posix } from "path";
import type { Language } from "../types/analysis.js";
import { FRAGMENT_CLAIMS, manifestFor } from "../extractors/registry.js";

/** The extension of a posix path, lowercased, with its dot ("" when none). */
function extensionOf(path: string): string {
  const slash = path.lastIndexOf("/");
  const dot = path.lastIndexOf(".");
  return dot > slash ? path.slice(dot).toLowerCase() : "";
}

/** Whether `path` is a file of an extension some plugin reads only when included. */
export function isFragmentCandidate(path: string): boolean {
  return FRAGMENT_CLAIMS.has(extensionOf(path));
}

/** The language that reads a claimed fragment, and whether the file is a data table (its macro calls are no function calls). */
export function fragmentClaim(path: string): { language: Language; dataOnly: boolean } | undefined {
  const claim = FRAGMENT_CLAIMS.get(extensionOf(path));
  return claim ? { language: claim.language, dataOnly: claim.dataOnly } : undefined;
}

/** Whether an include written `spelled` from a file in `fromDir` can mean `candidate` (a path from the root). */
function names(spelled: string, fromDir: string, candidate: string): boolean {
  const cleaned = spelled.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!cleaned || cleaned.includes("\0") || /^[/]/.test(cleaned) || /^[A-Za-z]:/.test(cleaned)) return false;
  if (posix.normalize(posix.join(fromDir, cleaned)) === candidate) return true;
  // An include directory (`-I include`) completes the written path to the file's.
  return !cleaned.startsWith("../") && (candidate === cleaned || candidate.endsWith(`/${cleaned}`));
}

/**
 * The candidates (paths from `root`) that a file of their family includes: `includers` are the discovered files, with
 * their language; each claimed fragment is read for includes in turn (a table including another). Reads only files of a
 * family a candidate extension belongs to, and none when there is no candidate.
 */
export function claimedFragments(
  root: string,
  candidates: readonly string[],
  includers: ReadonlyArray<{ relativePath: string; absolutePath: string; language: Language }>,
  read: (absolutePath: string) => string | null = (p) => { try { return readFileSync(p, "utf8"); } catch { return null; } },
): Set<string> {
  const claimed = new Set<string>();
  if (candidates.length === 0) return claimed;
  const byExt = new Map<string, string[]>();
  for (const c of candidates) {
    const ext = extensionOf(c);
    (byExt.get(ext) ?? byExt.set(ext, []).get(ext)!).push(c);
  }
  const queue: Array<{ relativePath: string; absolutePath: string; family: string }> = [];
  const families = new Set([...byExt.keys()].map((e) => FRAGMENT_CLAIMS.get(e)!.family));
  for (const f of includers) {
    const family = manifestFor(f.language)?.family;
    if (family && families.has(family)) queue.push({ relativePath: f.relativePath, absolutePath: f.absolutePath, family });
  }
  for (let i = 0; i < queue.length; i++) {
    const from = queue[i]!;
    const text = read(from.absolutePath);
    if (!text) continue;
    const dir = posix.dirname(from.relativePath);
    for (const [ext, files] of byExt) {
      const claim = FRAGMENT_CLAIMS.get(ext)!;
      if (claim.family !== from.family) continue;
      const spellings = claim.includes(text, ext);
      if (spellings.length === 0) continue;
      for (const file of files) {
        if (claimed.has(file) || file === from.relativePath) continue;
        if (!spellings.some((s) => names(s, dir, file))) continue;
        claimed.add(file);
        queue.push({ relativePath: file, absolutePath: `${root}/${file}`, family: claim.family });
      }
    }
  }
  return claimed;
}
