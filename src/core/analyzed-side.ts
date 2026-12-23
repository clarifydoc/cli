import { createHash } from "crypto";
import { readFile } from "fs/promises";
import type { ChangedHunks } from "./changed-symbols.js";
import { isShebangScriptPlace } from "./file-discovery.js";
import { gitBlobs } from "./git-changed-files.js";
import { insideRoot } from "./inside-root.js";
import { discoveryReads, loadManifestRaw, type Manifest } from "./manifest.js";
import { getLanguageForFile } from "../parsers/language-map.js";

/**
 * Which side of a change the stored analysis read, by content hash: `old` and `new` are the two sides of the diff,
 * `other` a version that is neither (the file was edited, analyzed and edited again). `unknown` when nothing says it:
 * no manifest, a file the analysis never held, or an old side git could not hand over.
 */
export type AnalyzedSide = "old" | "new" | "other" | "unknown";

/** One changed file: the side the analysis read, and its content on both sides (null: no such file there; absent: not read). */
export interface FileSides {
  analyzed: AnalyzedSide;
  old?: Buffer | null;
  new?: Buffer | null;
  /** The new side is not the file on disk (a staged version, a commit): its content has to be parsed from `new`. */
  newElsewhere?: true;
}

const sha256 = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

/** A buffer with every line break written as `\n` or as `\r\n`, byte for byte otherwise. */
function withBreaks(b: Buffer, crlf: boolean): Buffer {
  const lf = b.includes("\r\n") ? Buffer.from(b.toString("latin1").replace(/\r\n/g, "\n"), "latin1") : b;
  return crlf ? Buffer.from(lf.toString("latin1").replace(/\n/g, "\r\n"), "latin1") : lf;
}

/** Whether a manifest hash is of this blob, as stored or as a checkout with `\r\n` line breaks writes it. */
const isBlobOf = (hash: string, blob: Buffer): boolean => sha256(blob) === hash || sha256(withBreaks(blob, true)) === hash;

/** Whether git names this content by the (abbreviated) object id a diff states, `\r\n` read as `\n` where git stored it so. */
function hasObjectId(b: Buffer, oid: string): boolean {
  const named = (x: Buffer): boolean =>
    ["sha1", "sha256"].some((algorithm) => createHash(algorithm).update(`blob ${x.length}\0`).update(x).digest("hex").startsWith(oid));
  return named(b) || (b.includes("\r\n") && named(withBreaks(b, false)));
}

/**
 * Both sides of every file the diff has lines for, and which of them the analysis in `analysisDir` read. The new side is
 * the file on disk when its content has the object id the diff names, else that object (a staged version); `contents` is
 * an edit not made yet, whose old side is the file on disk. A diff that states no object ids does not say what its sides are.
 */
export async function readFileSides(
  root: string,
  analysisDir: string,
  files: readonly string[],
  hunks: ChangedHunks,
  contents?: ReadonlyMap<string, string | null>,
): Promise<Map<string, FileSides>> {
  const manifest = await loadManifestRaw(analysisDir);
  const changed = files.filter((f) => hunks.pairs?.has(f) && insideRoot(root, f) !== null && (manifest?.entries[f] || getLanguageForFile(f) || isShebangScriptPlace(f)));
  const out = new Map<string, FileSides>();
  const onDisk = async (f: string): Promise<Buffer | null> => {
    const abs = insideRoot(root, f);
    return abs === null ? null : readFile(abs).catch(() => null);
  };
  const wanted = new Set<string>();
  for (const f of changed) {
    const disk = await onDisk(f);
    if (contents) {
      const next = contents.get(f);
      out.set(f, { analyzed: "unknown", old: disk, new: typeof next === "string" ? Buffer.from(next) : null });
      continue;
    }
    const ids = hunks.blobs?.get(f);
    const side: FileSides = { analyzed: "unknown", ...(ids?.old === null ? { old: null } : {}), ...(ids?.new === null ? { new: null } : ids?.new && disk ? { new: disk } : {}) };
    if (ids?.old) wanted.add(ids.old);
    if (ids?.new && !(disk && hasObjectId(disk, ids.new))) wanted.add(ids.new);
    out.set(f, side);
  }
  const blobs = wanted.size ? await gitBlobs(root, [...wanted]) : new Map<string, Buffer>();
  const reads = discoveryReads(root);
  for (const [f, side] of out) {
    const ids = hunks.blobs?.get(f);
    const old = ids?.old ? blobs.get(ids.old) : undefined;
    if (old) side.old = old;
    const staged = ids?.new ? blobs.get(ids.new) : undefined;
    if (staged) {
      side.new = staged;
      side.newElsewhere = true;
    }
    side.analyzed = await sideOf(f, side, manifest, reads);
  }
  return out;
}

async function sideOf(file: string, side: FileSides, manifest: Manifest | null, reads: ReturnType<typeof discoveryReads>): Promise<AnalyzedSide> {
  if (!manifest) return "unknown";
  const hash = manifest.entries[file]?.sha256;
  if (!hash) {
    // A deleted file the analysis does not hold was gone when it ran, where the run would have read it.
    const narrowed = manifest.runOptions?.include?.length || manifest.runOptions?.exclude?.length || manifest.runOptions?.maxFiles;
    return side.new === null && side.old && !narrowed && !manifest.skipped?.[file] && (await reads(file, getLanguageForFile(file))) ? "new" : "unknown";
  }
  if (side.new && (side.newElsewhere ? isBlobOf(hash, side.new) : sha256(side.new) === hash)) return "new";
  if (!side.old) return "unknown";
  return isBlobOf(hash, side.old) ? "old" : "other";
}
