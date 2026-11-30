import { join, posix } from "node:path";
import type { FileReference } from "../types/analysis.js";
import { escapeRegex } from "../extractors/plugins/shared/path-utils.js";
import { insideRoot } from "./inside-root.js";
import { findInfraFiles, parseSimpleYaml, type YamlMap, type YamlValue } from "./deployment.js";
import { diskFileExists } from "./config-files.js";
import { readTextFileSync } from "./read-text-file.js";

/**
 * The files a Dockerfile and a compose file name, as file → file edges of one kind (`FileReference`).
 *
 *   Dockerfile:  COPY / ADD sources, read against the build context (the compose `build.context` of a service
 *                that builds it, else the Dockerfile's folder): a file, or a glob (`*`, `?`, `[…]`, never `/`)
 *                expanded against the analysis's own files.
 *   compose:     `env_file`, bind-mount `volumes` (`./x:/y`, or the long form `type: bind`), top-level
 *                `configs` / `secrets` with `file:`, and `build.dockerfile` (the Dockerfile the service builds).
 *
 * Not an edge: `COPY --from=<stage>`, a URL, a heredoc, a path holding a `${variable}` or `$VAR`, an absolute or
 * home-relative path, a named volume (`data:/var/lib`), a directory (a folder reference would name every file in it).
 * Every path the corpus wrote becomes a filesystem lookup only through `insideRoot`; a path that leaves the root or is
 * not a file stays as written (`resolved: false`, no edge) and is never read. Pure functions here; `infraReferences`
 * reads the two file kinds it is given and asks `exists` for a plain path.
 */

/** One reference as an infra file states it, before resolution: the path from the context or the compose file's folder, as written. */
export interface RawReference {
  construct: FileReference["construct"];
  /** Path as written, to be joined onto `base`. */
  path: string;
  line?: number;
}

const FLAG_RE = /^--[\w-]+(?:=\S*)?$/;

/** The words of a `COPY` / `ADD` argument: exec form `["a", "b"]`, or whitespace separated with quotes dropped. */
function copyWords(arg: string): string[] {
  const t = arg.trim();
  if (t.startsWith("[")) {
    try {
      const v = JSON.parse(t) as unknown;
      if (Array.isArray(v)) return v.map(String);
    } catch {
      /* the shell form below */
    }
  }
  return (t.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((w) => w.replace(/^["']|["']$/g, ""));
}

/** A path no filesystem lookup should follow from here: URL, variable, absolute, home-relative. */
function unreadable(p: string): boolean {
  return !p || /^[A-Za-z][\w+.-]*:\/\//.test(p) || /^[\w.-]+@[\w.-]+:/.test(p) || /[$`]/.test(p) || /^(?:[\\/]|~)/.test(p);
}

/** `COPY` / `ADD` sources of one Dockerfile (flags, stages, URLs, variables and heredocs left out), with their lines. */
export function dockerfileSources(text: string): RawReference[] {
  const out: RawReference[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const start = i;
    // A continuation joins the next lines (comment lines inside it are skipped, as Docker does): parts joined once.
    const parts: string[] = [];
    let cur = lines[i]!;
    for (;;) {
      const t = cur.trimEnd();
      if (!t.endsWith("\\") || i + 1 >= lines.length) { parts.push(cur); break; }
      parts.push(t.slice(0, -1) + " ");
      i++;
      cur = lines[i]!;
      while (/^\s*#/.test(cur) && i + 1 < lines.length) cur = lines[++i]!;
    }
    const line = parts.join("");
    // A heredoc (`RUN <<EOT`, `COPY <<-'EOT'`): its body is not instructions, up to the delimiter line.
    const h = /<<-?\s*(["']?)([A-Za-z_][\w.-]*)\1/.exec(line);
    if (h) {
      const end = h[2]!;
      while (i + 1 < lines.length && lines[i + 1]!.trim() !== end) i++;
      i++;
      continue;
    }
    const m = /^\s*(COPY|ADD)\s+([\s\S]*)$/i.exec(line);
    if (!m) continue;
    const words = copyWords(m[2]!);
    let fromStage = false;
    const operands: string[] = [];
    for (const w of words) {
      if (operands.length === 0 && FLAG_RE.test(w)) {
        if (/^--from=/i.test(w)) fromStage = true;
        continue;
      }
      operands.push(w);
    }
    if (fromStage || operands.length < 2) continue;
    for (const src of operands.slice(0, -1)) out.push({ construct: "copy", path: src, line: start + 1 });
  }
  return out;
}

/** A glob (`*`, `?`, `[…]`; `*` and `?` stop at `/`) as a regular expression over the whole path. */
export function globRegex(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else if (c === "[") {
      const close = glob.indexOf("]", i + 2);
      if (close > 0) {
        re += "[" + glob.slice(i + 1, close).replace(/^!/, "^").replace(/\\/g, "\\\\") + "]";
        i = close;
      } else re += "\\[";
    } else re += escapeRegex(c);
  }
  return new RegExp("^" + re + "$");
}

const asList = (v: YamlValue | undefined): YamlValue[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const str = (v: YamlValue | undefined): string | undefined => (typeof v === "string" ? v.replace(/^(["'])([\s\S]*)\1$/, "$2") : undefined);
const isMap = (v: YamlValue | undefined): v is YamlMap => !!v && typeof v === "object" && !Array.isArray(v);

/** A bind mount's host path of a short-form `volumes` item (`./x:/y:ro`): only a `.`-relative source is a path, a bare name is a named volume. */
function bindSource(item: string): string | undefined {
  const parts = item.split(":");
  const src = parts[0]!;
  if (parts.length < 2) return undefined;
  return src === "." || src.startsWith("./") || src.startsWith("../") ? src : undefined;
}

/** What one compose service names, relative to the compose file's folder (the `build.dockerfile` one relative to its context). */
export interface ComposeNames {
  /** Paths relative to the compose file's folder. */
  refs: RawReference[];
  /** Each built service's context and Dockerfile, both relative to the compose file's folder. */
  builds: Array<{ context: string; dockerfile: string }>;
}

/** The references of one compose document (the YAML subset `parseSimpleYaml` reads). */
export function composeNames(doc: YamlMap): ComposeNames {
  const refs: RawReference[] = [];
  const builds: ComposeNames["builds"] = [];
  const services = isMap(doc.services) ? doc.services : {};
  for (const body of Object.values(services)) {
    if (!isMap(body)) continue;
    for (const e of asList(body.env_file)) {
      const p = str(e) ?? (isMap(e) ? str(e.path) : undefined);
      if (p !== undefined) refs.push({ construct: "env_file", path: p });
    }
    for (const v of asList(body.volumes)) {
      const p = typeof v === "string" ? bindSource(str(v)!) : isMap(v) && str(v.type) === "bind" ? str(v.source) : undefined;
      if (p !== undefined) refs.push({ construct: "volume", path: p });
    }
    const b = body.build;
    const context = typeof b === "string" ? str(b) : isMap(b) ? str(b.context) ?? "." : undefined;
    if (context !== undefined && !unreadable(context)) {
      builds.push({ context, dockerfile: (isMap(b) ? str(b.dockerfile) : undefined) ?? "Dockerfile" });
    }
  }
  for (const section of [doc.configs, doc.secrets]) {
    if (!isMap(section)) continue;
    for (const def of Object.values(section)) {
      const p = isMap(def) ? str(def.file) : undefined;
      if (p !== undefined) refs.push({ construct: "config", path: p });
    }
  }
  return { refs, builds };
}

/** What `infraReferences` needs: the two kinds of files, and the files the analysis holds. */
export interface InfraReferenceInput {
  /** Repo-relative paths of the compose files and the Dockerfiles. */
  composeFiles: readonly string[];
  dockerfiles: readonly string[];
  /** Every file the analysis holds (a glob expands against these only). */
  files: Iterable<string>;
  /** The file's text, undefined when it cannot be read. */
  read(rel: string): string | undefined;
  /** Whether a repo-relative path is a readable file (the caller's `insideRoot` + ignore rules apply). */
  exists(rel: string): Promise<boolean>;
}

const PER_FILE_UNRESOLVED_CAP = 50;
const GLOB_CHARS = /[*?[]/;

/**
 * Resolve every reference of the given compose files and Dockerfiles, in file order: the resolved ones first as edges,
 * the unresolved ones (refused by `insideRoot`, or not a file) as written, capped.
 */
export async function infraReferences(input: InfraReferenceInput): Promise<Record<string, FileReference[]>> {
  const known = new Set(input.files);
  const out: Record<string, FileReference[]> = {};
  const seen = new Map<string, Set<string>>();
  const unresolvedCount = new Map<string, number>();
  const add = (from: string, ref: FileReference): void => {
    const key = `${ref.construct}\0${ref.to}\0${ref.resolved ? 1 : 0}`;
    const s = seen.get(from) ?? seen.set(from, new Set()).get(from)!;
    if (s.has(key)) return;
    if (!ref.resolved) {
      const n = (unresolvedCount.get(from) ?? 0) + 1;
      unresolvedCount.set(from, n);
      if (n > PER_FILE_UNRESOLVED_CAP) return;
    }
    s.add(key);
    (out[from] ??= []).push(ref);
  };
  /** `rel` under `base`: the normalized repo-relative path, or the spelling as written when `insideRoot` refuses it. */
  const joined = (base: string, rel: string): { path: string; inside: boolean } => {
    const path = posix.normalize(base === "" ? rel : posix.join(base, rel)).replace(/\/$/, "");
    return { path, inside: insideRoot("/root", path) !== null };
  };
  const resolve = async (from: string, base: string, raw: RawReference, inContext = false): Promise<void> => {
    if (unreadable(raw.path) || raw.path.includes("\\")) return;
    const { path, inside } = joined(base, raw.path);
    const line = raw.line !== undefined ? { line: raw.line } : {};
    // A `COPY` source reads from the build context: one that climbs out of it names nothing the build can see.
    const climbs = inContext && /^\.\.(?:\/|$)/.test(posix.normalize(raw.path));
    if (climbs || !inside || path === "." || path === "") {
      if (path !== "." && path !== "") add(from, { to: path, construct: raw.construct, resolved: false, ...line });
      return;
    }
    if (GLOB_CHARS.test(path)) {
      const re = globRegex(path);
      let any = false;
      for (const f of known) if (re.test(f) && f !== from) { any = true; add(from, { to: f, construct: raw.construct, resolved: true, ...line }); }
      if (!any) add(from, { to: path, construct: raw.construct, resolved: false, ...line });
      return;
    }
    if (path === from) return;
    if (known.has(path) || (await input.exists(path))) add(from, { to: path, construct: raw.construct, resolved: true, ...line });
    else {
      const dir = [...known].some((f) => f.startsWith(path + "/"));
      add(from, { to: path, construct: raw.construct, resolved: false, ...(dir ? { kind: "directory" as const } : {}), ...line });
    }
  };

  // Which contexts build each Dockerfile: the compose services that name it, else its own folder.
  const contexts = new Map<string, Set<string>>();
  const dockerfileSet = new Set(input.dockerfiles);
  for (const file of input.composeFiles) {
    const text = input.read(file);
    if (text === undefined || text.length > 1_000_000) continue;
    const dir = posix.dirname(file) === "." ? "" : posix.dirname(file);
    const { refs, builds } = composeNames(parseSimpleYaml(text));
    for (const raw of refs) await resolve(file, dir, raw);
    for (const b of builds) {
      const ctx = joined(dir, b.context);
      if (!ctx.inside) continue;
      const ctxPath = ctx.path === "." ? "" : ctx.path;
      // `build.dockerfile` is read from the context.
      const df = joined(ctxPath, b.dockerfile);
      await resolve(file, "", { construct: "build.dockerfile", path: df.path });
      if (df.inside && (dockerfileSet.has(df.path) || known.has(df.path))) (contexts.get(df.path) ?? contexts.set(df.path, new Set()).get(df.path)!).add(ctxPath);
    }
  }
  for (const df of input.dockerfiles) {
    const text = input.read(df);
    if (text === undefined || text.length > 1_000_000) continue;
    const own = posix.dirname(df) === "." ? "" : posix.dirname(df);
    for (const ctx of contexts.get(df) ?? [own]) for (const raw of dockerfileSources(text)) await resolve(df, ctx, raw, true);
  }
  return out;
}

/** The resolved references as edges: source → targets in the order stated. */
export function referenceEdges(refs: Record<string, readonly FileReference[]> | undefined): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [from, list] of Object.entries(refs ?? {})) {
    const targets = [...new Set(list.filter((r) => r.resolved).map((r) => r.to))];
    if (targets.length) out[from] = targets;
  }
  return out;
}

/** A copy of the import graph with the references added as edges — for the readers that ask what a change reaches (blast radius, `impact`), never a cycle or topology one. */
export function withReferenceEdges(componentGraph: Record<string, string[]>, refs: Record<string, readonly FileReference[]> | undefined): Record<string, string[]> {
  const edges = referenceEdges(refs);
  if (Object.keys(edges).length === 0) return componentGraph;
  const out: Record<string, string[]> = { ...componentGraph };
  for (const [from, targets] of Object.entries(edges)) out[from] = [...new Set([...(out[from] ?? []), ...targets])];
  return out;
}

/** `infraReferences` over the repository on disk: its compose files and Dockerfiles, against the files the analysis holds. */
export async function readInfraReferences(projectRoot: string, analyses: readonly { filePath: string }[]): Promise<Record<string, FileReference[]>> {
  const { composeFiles, dockerfiles } = await findInfraFiles(projectRoot);
  if (composeFiles.length === 0 && dockerfiles.length === 0) return {};
  return infraReferences({
    composeFiles,
    dockerfiles,
    files: analyses.map((a) => a.filePath),
    read: (rel) => {
      try {
        const abs = insideRoot(projectRoot, rel);
        return abs ? readTextFileSync(abs) : undefined;
      } catch {
        return undefined;
      }
    },
    exists: diskFileExists(projectRoot),
  });
}
