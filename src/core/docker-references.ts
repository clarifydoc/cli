import { posix } from "node:path";
import { commandWords } from "./dockerfiles.js";
import { ShellCwd, commandRunPaths, shellSegments } from "./script-commands.js";

/**
 * The repository scripts a container starts, found from where they sit inside the container: a Dockerfile's `RUN` / `CMD` / `ENTRYPOINT`
 * and a compose service's `command:` / `entrypoint:`. A path in a container is a repository path only when something maps it — a
 * `COPY` / `ADD` of the Dockerfile (`COPY scripts/ /app/scripts/` makes `/app/scripts/x.sh` the repository's `scripts/x.sh`) or a compose
 * bind mount — and never otherwise: no container path is guessed. The caller checks that the mapped file exists. Pure functions.
 */

/** One `COPY` / `ADD` source as it lands in the image. */
export interface ContainerCopy {
  /** The source as written, from the build context. */
  src: string;
  /** Where it lands: an absolute container path, no trailing slash (`/` for the root). */
  dest: string;
  /** The destination was written with a trailing slash, so a file source keeps its name inside it. */
  intoDir: boolean;
}

/** A command a container starts, with the copies in force when it ran. */
export interface ContainerStart {
  /** The script's absolute path in the container, normalized. */
  path: string;
  /** 1-based line of the instruction; undefined for a compose command. */
  line?: number;
  /** Index in {@link DockerfileReads.stages} of the stage it ran in. */
  stage: number;
  /** How many of {@link DockerfileReads.copies} were written before it; the stage's own copies in force are those from its first up to here. */
  to: number;
}

export interface DockerfileReads {
  /** Every non-stage `COPY` / `ADD` source with a literal path, in order. */
  copies: ContainerCopy[];
  /** The scripts `RUN` / `CMD` / `ENTRYPOINT` start whose container path is known. */
  starts: ContainerStart[];
  /** The stages in order: their name (`AS x`), the stage a `FROM` continues from, where their own copies start and their `WORKDIR` at the end (`/` when none was set, undefined when not a plain path). */
  stages: { name?: string; parent?: number; from: number; workdir: string | undefined }[];
}

/** The copies in force in a stage up to `to` (its own, after those of the stage it continues from), oldest first. */
export function stageCopies(reads: DockerfileReads, stage: number, to?: number): ContainerCopy[] {
  const st = reads.stages[stage];
  if (!st) return [];
  const end = to ?? (reads.stages[stage + 1]?.from ?? reads.copies.length);
  return [...(st.parent !== undefined ? stageCopies(reads, st.parent) : []), ...reads.copies.slice(st.from, end)];
}

/** The index of the stage a compose `build.target` names, else the last one. */
export function stageIndex(reads: DockerfileReads, target?: string): number | undefined {
  if (target === undefined) return reads.stages.length - 1;
  const at = reads.stages.findIndex((s) => s.name?.toLowerCase() === target.toLowerCase());
  return at >= 0 ? at : undefined;
}

export const FLAG_RE = /^--[\w-]+(?:=\S*)?$/;

/**
 * The operands of a `COPY` / `ADD` instruction (`rest` is the text after the keyword): the sources then the destination, the leading
 * `--flag`s left out. `fromStage` is set when a `--from=` flag names another stage or image, whose sources are not the build context's.
 */
export function copyOperands(rest: string): { operands: string[]; fromStage: boolean } {
  let fromStage = false;
  const operands: string[] = [];
  for (const w of commandWords(rest)) {
    if (operands.length === 0 && FLAG_RE.test(w)) { if (/^--from=/i.test(w)) fromStage = true; continue; }
    operands.push(w);
  }
  return { operands, fromStage };
}

/** A path that names a single, literal place: no variable, glob, URL or backslash. */
const literal = (p: string): boolean => p !== "" && !/[$`*?[\]\\]/.test(p) && !/^[A-Za-z][\w+.-]*:\/\//.test(p);

/**
 * The instructions of a Dockerfile as logical lines with their 1-based first line: a continuation joins the next lines (comment lines inside
 * it are skipped, as Docker does) and a heredoc instruction (`RUN <<EOT`, `COPY <<-'EOT'`) is left out with its body.
 */
export function dockerInstructions(text: string): { line: number; text: string }[] {
  const out: { line: number; text: string }[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const start = i;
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
    // `<<` opens a heredoc only after whitespace and outside arithmetic: not `$((1<<n))`, not a `<<<` here-string.
    const h = line.includes("((") ? null : /(?<=^|\s)<<(?!<)-?\s*(["']?)([A-Za-z_][\w.-]*)\1/.exec(line);
    if (h) {
      const end = h[2]!;
      while (i + 1 < lines.length && lines[i + 1]!.trim() !== end) i++;
      i++;
      continue;
    }
    out.push({ line: start + 1, text: line });
  }
  return out;
}

/** Normalizes an absolute container path (no trailing slash, `/` for the root). */
const norm = (p: string): string => posix.normalize(p).replace(/(.)\/$/, "$1");

/** What a Dockerfile's `WORKDIR`, `COPY`/`ADD` and starting instructions say about where scripts sit; see {@link DockerfileReads}. */
export function dockerfileReads(text: string, instructions: readonly { line: number; text: string }[] = dockerInstructions(text)): DockerfileReads {
  const copies: ContainerCopy[] = [];
  const stages: DockerfileReads["stages"] = [];
  /** Folders known to exist, so a `COPY x.sh /app` into one keeps the file's name. */
  const folders = new Set<string>(["/"]);
  const starts: ContainerStart[] = [];
  let workdir: string | undefined = "/";
  const closeStage = (): void => { if (stages.length > 0) stages[stages.length - 1]!.workdir = workdir; };
  for (const { line, text: raw } of instructions) {
    const m = /^\s*([A-Za-z]+)\s+([\s\S]*)$/.exec(raw);
    if (!m) continue;
    const keyword = m[1]!.toUpperCase();
    const rest = m[2]!;
    if (keyword === "FROM") {
      closeStage();
      const f = /^(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/i.exec(rest.trim());
      const parent = f ? stages.findIndex((st) => st.name?.toLowerCase() === f[1]!.toLowerCase()) : -1;
      workdir = parent >= 0 ? stages[parent]!.workdir : "/";
      stages.push({ ...(f?.[2] ? { name: f[2] } : {}), ...(parent >= 0 ? { parent } : {}), from: copies.length, workdir });
      continue;
    }
    if (stages.length === 0) stages.push({ from: 0, workdir });
    if (keyword === "WORKDIR") {
      const w = rest.trim().replace(/^(["'])(.*)\1$/, "$2");
      workdir = !literal(w) ? undefined : w.startsWith("/") ? norm(w) : workdir === undefined ? undefined : norm(posix.join(workdir, w));
      if (workdir !== undefined) folders.add(workdir);
      continue;
    }
    if (keyword === "COPY" || keyword === "ADD") {
      const { operands, fromStage } = copyOperands(rest);
      if (fromStage || operands.length < 2) continue;
      const destWritten = operands[operands.length - 1]!;
      if (!literal(destWritten)) continue;
      const abs = destWritten.startsWith("/") ? destWritten : workdir === undefined ? undefined : posix.join(workdir, destWritten);
      if (abs === undefined) continue;
      const many = operands.length > 2;
      const dest = norm(abs);
      const intoDir = many || destWritten.endsWith("/") || folders.has(dest);
      if (intoDir) folders.add(dest);
      for (const src of operands.slice(0, -1)) {
        if (!literal(src) || src.startsWith("/") || /^\.\.(?:\/|$)/.test(posix.normalize(src))) continue;
        copies.push({ src: posix.normalize(src).replace(/\/$/, "") || ".", dest, intoDir });
      }
      continue;
    }
    if (keyword !== "RUN" && keyword !== "CMD" && keyword !== "ENTRYPOINT") continue;
    const tail = rest.trim();
    const exec = tail.startsWith("[");
    let segments: { words: string[]; sep?: string }[];
    if (exec) {
      segments = [{ words: commandWords(tail) }];
    } else {
      // `RUN --mount=… ./x.sh`: the leading flags are the instruction's, not the command's.
      const words = tail.split(/[ \t]+/);
      while (keyword === "RUN" && words.length > 0 && FLAG_RE.test(words[0]!)) words.shift();
      segments = shellSegments(words.join(" ")).map((s) => ({ words: s.text.trim().split(/[ \t]+/), sep: s.sep }));
    }
    commandRunPaths(new ShellCwd(workdir, true), segments, (at) => {
      if (at.startsWith("/") && literal(at)) starts.push({ path: norm(at), line, stage: stages.length - 1, to: copies.length });
    });
  }
  closeStage();
  return { copies, starts, stages };
}

/** The repository paths (from the build context or mount folder) a container path may be, for one mapping, most specific first. */
export function mappedPaths(containerPath: string, copy: ContainerCopy): string[] {
  const out: string[] = [];
  const { src, dest } = copy;
  // A file source: onto the destination itself, or inside it when the destination is a folder.
  if (src !== ".") {
    if (copy.intoDir ? containerPath === norm(posix.join(dest, posix.basename(src))) : containerPath === dest) out.push(src);
  }
  // A folder source: its contents sit under the destination.
  const prefix = dest === "/" ? "/" : `${dest}/`;
  if (containerPath.startsWith(prefix)) out.push(posix.normalize(posix.join(src, containerPath.slice(prefix.length))));
  return out;
}

/** What one compose service says about how it starts, before any mapping. */
export interface ComposeStart {
  /** `command:` / `entrypoint:` as written: a list is the words, a string is shell text. */
  words?: string[];
  text?: string;
}

/**
 * The scripts a compose command starts as absolute container paths, from the working directory it runs in (`/` is not assumed: undefined
 * when neither `working_dir:` nor a built image's `WORKDIR` gives one, which leaves only an absolute script path).
 */
export function composeStartPaths(start: ComposeStart, workdir: string | undefined): string[] {
  const segments: { words: string[]; sep?: string }[] = start.words ? [{ words: start.words }] : shellSegments(start.text ?? "").map((s) => ({ words: s.text.trim().split(/[ \t]+/), sep: s.sep }));
  const out: string[] = [];
  commandRunPaths(new ShellCwd(workdir, true), segments, (at) => { if (at.startsWith("/") && literal(at)) out.push(norm(at)); });
  return out;
}
