import { lstat } from "node:fs/promises";
import { join, posix } from "node:path";
import type { FileReference } from "../types/analysis.js";
import { fnmatch } from "./clarifydoc-ignore.js";
import { commandWords } from "./dockerfiles.js";
import { insideRoot } from "./inside-root.js";
import { globUnignored as glob } from "./clarifydoc-ignore.js";
import { byOrdinal } from "./ordinal.js";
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
 *   workflow:    `uses: ./path` of a step (the folder's `action.yml` / `action.yaml`) and a job-level
 *                `uses: ./.github/workflows/x.yml` (that workflow); the same in a local composite action's own
 *                `action.yml`. GitHub reads these paths from the repository root, not from the workflow's folder: the
 *                root is the folder holding the `.github` directory (the analysis root when the files sit in one repo).
 *   Terraform:   `file()`, `filebase64()`, `filesha256()`, `filebase64sha256()`, `filemd5()`, `templatefile()` with a
 *                literal path or `"${path.module}/…"` (`terraform-file`, read from the `.tf` file's folder: Terraform
 *                resolves a bare literal against the working directory, which no file knows, so the folder is the guess and
 *                the file must exist), and a `module` block's local `source = "./…"` / `"../…"` (`module-source`, one edge
 *                to each `.tf` file of that folder). The `.tf` files are the analysis's own; comments (hash, double-slash and slash-star)
 *                and heredoc bodies are blanked first. Not an edge: `file(var.x)` or any other interpolation,
 *                `${path.root}` / `${path.cwd}` (the root module's folder is not a per-file fact), `fileset()`, a registry,
 *                git or http source. core reads `.tf` here the way `deployment-terraform.ts` already does.
 *
 * Not an edge: `uses: owner/repo@ref`, `docker://image`, an expression (`${{ … }}`), a `..` path, `COPY --from=<stage>`, a URL, a heredoc, a path holding a `${variable}` or `$VAR`, an absolute or
 * home-relative path, a named volume (`data:/var/lib`), a directory (a folder reference would name every file in it).
 * Every path the corpus wrote becomes a filesystem lookup only through `insideRoot`; a path that leaves the root or is
 * not a file stays as written (`resolved: false`, no edge) and is never read. Pure functions here; `infraReferences`
 * reads the two file kinds it is given and asks `exists` for a plain path.
 */

/** One reference as an infra file states it, before resolution: the path from the context or the compose file's folder, as written. */
interface RawReference {
  construct: FileReference["construct"];
  /** Path as written, to be joined onto `base`. */
  path: string;
  line?: number;
}

const FLAG_RE = /^--[\w-]+(?:=\S*)?$/;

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
    const words = commandWords(m[2]!);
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
interface ComposeNames {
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

/** `uses:` values of one workflow or composite action, with their 1-based lines; a block scalar's body (`run: |`) is not read. */
export function workflowUses(text: string): RawReference[] {
  const out: RawReference[] = [];
  const lines = text.split(/\r?\n/);
  let blockIndent = -1;
  // Lines deeper than this are the value of the key above (a `with:` / `env:` map, a continued plain scalar), not step keys.
  let valueIndent = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const indent = line.length - line.trimStart().length;
    if (blockIndent >= 0) {
      if (line.trim() === "" || indent > blockIndent) continue;
      blockIndent = -1;
    }
    if (line.trim() === "" || line.charCodeAt(indent) === 35) continue;
    if (valueIndent >= 0) {
      if (indent > valueIndent) continue;
      valueIndent = -1;
    }
    if (/:[ \t]*[|>][+-]?\d*[ \t]*(?:#.*)?$/.test(line)) { blockIndent = indent; continue; }
    // The key's own column: after a `- ` list marker, else the line's indent.
    const dash = /^[ \t]*-[ \t]+/.exec(line);
    const keyCol = dash ? dash[0].length : indent;
    const m = /^([\w.-]+):(?:[ \t]+(\S.*))?$/.exec(line.slice(keyCol));
    if (!m) continue;
    if (m[2] === undefined) { if (/^(?:with|env|inputs|outputs|secrets|strategy|defaults|container|services|permissions)$/.test(m[1]!)) valueIndent = keyCol; continue; }
    valueIndent = keyCol;
    if (m[1] !== "uses") continue;
    let v = m[2]!.trim();
    const q = /^(["'])(.*?)\1/.exec(v);
    if (q) v = q[2]!;
    else {
      // A trailing comment starts at a `#` after whitespace: one scan, no backtracking.
      for (let k = 1; k < v.length; k++) if (v.charCodeAt(k) === 35 && (v[k - 1] === " " || v[k - 1] === "\t")) { v = v.slice(0, k).trimEnd(); break; }
    }
    // A local reference starts at `./` (or `../`, kept so insideRoot refuses it as written); a remote one never does.
    if (/^\.{1,2}(?:\/|$)/.test(v)) out.push({ construct: "uses", path: v, line: i + 1 });
  }
  return out;
}

/** `text` of a `.tf` file with comments and heredoc bodies replaced by spaces (newlines kept, so lines stay), strings intact. */
export function blankTerraformNoise(text: string): string {
  const out: string[] = [];
  const n = text.length;
  let i = 0;
  const blank = (from: number, to: number): void => { for (let k = from; k < to; k++) out.push(text[k] === "\n" ? "\n" : " "); };
  while (i < n) {
    const c = text[i]!;
    if (c === '"') {
      let j = i + 1, depth = 0;
      for (; j < n; j++) {
        const d = text[j]!;
        if (d === "\\") { j++; continue; }
        if (depth === 0 && d === '"') break;
        if (d === "$" && text[j + 1] === "{") { depth++; j++; } else if (d === "}" && depth > 0) depth--;
      }
      out.push(text.slice(i, Math.min(j + 1, n)));
      i = j + 1;
    } else if (c === "#" || (c === "/" && text[i + 1] === "/")) {
      let j = i;
      while (j < n && text[j] !== "\n") j++;
      blank(i, j); i = j;
    } else if (c === "/" && text[i + 1] === "*") {
      const e = text.indexOf("*/", i + 2);
      const j = e < 0 ? n : e + 2;
      blank(i, j); i = j;
    } else if (c === "<" && text[i + 1] === "<") {
      const m = /^<<-?([A-Za-z_][\w]*)[ \t]*\r?\n/.exec(text.slice(i, i + 80));
      if (!m) { out.push(c); i++; continue; }
      // The body runs to a line holding only the delimiter.
      let j = i + m[0].length;
      for (;;) {
        let e = text.indexOf("\n", j);
        if (e < 0) e = n;
        if (text.slice(j, e).trim() === m[1]) { j = e; break; }
        if (e >= n) { j = n; break; }
        j = e + 1;
      }
      // Only the `${…}` interpolations of the body stay (a `file()` inside one is a real call).
      let k = i;
      while (k < j) {
        if (text[k] === "$" && text[k + 1] === "{" && text[k - 1] !== "$") {
          let d = 0, e = k;
          for (; e < j; e++) { if (text[e] === "{") d++; else if (text[e] === "}" && --d === 0) { e++; break; } }
          out.push(text.slice(k, e)); k = e;
        } else { out.push(text[k] === "\n" ? "\n" : " "); k++; }
      }
      i = j;
    } else { out.push(c); i++; }
  }
  return out.join("");
}

const TF_FILE_FN_RE = /\b(?:file|filebase64|filesha256|filebase64sha256|filemd5|templatefile)\([ \t\r\n]*"((?:[^"\\]|\\.)*)"/g;

/** What one `.tf` file names: file-function paths and local module sources, as written, with 1-based lines. */
export function terraformNames(text: string): RawReference[] {
  const clean = blankTerraformNoise(text);
  const out: RawReference[] = [];
  let starts: number[] | undefined;
  const lineAt = (at: number): number => {
    if (!starts) { starts = [0]; for (let k = clean.indexOf("\n"); k >= 0; k = clean.indexOf("\n", k + 1)) starts.push(k + 1); }
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid]! <= at) lo = mid; else hi = mid - 1; }
    return lo + 1;
  };
  for (const m of clean.matchAll(TF_FILE_FN_RE)) {
    let p = m[1]!;
    if (p.startsWith("${path.module}/")) p = p.slice("${path.module}/".length);
    if (p.includes("${") || p.includes("%{")) continue;
    out.push({ construct: "terraform-file", path: p, line: lineAt(m.index!) });
  }
  const moduleRe = /\bmodule[ \t]+"[^"\n]*"[ \t]*\{/g;
  for (let m = moduleRe.exec(clean); m; m = moduleRe.exec(clean)) {
    let depth = 1;
    let j = m.index! + m[0].length;
    const start = j;
    for (; j < clean.length && depth > 0; j++) {
      const d = clean[j]!;
      if (d === '"') { j = skipString(clean, j); continue; }
      if (d === "{") depth++; else if (d === "}") depth--;
    }
    // Only a `source` at the block's own level counts, not one inside a nested map.
    let level = 0;
    const body = clean.slice(start, j);
    for (const sm of body.matchAll(/\bsource[ \t]*=[ \t]*"([^"\n]*)"|"(?:[^"\\\n]|\\.)*"|[{}]/g)) {
      if (sm[0] === "{") level++; else if (sm[0] === "}") level--;
      else if (sm[1] !== undefined && level === 0 && /^\.{1,2}\//.test(sm[1]) && !sm[1].includes("${")) {
        out.push({ construct: "module-source", path: sm[1], line: lineAt(start + sm.index!) });
      }
    }
    // The next header is looked for after this block, so a run of unclosed blocks is read once.
    moduleRe.lastIndex = j;
  }
  return out;
}

/** The index of the quote closing the string that opens at `at`. */
function skipString(t: string, at: number): number {
  let depth = 0;
  for (let j = at + 1; j < t.length; j++) {
    const d = t[j]!;
    if (d === "\\") { j++; continue; }
    if (depth === 0 && d === '"') return j;
    if (d === "$" && t[j + 1] === "{") { depth++; j++; } else if (d === "}" && depth > 0) depth--;
  }
  return t.length;
}

/** What `infraReferences` needs: the two kinds of files, and the files the analysis holds. */
export interface InfraReferenceInput {
  /** Repo-relative paths of the compose files and the Dockerfiles. */
  composeFiles: readonly string[];
  dockerfiles: readonly string[];
  /** Repo-relative paths of the GitHub workflows and the local composite actions (`action.yml`). */
  workflowFiles?: readonly string[];
  /** Every file the analysis holds (a glob expands against these only). */
  files: Iterable<string>;
  /** The file's text, undefined when it cannot be read. */
  read(rel: string): string | undefined;
  /** Whether a repo-relative folder is a repository root (holds `.git` or `.github`); unset, only folders holding a workflow are. */
  isRepoRoot?(dir: string): Promise<boolean>;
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
    const row = (to: string, resolved: boolean, extra: Partial<FileReference> = {}): void =>
      add(from, { to, construct: raw.construct, resolved, ...extra, ...(raw.line !== undefined ? { line: raw.line } : {}) });
    const isRoot = path === "." || path === "";
    // A `COPY` source reads from the build context: one that climbs out of it names nothing the build can see.
    const climbs = inContext && /^\.\.(?:\/|$)/.test(posix.normalize(raw.path));
    if (climbs || !inside || isRoot) {
      if (!isRoot) row(path, false);
      return;
    }
    if (GLOB_CHARS.test(path)) {
      let any = false;
      for (const f of known) if (f !== from && fnmatch(f, path)) { any = true; row(f, true); }
      if (!any) row(path, false);
      return;
    }
    if (path === from) return;
    if (known.has(path) || (await input.exists(path))) row(path, true);
    else row(path, false, directories().has(path) ? { kind: "directory" as const } : {});
  };
  /** Every folder prefix of the known files, built on the first unresolved reference that needs it. */
  let dirs: Set<string> | undefined;
  const directories = (): Set<string> => {
    if (!dirs) {
      dirs = new Set();
      for (const f of known) for (let i = f.indexOf("/"); i >= 0; i = f.indexOf("/", i + 1)) dirs.add(f.slice(0, i));
    }
    return dirs;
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
      if (df.inside && dockerfileSet.has(df.path)) (contexts.get(df.path) ?? contexts.set(df.path, new Set()).get(df.path)!).add(ctxPath);
    }
  }
  for (const df of input.dockerfiles) {
    const text = input.read(df);
    if (text === undefined || text.length > 1_000_000) continue;
    const own = posix.dirname(df) === "." ? "" : posix.dirname(df);
    const sources = dockerfileSources(text);
    for (const ctx of contexts.get(df) ?? [own]) for (const raw of sources) await resolve(df, ctx, raw, true);
  }
  // Workflows and local actions: paths are read from the repository root (the folder holding `.github`).
  const wf = input.workflowFiles ?? [];
  const repoRoots = new Set<string>();
  for (const f of wf) {
    const at = f.indexOf(".github/");
    if (at === 0 || (at > 0 && f[at - 1] === "/")) repoRoots.add(f.slice(0, at).replace(/\/$/, ""));
  }
  for (const file of wf) {
    const text = input.read(file);
    if (text === undefined || text.length > 500_000) continue;
    const at = file.indexOf(".github/");
    let root = at === 0 || (at > 0 && file[at - 1] === "/") ? file.slice(0, at).replace(/\/$/, "") : undefined;
    if (root === undefined) {
      // An action outside `.github`: its repository root is the nearest folder above it that is one; none, no reading.
      for (let d = posix.dirname(file); ; d = posix.dirname(d)) {
        const dd = d === "." ? "" : d;
        if (repoRoots.has(dd) || (await input.isRepoRoot?.(dd))) { root = dd; break; }
        if (dd === "") break;
      }
      if (root === undefined) continue;
    }
    for (const raw of workflowUses(text)) {
      if (unreadable(raw.path) || raw.path.includes("\\")) continue;
      const base = raw.path.replace(/\/$/, "");
      if (/\.ya?ml$/i.test(base) || /^\.\.(?:\/|$)/.test(posix.normalize(base))) { await resolve(file, root, { ...raw, path: base }, true); continue; }
      // A folder: its `action.yml`, else `action.yaml`; neither stays written as the `action.yml` it should have.
      const dir = joined(root, base);
      let hit: string | undefined;
      if (dir.inside) {
        for (const name of ["action.yml", "action.yaml"]) {
          const cand = posix.join(dir.path, name);
          if (known.has(cand) || (await input.exists(cand))) { hit = cand; break; }
        }
      }
      await resolve(file, root, { ...raw, path: hit ? (root ? posix.relative(root, hit) : hit) : `${base}/action.yml` }, true);
    }
  }
  // Terraform: the `.tf` files the analysis holds, each read from its own folder.
  const tfByDir = new Map<string, string[]>();
  const tfList: string[] = [];
  for (const f of known) if (/\.tf$/i.test(f)) tfList.push(f);
  for (const f of tfList.sort(byOrdinal)) {
    const d = posix.dirname(f) === "." ? "" : posix.dirname(f);
    (tfByDir.get(d) ?? tfByDir.set(d, []).get(d)!).push(f);
  }
  for (const [dir, tfs] of tfByDir) {
    for (const file of tfs) {
      const text = input.read(file);
      if (text === undefined || text.length > 1_000_000) continue;
      for (const raw of terraformNames(text)) {
        if (raw.construct === "terraform-file") { await resolve(file, dir, raw); continue; }
        if (unreadable(raw.path) || raw.path.includes("\\")) continue;
        const target = joined(dir, raw.path);
        const row = (to: string, resolved: boolean): void => add(file, { to, construct: "module-source", resolved, ...(raw.line !== undefined ? { line: raw.line } : {}) });
        if (!target.inside || target.path === "." || target.path === "") { if (target.path !== "." && target.path !== "") row(target.path, false); continue; }
        // `source = "./"` names the module's own folder: no module, no edge.
        if (target.path === dir) continue;
        const own = tfByDir.get(target.path === "." ? "" : target.path) ?? [];
        const hits = own.filter((f) => f !== file);
        if (hits.length === 0) row(target.path, false);
        for (const f of hits) row(f, true);
      }
    }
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

/** The GitHub workflows (`.github/workflows/*.yml|yaml`) and the composite actions (`action.yml|yaml`) under `absRoot`, repo-relative, capped. */
export async function findWorkflowFiles(absRoot: string): Promise<string[]> {
  const opts = { cwd: absRoot, absolute: false, dot: true, deep: 8, ignore: ["**/node_modules/**", "**/vendor/**"] };
  const clean = (l: string[]): string[] => l.map((f) => f.split("\\").join("/"));
  const wfs = clean(await glob([".github/workflows/*.{yml,yaml}", "**/.github/workflows/*.{yml,yaml}"], opts));
  const actions = clean(await glob(["**/action.{yml,yaml}"], opts));
  return [...new Set([...wfs, ...actions])].sort(byOrdinal).slice(0, 500);
}

/** `infraReferences` over the repository on disk: its compose files and Dockerfiles, against the files the analysis holds. */
export async function readInfraReferences(projectRoot: string, analyses: readonly { filePath: string }[]): Promise<Record<string, FileReference[]>> {
  const { composeFiles, dockerfiles } = await findInfraFiles(projectRoot);
  const workflowFiles = await findWorkflowFiles(projectRoot);
  if (composeFiles.length === 0 && dockerfiles.length === 0 && workflowFiles.length === 0 && !analyses.some((a) => a.filePath.endsWith(".tf"))) return {};
  return infraReferences({
    composeFiles,
    dockerfiles,
    workflowFiles,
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
    isRepoRoot: async (dir) => (await Promise.all([".git", ".github"].map((n) => lstat(join(projectRoot, dir, n)).then(() => true, () => false)))).some(Boolean),
  });
}
