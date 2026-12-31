import { posix } from "node:path";
import type { FileAnalysis } from "../../../types/analysis.js";
import { folderOf, normalizeJoin, sharedFolders } from "../shared/path-utils.js";

/**
 * Which headers the files of a Windows program read. A path that leads to a file from the includer's own folder means that
 * file. Any other means the nearest headers of its file name: which folders the compiler looks in, only the build knows.
 */
export interface Includes {
  /** The file and the headers it includes, itself or through others. */
  of(file: FileAnalysis): ReadonlySet<FileAnalysis>;
  /** The headers a script reads, itself or through other scripts, and those of the scripts that include it. */
  ofScript(script: FileAnalysis): ReadonlySet<FileAnalysis>;
}

const INCLUDE = /^[ \t]*(?:#[ \t]*include|rcinclude)[ \t]+["<]?([^\s"<>]+)/i;
const HEADER = /\.(?:h|hh|hpp|hxx|inl)$/i;

export const nearness = (from: string, folder: string): number => (from === folder ? Number.MAX_SAFE_INTEGER : sharedFolders(from, folder));

/** The paths a script includes, as written. */
export function includedBy(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    const written = INCLUDE.exec(line)?.[1];
    if (written) out.push(written.replace(/\\+/g, "/"));
  }
  return out;
}

const same = (path: string): string => path.toLowerCase();
const nameOf = (path: string): string => same(posix.basename(path));

/** What an include may mean: of the same folder first, then by file name. */
function finder(files: readonly FileAnalysis[]): (from: FileAnalysis, written: string) => FileAnalysis[] {
  const byPath = new Map(files.map((a) => [same(a.filePath), a]));
  const byName = new Map<string, FileAnalysis[]>();
  for (const a of files) {
    const same = byName.get(nameOf(a.filePath));
    if (same) same.push(a);
    else byName.set(nameOf(a.filePath), [a]);
  }
  /** The files of one folder mean the same by one path. */
  const known = new Map<string, FileAnalysis[]>();
  return (from, written) => {
    const folder = folderOf(from.filePath);
    const key = `${from.projectId}\0${folder}\0${written}`;
    let found = known.get(key);
    if (!found) known.set(key, (found = find(from, folder, written)));
    return found;
  };
  function find(from: FileAnalysis, folder: string, written: string): FileAnalysis[] {
    const exact = byPath.get(same(normalizeJoin(folder, written)));
    if (exact) return exact.projectId === from.projectId ? [exact] : [];
    const named = (byName.get(nameOf(written)) ?? []).filter((h) => h.projectId === from.projectId);
    const near = Math.max(...named.map((h) => nearness(folder, folderOf(h.filePath))));
    return named.filter((h) => nearness(folder, folderOf(h.filePath)) === near);
  }
}

/** `written` is what each script includes. */
export function readIncludes(cFiles: readonly FileAnalysis[], scripts: readonly FileAnalysis[], written: ReadonlyMap<FileAnalysis, readonly string[]>): Includes {
  const headersNamed = finder(cFiles.filter((a) => HEADER.test(a.filePath)));
  const scriptsNamed = finder(scripts);
  const direct = new Map<FileAnalysis, ReadonlySet<FileAnalysis>>();
  /** The headers a file names itself. */
  const directOf = (file: FileAnalysis): ReadonlySet<FileAnalysis> => {
    let known = direct.get(file);
    if (!known) direct.set(file, (known = new Set(file.imports.flatMap(({ source }) => headersNamed(file, source.replace(/\\+/g, "/"))))));
    return known;
  };
  const closed = new Map<FileAnalysis, ReadonlySet<FileAnalysis>>();
  const of = (file: FileAnalysis): ReadonlySet<FileAnalysis> => {
    const known = closed.get(file);
    if (known) return known;
    const reached = new Set([file]);
    for (const at of reached) for (const h of directOf(at)) reached.add(h);
    closed.set(file, reached);
    return reached;
  };
  let byScript: Map<FileAnalysis, Set<FileAnalysis>> | undefined;
  const readScripts = (): Map<FileAnalysis, Set<FileAnalysis>> => {
    const out = new Map(scripts.map((s) => [s, new Set<FileAnalysis>()]));
    for (const script of scripts) {
      const parts = new Set([script]);
      const headers = new Set<FileAnalysis>();
      for (const part of parts) {
        for (const path of written.get(part) ?? []) {
          for (const h of headersNamed(part, path)) for (const reached of of(h)) headers.add(reached);
          for (const s of scriptsNamed(part, path)) parts.add(s);
        }
      }
      for (const part of parts) for (const h of headers) out.get(part)!.add(h);
    }
    return out;
  };
  return { of, ofScript: (script) => (byScript ??= readScripts()).get(script) ?? new Set() };
}
