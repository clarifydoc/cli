import { lstat, stat } from "node:fs/promises";
import { join, posix } from "node:path";
import type { FileReference } from "../types/analysis.js";
import { fnmatch } from "./clarifydoc-ignore.js";
import { insideRoot } from "./inside-root.js";
import { globUnignored as glob } from "./clarifydoc-ignore.js";
import { byOrdinal } from "./ordinal.js";
import { DOT_SEARCH, findInfraFiles, parseInlineArray, parseSimpleYaml, type YamlMap, type YamlValue } from "./deployment.js";
import { diskFileExists } from "./config-files.js";
import { readTextFile, readTextFileSync } from "./read-text-file.js";
import { lineIndex } from "../extractors/plugins/shared/text-scan.js";
import { vendoredRoots } from "./dead-code.js";
import { makeNames } from "./make-references.js";
import { ansibleNames, folderOf, yamlScalar, isPlaybook, isRoleTaskFile, isYamlPath, roleRootOf } from "./ansible-references.js";
import { ShellCwd, commandRunPaths, shellSegments } from "./script-commands.js";
import { FLAG_RE, composeStartPaths, copyOperands, dockerInstructions, dockerfileReads, mappedPaths, stageCopies, stageIndex, type ComposeStart, type ContainerCopy, type DockerfileReads } from "./docker-references.js";
import { ownValue } from "../extractors/shared/own-value.js";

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
 *                A step's `run:` script (inline or a block) that starts a repository file — `./x.sh`, `bash x.sh`, `node x.mjs`, `source x.sh` —
 *                is construct `run`, read from the repository root or the step's (else the job's, else the workflow's) `working-directory`;
 *                only an existing file makes a row. See `workflowRuns`.
 *   Terraform:   `file()`, `filebase64()`, `filesha256()`, `filebase64sha256()`, `filemd5()`, `templatefile()` with a
 *                literal path or `"${path.module}/…"` (`terraform-file`, read from the `.tf` file's folder: Terraform
 *                resolves a bare literal against the working directory, which no file knows, so the folder is the guess and
 *                the file must exist), and a `module` block's local `source = "./…"` / `"../…"` (`module-source`, one edge
 *                to each `.tf` file of that folder). The `.tf` files are the analysis's own; comments (hash, double-slash and slash-star)
 *                and heredoc bodies are blanked first. Not an edge: `file(var.x)` or any other interpolation,
 *                `${path.root}` / `${path.cwd}` (the root module's folder is not a per-file fact), `fileset()`, a registry,
 *                git or http source. core reads `.tf` here the way `deployment-terraform.ts` already does.
 *
 *   kustomization: `resources` / `bases` / `components` (a file, or a folder: its `kustomization.yaml`, `.yml` or `Kustomization`), `crds`,
 *                `patchesStrategicMerge` items, the `path:` of `patches` / `patchesJson6902`, and the `files` (`key=path`) and `envs` / `env`
 *                of `configMapGenerator` / `secretGenerator`: constructs `resource`, `component`, `crd`, `patch`, `generator`, read from the
 *                kustomization's folder (`../base` is fine while it stays inside the root). Not an edge: a remote resource (a URL,
 *                `github.com/org/repo`, `?ref=`), `literals`, an inline `patch: |-` body, a path that does not exist (kept as written).
 *
 *   Ansible:     a playbook (a top-level list of plays holding `hosts:` / `import_playbook:`) or a role's `tasks/` / `handlers/` file, read by
 *                [ansible-references.ts](ansible-references.ts): `template` / `copy` / `unarchive` `src` and a `script:` file (`ansible-src`: a
 *                role's `templates/` or `files/`, the file's folder, the playbook's folder, each with its `templates/` / `files/`, the module's
 *                own first), `import_playbook` / `import_tasks` / `include_tasks` / `include_vars` / `vars_files` (`include`, from the including
 *                file's folder, else the playbook's) and `roles:` / `include_role` (`role`: the role's `tasks/main.yml` under the playbook's
 *                `roles/`). The task files a play includes are read in turn. Only an existing file makes a row; a path that leaves the root stays
 *                as written, unresolved. A role from Galaxy (no such folder) and a `{{ }}` path are no edge.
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

/** A path no filesystem lookup should follow from here: URL, variable, absolute, home-relative. */
function unreadable(p: string): boolean {
  return !p || /^[A-Za-z][\w+.-]*:\/\//.test(p) || /^[\w.-]+@[\w.-]+:/.test(p) || /[$`]/.test(p) || /^(?:[\\/]|~)/.test(p);
}

/** A path to skip: unreadable, or spelled with a backslash. */
const skipPath = (p: string): boolean => unreadable(p) || p.includes("\\");

/** The folder of a repo-relative file, `""` for the root. */

/** The folder holding the `.github` directory a file sits under (`""` for the root), undefined for a file outside any. */
function githubRootOf(file: string): string | undefined {
  const at = file.indexOf(".github/");
  return at === 0 || (at > 0 && file[at - 1] === "/") ? file.slice(0, at).replace(/\/$/, "") : undefined;
}

/** `COPY` / `ADD` sources of one Dockerfile (flags, stages, URLs, variables and heredocs left out), with their lines. */
export function dockerfileSources(text: string, instructions: readonly { line: number; text: string }[] = dockerInstructions(text)): RawReference[] {
  const out: RawReference[] = [];
  for (const { line: start, text: line } of instructions) {
    const m = /^\s*(COPY|ADD)\s+([\s\S]*)$/i.exec(line);
    if (!m) continue;
    const { operands, fromStage } = copyOperands(m[2]!);
    if (fromStage || operands.length < 2) continue;
    for (const src of operands.slice(0, -1)) out.push({ construct: "copy", path: src, line: start });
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
  /** What each service starts and what maps a container path to the repository. */
  services: ComposeServiceReads[];
}

/** One service's `command:` / `entrypoint:` and the mounts and build that tell where a script in it comes from. */
export interface ComposeServiceReads {
  /** Its build, as in {@link ComposeNames.builds}. */
  build?: { context: string; dockerfile: string; target?: string };
  /** `working_dir:` as written. */
  workingDir?: string;
  /** Bind mounts: the host path (from the compose file's folder) and the container path. */
  binds: Array<{ src: string; dest: string }>;
  /** What it starts: `entrypoint:`, else `command:` (with an entrypoint the command is only its arguments). */
  starts: ComposeStart[];
}

/** The references of one compose document (the YAML subset `parseSimpleYaml` reads). */
export function composeNames(doc: YamlMap): ComposeNames {
  const refs: RawReference[] = [];
  const builds: ComposeNames["builds"] = [];
  const serviceReads: ComposeServiceReads[] = [];
  const services = isMap(doc.services) ? doc.services : {};
  for (const body of Object.values(services)) {
    if (!isMap(body)) continue;
    for (const e of asList(body.env_file)) {
      const p = str(e) ?? (isMap(e) ? str(e.path) : undefined);
      if (p !== undefined) refs.push({ construct: "env_file", path: p });
    }
    const binds: ComposeServiceReads["binds"] = [];
    for (const v of asList(body.volumes)) {
      const p = typeof v === "string" ? bindSource(str(v)!) : isMap(v) && str(v.type) === "bind" ? str(v.source) : undefined;
      if (p !== undefined) refs.push({ construct: "volume", path: p });
      const dest = typeof v === "string" ? str(v)!.split(":")[1] : isMap(v) ? str(v.target) : undefined;
      if (p !== undefined && dest !== undefined && dest.startsWith("/")) binds.push({ src: p, dest });
    }
    const b = body.build;
    const context = typeof b === "string" ? str(b) : isMap(b) ? str(b.context) ?? "." : undefined;
    let build: ComposeServiceReads["build"];
    if (context !== undefined && !unreadable(context)) {
      build = { context, dockerfile: (isMap(b) ? str(b.dockerfile) : undefined) ?? "Dockerfile", ...(isMap(b) && str(b.target) !== undefined ? { target: str(b.target)! } : {}) };
      builds.push({ context: build.context, dockerfile: build.dockerfile });
    }
    const startOf = (v: YamlValue | undefined): ComposeStart[] =>
      Array.isArray(v) ? [{ words: v.map((x) => str(x) ?? "") }] : typeof v === "string" ? [{ text: str(v)! }] : [];
    serviceReads.push({ ...(build ? { build } : {}), ...(str(body.working_dir) !== undefined ? { workingDir: str(body.working_dir)! } : {}), binds, starts: body.entrypoint !== undefined ? startOf(body.entrypoint) : startOf(body.command) });
  }
  for (const section of [doc.configs, doc.secrets]) {
    if (!isMap(section)) continue;
    for (const def of Object.values(section)) {
      const p = isMap(def) ? str(def.file) : undefined;
      if (p !== undefined) refs.push({ construct: "config", path: p });
    }
  }
  return { refs, builds, services: serviceReads };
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
    const v = yamlScalar(m[2]!);
    // A local reference starts at `./` (or `../`, kept so insideRoot refuses it as written); a remote one never does.
    if (/^\.{1,2}(?:\/|$)/.test(v)) out.push({ construct: "uses", path: v, line: i + 1 });
  }
  return out;
}

/** A command of a workflow `run:` script that starts a repository file, before resolution. */
export interface RunReference extends RawReference {
  /** The step's, else its job's, else the workflow's `defaults.run.working-directory`, as written; undefined when none is set. */
  workingDirectory?: string;
}

/** The job a key stack sits in (the key below `jobs`), "" outside any. */
const jobOf = (stack: readonly { key: string }[]): string => {
  const at = stack.findIndex((e) => e.key === "jobs");
  return at >= 0 ? (stack[at + 1]?.key ?? "") : "";
};

/**
 * The repository files a workflow's (or composite action's) `run:` scripts start, with their 1-based lines: `./scripts/x.sh`,
 * `bash scripts/x.sh arg`, `node tools/x.mjs`, `source x.sh`. A `run: |` block reads each line; commands are split at `&&`, `||`, `;` and `|`.
 * Not read: a `-c`/`-e`/`-m` script (`python3 -m pkg`), a heredoc body, a continuation line, a comment,
 * and a path holding `$`, a backtick or a URL (the caller drops those). A `cd dir` / `pushd dir` moves the folder later commands of the script run from (`cd tools && ./x.sh` is `tools/x.sh`); a `cd` to a variable, `-` or an absolute folder ends the reading of that script. One pass over the lines; each word is scanned once.
 */
export function workflowRuns(text: string): RunReference[] {
  const lines = text.split(/\r?\n/);
  interface Step { job: string; wd?: string; runs: RunReference[] }
  const steps: Step[] = [];
  const stack: { col: number; key: string }[] = [];
  const defaults = new Map<string, string>();
  let step: Step | undefined;
  let blockIndent = -1;
  let blockStep: Step | undefined;
  let blockFolded = false;
  let blockScript: { line: number; text: string }[] | undefined;
  const flush = (): void => {
    if (!blockScript || !blockStep) return;
    // A folded scalar (`>`) joins its lines into one command.
    const body = blockFolded && blockScript.length > 0 ? [{ line: blockScript[0]!.line, text: blockScript.map((l) => l.text.trim()).join(" ") }] : blockScript;
    scanScript(body, blockStep);
    blockScript = undefined;
  };
  const scanScript = (script: readonly { line: number; text: string }[], into: Step): void => {
    let heredoc: string | undefined;
    let continued = false;
    const cwd = new ShellCwd();
    for (const { line, text: raw } of script) {
      const t = raw.trim();
      if (heredoc !== undefined) { if (t === heredoc) heredoc = undefined; continue; }
      const wasContinued = continued;
      continued = t.endsWith("\\");
      if (wasContinued || t === "" || t.charCodeAt(0) === 35) continue;
      // Only `<<` / `<<-` followed by a delimiter word opens one: not a `<<<` here-string, not `$(( 1 << n ))`.
      const hd = t.includes("((") ? null : /(?<!<)<<-?[ \t]*(["']?)([A-Za-z_]\w*)\1/.exec(t);
      if (hd) heredoc = hd[2];
      commandRunPaths(cwd, shellSegments(t).map((s) => ({ words: s.text.trim().split(/[ \t]+/), sep: s.sep })), (at) => { into.runs.push({ construct: "run", path: at, line }); });
    }
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const indent = line.length - line.trimStart().length;
    if (blockIndent >= 0) {
      if (line.trim() === "" || indent > blockIndent) { blockScript?.push({ line: i + 1, text: line }); continue; }
      flush();
      blockIndent = -1;
    }
    if (line.trim() === "" || line.charCodeAt(indent) === 35) continue;
    const dash = /^[ \t]*-[ \t]+/.exec(line);
    const keyCol = dash ? dash[0].length : indent;
    const m = /^([\w.-]+):(?:[ \t]+(\S.*))?$/.exec(line.slice(keyCol));
    if (!m) continue;
    const key = m[1]!;
    while (stack.length > 0 && stack[stack.length - 1]!.col >= keyCol) stack.pop();
    const parent = stack[stack.length - 1];
    if (dash && parent?.key === "steps") {
      step = { job: jobOf(stack), runs: [] };
      steps.push(step);
    }
    stack.push({ col: keyCol, key });
    let v = (m[2] ?? "").trim();
    if (key === "working-directory" && v !== "") {
      v = yamlScalar(v);
      if (parent?.key === "steps" && step) step.wd = v;
      else if (parent?.key === "run" && stack[stack.length - 3]?.key === "defaults") defaults.set(jobOf(stack), v);
      continue;
    }
    if (key !== "run" || parent?.key !== "steps" || !step || v === "") continue;
    // The body is every line deeper than the `run` key's own column (after a `- ` marker that is not the dash's), so a
    // sibling key at the key's column (`working-directory:`) ends it.
    if (/^[|>][+-]?\d*[ \t]*(?:#.*)?$/.test(v)) { blockIndent = keyCol; blockStep = step; blockScript = []; blockFolded = v[0] === ">"; continue; }
    scanScript([{ line: i + 1, text: yamlScalar(v) }], step);
  }
  flush();
  const out: RunReference[] = [];
  for (const s of steps) {
    const wd = s.wd ?? defaults.get(s.job) ?? defaults.get("");
    for (const r of s.runs) out.push(wd === undefined ? r : { ...r, workingDirectory: wd });
  }
  return out;
}

/** `text[from, to)` with every character but a newline a space, so lines and offsets stay. */
const blankedSlice = (text: string, from: number, to: number): string => text.slice(from, to).replace(/[^\n]/g, " ");

/** `text` of a `.tf` file with comments and heredoc bodies replaced by spaces (newlines kept, so lines stay), strings intact. */
export function blankTerraformNoise(text: string): string {
  // Unchanged runs are one slice each; only a blanked or kept-apart piece is pushed on its own.
  const out: string[] = [];
  const n = text.length;
  let i = 0;
  let run = 0;
  const cut = (to: number, piece: string): void => { if (to > run) out.push(text.slice(run, to)); out.push(piece); };
  while (i < n) {
    const c = text[i]!;
    if (c === '"') {
      i = skipString(text, i) + 1;
    } else if (c === "#" || (c === "/" && text[i + 1] === "/")) {
      let j = i;
      while (j < n && text[j] !== "\n") j++;
      cut(i, blankedSlice(text, i, j)); run = i = j;
    } else if (c === "/" && text[i + 1] === "*") {
      const e = text.indexOf("*/", i + 2);
      const j = e < 0 ? n : e + 2;
      cut(i, blankedSlice(text, i, j)); run = i = j;
    } else if (c === "<" && text[i + 1] === "<") {
      const m = /^<<-?([A-Za-z_][\w]*)[ \t]*\r?\n/.exec(text.slice(i, i + 80));
      if (!m) { i++; continue; }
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
      if (i > run) out.push(text.slice(run, i));
      let k = i;
      while (k < j) {
        if (text[k] === "$" && text[k + 1] === "{" && text[k - 1] !== "$") {
          let d = 0, e = k;
          for (; e < j; e++) { if (text[e] === "{") d++; else if (text[e] === "}" && --d === 0) { e++; break; } }
          out.push(text.slice(k, e)); k = e;
        } else {
          let e = k + 1;
          while (e < j && !(text[e] === "$" && text[e + 1] === "{" && text[e - 1] !== "$")) e++;
          out.push(blankedSlice(text, k, e)); k = e;
        }
      }
      run = i = j;
    } else i++;
  }
  if (run === 0) return text;
  if (n > run) out.push(text.slice(run));
  return out.join("");
}

/** The constructs `terraformNames` reads: a file with none of them is not scanned. */
const TF_GATE_RE = /(?:file|filebase64|filesha256|filebase64sha256|filemd5)\(|module[ \t]+"/;

const TF_FILE_FN_RE = /\b(?:file|filebase64|filesha256|filebase64sha256|filemd5|templatefile)\([ \t\r\n]*"((?:[^"\\]|\\.)*)"/g;

/** What one `.tf` file names: file-function paths and local module sources, as written, with 1-based lines. */
export function terraformNames(text: string): RawReference[] {
  if (!TF_GATE_RE.test(text)) return [];
  const clean = blankTerraformNoise(text);
  const out: RawReference[] = [];
  const lineAt = lineIndex(clean);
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

/** What a kustomization names, by the section that names it. */
const KUSTOMIZE_LISTS: Record<string, FileReference["construct"]> = {
  resources: "resource", bases: "resource", components: "component", crds: "crd", patchesStrategicMerge: "patch", transformers: "transformer", generators: "generator", configurations: "config",
};
const KUSTOMIZE_PATH_KEYS = new Set(["patches", "patchesJson6902", "replacements"]);
const KUSTOMIZE_GENERATORS = new Set(["configMapGenerator", "secretGenerator"]);
/** A generator's keys naming files as a block list; `env` (one file, `key=value` free) is also read written inline. */
const GENERATOR_FILE_KEYS = new Set(["files", "envs"]);
const KEY_RE = /^([A-Za-z_][\w.-]*):(?:[ \t]+(.*))?$/;
const BLOCK_MARK_RE = /^[|>][+-]?\d*$/;

/** A YAML null scalar: empty, `~`, `null` in any of its three spellings. */
const yamlNull = (v: string): boolean => v === "" || v === "~" || v === "null" || v === "Null" || v === "NULL";

/** A scalar without its leading tag (`!!str x`, `!tag x`), unquoted again when the tag held a quoted value. */
function untagged(v: string): string {
  if (v.charCodeAt(0) !== 33) return v;
  let k = 1;
  while (k < v.length && v[k] !== " " && v[k] !== "\t") k++;
  return yamlScalar(v.slice(k));
}

/** A scalar as written on its line: a trailing ` #` comment cut (quote-aware), quotes dropped. */

/** A generator `files` item: `key=path` names the path after the first `=`. */
const afterEquals = (item: string): string => { const at = item.indexOf("="); return at < 0 ? item : item.slice(at + 1); };

/** The items of a value after `key:` or `- `: a flow list `[a, b]` or one scalar; inline YAML (a map, a block, `k: v`) is no path. */
function yamlItems(raw: string): string[] {
  const v = untagged(yamlScalar(raw));
  const flow = parseInlineArray(v);
  if (flow) return flow.map((x) => untagged(String(x))).filter((x) => !yamlNull(x));
  if (yamlNull(v) || v.startsWith("{") || v.startsWith("[") || BLOCK_MARK_RE.test(v) || v.includes(": ") || v.endsWith(":")) return [];
  return [v];
}

/**
 * The files one kustomization names, as written, with 1-based lines: `resources` (and the old `bases`), `components`, `crds`,
 * `patchesStrategicMerge` items; the `path:` of a `patches` / `patchesJson6902` entry (an inline `patch: |-` body is not read);
 * `files` (`key=path` reads the path) and `envs` / `env` of a `configMapGenerator` / `secretGenerator` (`literals` are values,
 * not files). One forward pass over the lines; a block scalar's body is skipped by its indent.
 */
export function kustomizationNames(text: string): RawReference[] {
  const out: RawReference[] = [];
  const lines = text.split(/\r?\n/);
  let section: string | undefined;
  let sub: { key: string; col: number } | undefined;
  let block = -1;
  const pushGenerator = (items: string[], subKey: string, line: number): void => {
    for (const p of items) {
      const path = subKey === "files" ? afterEquals(p) : p;
      if (path) out.push({ construct: "generator", path, line });
    }
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const indent = line.length - line.trimStart().length;
    if (indent === line.length) continue;
    if (block >= 0) { if (indent > block) continue; block = -1; }
    if (line.charCodeAt(indent) === 35) continue;
    const dash = line.charCodeAt(indent) === 45 && (line.length === indent + 1 || line[indent + 1] === " " || line[indent + 1] === "\t");
    let keyCol = indent;
    if (dash) { keyCol = indent + 1; while (keyCol < line.length && (line[keyCol] === " " || line[keyCol] === "\t")) keyCol++; }
    const content = line.slice(keyCol).trimEnd();
    const key = KEY_RE.exec(content);
    if (key && BLOCK_MARK_RE.test(yamlScalar(key[2] ?? ""))) block = keyCol;
    if (indent === 0 && !dash) {
      section = key ? key[1] : undefined;
      sub = undefined;
      const list = key && ownValue(KUSTOMIZE_LISTS, key[1]!);
      if (list && key![2] !== undefined) for (const p of yamlItems(key![2])) out.push({ construct: list, path: p, line: i + 1 });
      continue;
    }
    if (section === undefined) continue;
    const list = ownValue(KUSTOMIZE_LISTS, section);
    if (list) {
      if (dash && !key) for (const p of yamlItems(content)) out.push({ construct: list, path: p, line: i + 1 });
    } else if (KUSTOMIZE_PATH_KEYS.has(section)) {
      if (key && key[1] === "path" && key[2] !== undefined) for (const p of yamlItems(key[2])) out.push({ construct: "patch", path: p, line: i + 1 });
    } else if (KUSTOMIZE_GENERATORS.has(section)) {
      if (key) {
        sub = { key: key[1]!, col: keyCol };
        if (key[2] !== undefined && (GENERATOR_FILE_KEYS.has(sub.key) || sub.key === "env")) pushGenerator(yamlItems(key[2]), sub.key, i + 1);
      } else if (dash && sub && indent >= sub.col && GENERATOR_FILE_KEYS.has(sub.key)) {
        pushGenerator(yamlItems(content), sub.key, i + 1);
      }
    }
  }
  return out;
}

/** A path that names a remote kustomization or resource (a URL, `github.com/org/repo`, `?ref=`), never a file here. */
const remoteResource = (p: string): boolean => /^(?:github\.com|gitlab\.com|bitbucket\.org)\//i.test(p) || p.includes("?") || /\.git(?:\/|$)/.test(p);

/** The file names kustomize reads in a folder, in its order. */
const KUSTOMIZATION_NAMES = ["kustomization.yaml", "kustomization.yml", "Kustomization"];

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
  /** Repo-relative paths of the kustomization files (`kustomization.yaml`, `.yml`, `Kustomization`). */
  kustomizationFiles?: readonly string[];
  /** Repo-relative paths of the Ansible playbooks and role task files (`findAnsibleFiles`). */
  ansibleFiles?: readonly string[];
  /** Repo-relative paths of the makefiles (`Makefile`, `GNUmakefile`, `makefile`, `*.mk`). */
  makeFiles?: readonly string[];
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
  const out: Record<string, FileReference[]> = Object.create(null);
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
    if (skipPath(raw.path)) return;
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
  const composeServices: { file: string; dir: string; services: ComposeServiceReads[] }[] = [];
  for (const file of input.composeFiles) {
    const text = input.read(file);
    if (text === undefined || text.length > 1_000_000) continue;
    const dir = folderOf(file);
    const { refs, builds, services } = composeNames(parseSimpleYaml(text));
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
    composeServices.push({ file, dir, services });
  }
  /** One parse of each Dockerfile per call: a Dockerfile several services build from, and the standalone pass, share its instructions and reads. */
  const parsed = new Map<string, { instructions: { line: number; text: string }[]; reads: DockerfileReads }>();
  const parseDockerfile = (path: string, text: string): { instructions: { line: number; text: string }[]; reads: DockerfileReads } => {
    let p = parsed.get(path);
    if (!p) {
      const instructions = dockerInstructions(text);
      parsed.set(path, p = { instructions, reads: dockerfileReads(text, instructions) });
    }
    return p;
  };
  /** A script a container starts, as a `run` row when a copy or mount maps its path to an existing repository file; later maps win. */
  const startRow = async (from: string, containerPath: string, line: number | undefined, maps: readonly { base: string; copy: ContainerCopy }[]): Promise<void> => {
    for (let k = maps.length - 1; k >= 0; k--) {
      const { base, copy } = maps[k]!;
      for (const cand of mappedPaths(containerPath, copy)) {
        if (skipPath(cand) || GLOB_CHARS.test(cand)) continue;
        const t = joined(base, cand);
        if (!t.inside || t.path === from || t.path === "." || t.path === "") continue;
        if (known.has(t.path) || (await input.exists(t.path))) {
          add(from, { to: t.path, construct: "run", resolved: true, ...(line !== undefined ? { line } : {}) });
          return;
        }
      }
    }
  };
  for (const { file, dir, services } of composeServices) {
    for (const svc of services) {
      if (svc.starts.length === 0) continue;
      const maps: { base: string; copy: ContainerCopy }[] = [];
      let workdir: string | undefined;
      if (svc.build) {
        const ctx = joined(dir, svc.build.context);
        const df = ctx.inside ? joined(ctx.path === "." ? "" : ctx.path, svc.build.dockerfile) : undefined;
        const dfText = df?.inside && dockerfileSet.has(df.path) ? input.read(df.path) : undefined;
        if (dfText !== undefined && dfText.length <= 1_000_000) {
          const { reads } = parseDockerfile(df!.path, dfText);
          const stage = stageIndex(reads, svc.build.target);
          if (stage !== undefined) {
            for (const copy of stageCopies(reads, stage)) maps.push({ base: ctx.path === "." ? "" : ctx.path, copy });
            workdir = reads.stages[stage]!.workdir;
          }
        }
      }
      if (svc.workingDir?.startsWith("/") && !/[$`]/.test(svc.workingDir)) workdir = posix.normalize(svc.workingDir);
      for (const b of svc.binds) {
        const src = posix.normalize(b.src).replace(/\/$/, "") || ".";
        maps.push({ base: dir, copy: { src, dest: posix.normalize(b.dest).replace(/(.)\/$/, "$1"), intoDir: false } });
      }
      if (maps.length === 0) continue;
      for (const start of svc.starts) for (const cpath of composeStartPaths(start, workdir)) await startRow(file, cpath, undefined, maps);
    }
  }
  for (const df of input.dockerfiles) {
    const text = input.read(df);
    if (text === undefined || text.length > 1_000_000) continue;
    const own = folderOf(df);
    const { instructions, reads } = parseDockerfile(df, text);
    const sources = dockerfileSources(text, instructions);
    for (const ctx of contexts.get(df) ?? [own]) for (const raw of sources) await resolve(df, ctx, raw, true);
    for (const ctx of contexts.get(df) ?? [own]) {
      for (const start of reads.starts) await startRow(df, start.path, start.line, stageCopies(reads, start.stage, start.to).map((copy) => ({ base: ctx, copy })));
    }
  }
  // Workflows and local actions: paths are read from the repository root (the folder holding `.github`).
  const wf = input.workflowFiles ?? [];
  const repoRoots = new Set<string>();
  for (const f of wf) { const r = githubRootOf(f); if (r !== undefined) repoRoots.add(r); }
  const rootAnswers = new Map<string, Promise<boolean>>();
  const isRepoRoot = (dir: string): Promise<boolean> => {
    let a = rootAnswers.get(dir);
    if (!a) rootAnswers.set(dir, a = input.isRepoRoot?.(dir) ?? Promise.resolve(false));
    return a;
  };
  for (const file of wf) {
    const text = input.read(file);
    if (text === undefined || text.length > 500_000) continue;
    let root = githubRootOf(file);
    if (root === undefined) {
      // An action outside `.github`: its repository root is the nearest folder above it that is one; none, no reading.
      for (let d = posix.dirname(file); ; d = posix.dirname(d)) {
        const dd = d === "." ? "" : d;
        if (repoRoots.has(dd) || (await isRepoRoot(dd))) { root = dd; break; }
        if (dd === "") break;
      }
      if (root === undefined) continue;
    }
    for (const raw of workflowRuns(text)) {
      // A `run:` command names a file only when it exists: no unresolved rows, a step's `npm test` is not a reference.
      if (skipPath(raw.path)) continue;
      const wd = raw.workingDirectory;
      if (wd !== undefined && (skipPath(wd) || wd === "")) continue;
      const base = joined(root, wd ?? "");
      if (!base.inside) continue;
      const target = joined(base.path === "." ? "" : base.path, raw.path);
      if (!target.inside || target.path === file || GLOB_CHARS.test(target.path)) continue;
      if (known.has(target.path) || (await input.exists(target.path))) add(file, { to: target.path, construct: "run", resolved: true, ...(raw.line !== undefined ? { line: raw.line } : {}) });
    }
    for (const raw of workflowUses(text)) {
      if (skipPath(raw.path)) continue;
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
  for (const f of [...known].filter((k) => /\.tf$/i.test(k)).sort(byOrdinal)) {
    const d = folderOf(f);
    (tfByDir.get(d) ?? tfByDir.set(d, []).get(d)!).push(f);
  }
  for (const [dir, tfs] of tfByDir) {
    for (const file of tfs) {
      const text = input.read(file);
      if (text === undefined || text.length > 1_000_000) continue;
      for (const raw of terraformNames(text)) {
        if (raw.construct === "terraform-file") { await resolve(file, dir, raw); continue; }
        if (skipPath(raw.path)) continue;
        const target = joined(dir, raw.path);
        const row = (to: string, resolved: boolean): void => add(file, { to, construct: "module-source", resolved, ...(raw.line !== undefined ? { line: raw.line } : {}) });
        const targetDir = target.path === "." ? "" : target.path;
        if (!target.inside || targetDir === "") { if (targetDir !== "") row(targetDir, false); continue; }
        // `source = "./"` names the module's own folder: no module, no edge.
        if (targetDir === dir) continue;
        const hits = (tfByDir.get(targetDir) ?? []).filter((f) => f !== file);
        if (hits.length === 0) row(target.path, false);
        for (const f of hits) row(f, true);
      }
    }
  }
  // Kustomizations: every path is read from the kustomization's own folder; a folder resource is its kustomization file.
  for (const file of input.kustomizationFiles ?? []) {
    const text = input.read(file);
    if (text === undefined || text.length > 1_000_000) continue;
    const dir = folderOf(file);
    for (const raw of kustomizationNames(text)) {
      if (skipPath(raw.path) || remoteResource(raw.path)) continue;
      const target = joined(dir, raw.path);
      if (target.inside && target.path !== "." && target.path !== "" && !GLOB_CHARS.test(target.path) && !(known.has(target.path) || (raw.construct !== "component" && await input.exists(target.path)))) {
        // A folder (a component is always one): the kustomization file kustomize reads there.
        let hit: string | undefined;
        for (const name of KUSTOMIZATION_NAMES) {
          const cand = posix.join(target.path, name);
          if (known.has(cand) || (await input.exists(cand))) { hit = cand; break; }
        }
        if (hit) { await resolve(file, "", { ...raw, path: hit }); continue; }
      }
      await resolve(file, dir, raw);
    }
  }
  await ansibleResolve(input.ansibleFiles ?? [], { input, known, joined, add });
  await makeResolve(input.makeFiles ?? [], { input, known, joined, add });
  return out;
}

const MAKEFILE_NAMES = ["Makefile", "GNUmakefile", "makefile"] as const;
const MAKE_FILE_BYTES = 1_000_000;

/**
 * The files each makefile names, from the makefile's own folder: a recipe script (`run`), an `include` and a prerequisite that is a file.
 * Only an existing file inside the root makes a row — a prerequisite is mostly a target (`garage.o`) or a phony name, so no unresolved rows;
 * the answer for a path is asked once per run.
 */
async function makeResolve(files: readonly string[], c: AnsibleCtx): Promise<void> {
  if (files.length === 0) return;
  const { input, known, joined, add } = c;
  const found = new Map<string, boolean>();
  const hasFile = async (p: string): Promise<boolean> => {
    if (known.has(p)) return true;
    let has = found.get(p);
    if (has === undefined) { has = await input.exists(p); found.set(p, has); }
    return has;
  };
  for (const file of files) {
    const text = input.read(file);
    if (text === undefined || text.length > MAKE_FILE_BYTES) continue;
    const dir = folderOf(file);
    for (const raw of makeNames(text)) {
      if (skipPath(raw.path)) continue;
      const target = joined(dir, raw.path);
      if (!target.inside || target.path === "." || target.path === "" || GLOB_CHARS.test(target.path)) continue;
      let to: string | undefined;
      if (raw.folder) {
        for (const name of MAKEFILE_NAMES) {
          const cand = posix.join(target.path, name);
          if (await hasFile(cand)) { to = cand; break; }
        }
      } else if (await hasFile(target.path)) to = target.path;
      if (to !== undefined && to !== file) add(file, { to, construct: raw.construct, resolved: true, line: raw.line });
    }
  }
}

/** The pieces of `infraReferences` the Ansible pass shares. */
interface AnsibleCtx {
  input: InfraReferenceInput;
  known: Set<string>;
  joined(base: string, rel: string): { path: string; inside: boolean };
  add(from: string, ref: FileReference): void;
}

const ANSIBLE_FILE_CAP = 2000;
const SRC_FOLDERS: Record<string, readonly string[]> = {
  template: ["templates", "files", ""], win_template: ["templates", "files", ""], copy: ["files", "templates", ""], win_copy: ["files", "templates", ""],
  script: ["files", ""], win_script: ["files", ""], unarchive: ["files", ""],
};

/** Resolve the references of every Ansible root and of the task files they include (each file read once, at most `ANSIBLE_FILE_CAP`). */
async function ansibleResolve(roots: readonly string[], c: AnsibleCtx): Promise<void> {
  if (roots.length === 0) return;
  const { input, known, joined, add } = c;
  // A candidate path is asked about once per run: every file and role naming it reaches the same answer.
  const found = new Map<string, boolean>();
  const hasFile = async (p: string): Promise<boolean> => {
    if (known.has(p)) return true;
    let has = found.get(p);
    if (has === undefined) { has = await input.exists(p); found.set(p, has); }
    return has;
  };
  const queue: { file: string; origin: string }[] = [];
  const seen = new Set<string>();
  const enqueue = (file: string, origin: string): void => { if (!seen.has(file) && seen.size < ANSIBLE_FILE_CAP) { seen.add(file); queue.push({ file, origin }); } };
  for (const f of [...roots].sort(byOrdinal)) {
    const rr = isRoleTaskFile(f) ? roleRootOf(f) : undefined;
    enqueue(f, rr !== undefined ? folderOf(rr) : folderOf(f));
  }
  for (let q = 0; q < queue.length; q++) {
    const { file, origin } = queue[q]!;
    const text = input.read(file);
    if (text === undefined || text.length > 1_000_000) continue;
    const here = folderOf(file);
    const roleRoot = roleRootOf(file);
    const row = (to: string, construct: FileReference["construct"], resolved: boolean, line: number): void => add(file, { to, construct, resolved, line });
    for (const ref of ansibleNames(text)) {
      if (skipPath(ref.path)) continue;
      if (ref.construct === "role") {
        if (ref.path.includes("/")) continue;
        // `roles/` beside the playbook, in every folder above it up to the repository root (where `ansible.cfg` usually sits), and beside the including role; a custom `roles_path` is not read.
        const bases = new Set<string>();
        for (let d = origin; ; d = folderOf(d)) { bases.add(d === "" ? "roles" : `${d}/roles`); if (d === "") break; }
        if (roleRoot !== undefined) bases.add(folderOf(roleRoot));
        for (const base of bases) {
          let hit: string | undefined;
          for (const name of ["tasks/main.yml", "tasks/main.yaml"]) {
            const cand = joined(base, `${ref.path}/${name}`);
            if (cand.inside && await hasFile(cand.path)) { hit = cand.path; break; }
          }
          if (hit) { row(hit, "role", true, ref.line); enqueue(hit, origin); break; }
        }
        continue;
      }
      const bases = ref.construct === "include" ? [here, origin] : [...(roleRoot !== undefined ? [roleRoot] : []), here, origin];
      const subs = ref.construct === "include" ? [""] : (ownValue(SRC_FOLDERS, ref.module ?? "") ?? ["files", ""]);
      let escaped: string | undefined;
      let hit: string | undefined;
      search: for (const base of new Set(bases)) {
        for (const sub of subs) {
          const cand = joined(sub === "" ? base : posix.join(base, sub), ref.path);
          if (!cand.inside) { escaped ??= ref.path; continue; }
          if (cand.path === file || cand.path === "." || cand.path === "") continue;
          if (await hasFile(cand.path)) { hit = cand.path; break search; }
        }
      }
      if (hit) {
        row(hit, ref.construct, true, ref.line);
        if (ref.construct === "include" && isYamlPath(hit)) enqueue(hit, origin);
      } else if (escaped !== undefined) row(escaped, ref.construct, false, ref.line);
    }
  }
}

/**
 * The resolved references as edges: source → targets in the order stated. A makefile's `prerequisite` is a fact in `fileReferences`
 * but no edge: a build rule's source list does not make every `.c` file a dependent of the makefile (a `run` or an `include` does).
 */
export function referenceEdges(refs: Record<string, readonly FileReference[]> | undefined): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [from, list] of Object.entries(refs ?? {})) {
    const targets = [...new Set(list.filter((r) => r.resolved && r.construct !== "prerequisite").map((r) => r.to))];
    if (targets.length) out[from] = targets;
  }
  return out;
}

/** A copy of the import graph with the references added as edges — for the readers that ask what a change reaches (blast radius, `impact`), never a cycle or topology one. */
export function withReferenceEdges(componentGraph: Record<string, string[]>, refs: Record<string, readonly FileReference[]> | undefined): Record<string, string[]> {
  const edges = referenceEdges(refs);
  if (Object.keys(edges).length === 0) return componentGraph;
  const out: Record<string, string[]> = { ...componentGraph };
  for (const [from, targets] of Object.entries(edges)) out[from] = [...new Set([...(ownValue(out, from) ?? []), ...targets])];
  return out;
}

/** The most infrastructure files of one kind read from a repository. */
const INFRA_FILE_CAP = 500;

/** A glob's hits as posix paths, each once, in ordinal order, at most `INFRA_FILE_CAP`. */
const capFound = (found: readonly string[]): string[] => [...new Set(found.map((f) => f.split("\\").join("/")))].sort(byOrdinal).slice(0, INFRA_FILE_CAP);

/** The GitHub workflows (`.github/workflows/*.yml|yaml`) and the composite actions (`action.yml|yaml`) under `absRoot`, repo-relative, capped. */
export async function findWorkflowFiles(absRoot: string): Promise<string[]> {
  const found = await glob(["**/.github/workflows/*.{yml,yaml}", "**/action.{yml,yaml}"], { cwd: absRoot, ...DOT_SEARCH, absolute: false, deep: 8 });
  return capFound(found);
}

/** The kustomization files (`kustomization.yaml`, `.yml`, `Kustomization`) under `absRoot`, repo-relative, capped. */
export async function findKustomizationFiles(absRoot: string): Promise<string[]> {
  const found = await glob(["**/kustomization.{yaml,yml}", "**/Kustomization"], { cwd: absRoot, ...DOT_SEARCH, absolute: false, deep: 12 });
  return capFound(found);
}

/**
 * The Ansible roots under `absRoot`: a YAML file that is a role's task file by its place or a playbook by its shape (`isPlaybook`), repo-relative,
 * capped. The files another finder already owns (`skip`: workflows, compose, kustomizations) and anything under `.github` are not read.
 */
export async function findAnsibleFiles(absRoot: string, skip: ReadonlySet<string>): Promise<string[]> {
  const found = await glob(["**/*.{yml,yaml}"], { cwd: absRoot, ...DOT_SEARCH, absolute: false, deep: 12 });
  const all = [...new Set(found.map((f) => f.split("\\").join("/")))].sort(byOrdinal).slice(0, 20000);
  const candidates = all.filter((rel) => !skip.has(rel) && !rel.startsWith(".github/") && !rel.includes("/.github/"));
  // `isPlaybook` decides only on the whole text (a `false` needs every line), so each candidate is read in full — a chunk at a time, concurrently, then taken in order.
  const qualifies = async (rel: string): Promise<boolean> => {
    if (isRoleTaskFile(rel)) return true;
    try {
      const abs = insideRoot(absRoot, rel);
      return !!abs && (await stat(abs)).size <= 500_000 && isPlaybook(await readTextFile(abs));
    } catch { return false; }
  };
  const out: string[] = [];
  for (let i = 0; i < candidates.length && out.length < INFRA_FILE_CAP; i += 32) {
    const chunk = candidates.slice(i, i + 32);
    const verdicts = await Promise.all(chunk.map(qualifies));
    for (let k = 0; k < chunk.length; k++) {
      if (verdicts[k]) out.push(chunk[k]!);
      if (out.length >= INFRA_FILE_CAP) break;
    }
  }
  return out;
}

/** The makefiles (`Makefile`, `GNUmakefile`, `makefile`, `*.mk`) under `absRoot`, repo-relative, capped. */
export async function findMakeFiles(absRoot: string): Promise<string[]> {
  const found = capFound(await glob(["**/{Makefile,GNUmakefile,makefile}", "**/*.mk"], { cwd: absRoot, ...DOT_SEARCH, absolute: false, deep: 12 }));
  // GNU make reads `GNUmakefile`, else `makefile`, else `Makefile` of a folder: only that one (a `*.mk` is read wherever an include may name it).
  const rank = (f: string): number => ["GNUmakefile", "makefile", "Makefile"].indexOf(posix.basename(f));
  const best = new Map<string, number>();
  for (const f of found) { const r = rank(f); if (r >= 0 && r < (best.get(posix.dirname(f)) ?? 9)) best.set(posix.dirname(f), r); }
  return found.filter((f) => { const r = rank(f); return r < 0 || r === best.get(posix.dirname(f)); });
}

/** `infraReferences` over the repository on disk: its compose files and Dockerfiles, against the files the analysis holds. */
export async function readInfraReferences(projectRoot: string, analyses: readonly { filePath: string }[], vendored?: ReadonlySet<string>): Promise<Record<string, FileReference[]>> {
  const refs = await readAllInfraReferences(projectRoot, analyses);
  if (!vendored) return refs;
  // Vendored code contributes no facts: an infra file a library ships (its Makefile, Dockerfile, workflow) states no reference.
  const isVendored = vendoredInfra(analyses, vendored);
  const out: Record<string, FileReference[]> = {};
  for (const [from, list] of Object.entries(refs)) if (!isVendored(from)) out[from] = list;
  return out;
}

/**
 * Whether an infra file belongs to vendored code: it is in the vendored set (`dropVendoredFacts`), or it sits under a vendored root
 * (`third_party/`, `node_modules/`, …). An infra file is no analyzed file, so the root is the one signal it can carry; a folder whose
 * few analyzed files are vendored (a lone `gradlew.bat` beside the project's own Makefile) says nothing about it.
 */
function vendoredInfra(analyses: readonly { filePath: string }[], vendored: ReadonlySet<string>): (file: string) => boolean {
  const roots = vendoredRoots(analyses.map((a) => a.filePath));
  return (file) => vendored.has(file) || roots.some((r) => file.startsWith(`${r}/`));
}

async function readAllInfraReferences(projectRoot: string, analyses: readonly { filePath: string }[]): Promise<Record<string, FileReference[]>> {
  const [{ composeFiles, dockerfiles }, workflowFiles, kustomizationFiles] = await Promise.all([findInfraFiles(projectRoot), findWorkflowFiles(projectRoot), findKustomizationFiles(projectRoot)]);
  const ansibleFiles = await findAnsibleFiles(projectRoot, new Set([...composeFiles, ...workflowFiles, ...kustomizationFiles]));
  const makeFiles = await findMakeFiles(projectRoot);
  if ([composeFiles, dockerfiles, workflowFiles, kustomizationFiles, ansibleFiles, makeFiles].every((l) => l.length === 0) && !analyses.some((a) => a.filePath.endsWith(".tf"))) return {};
  return infraReferences({
    composeFiles,
    dockerfiles,
    workflowFiles,
    kustomizationFiles,
    ansibleFiles,
    makeFiles,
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
