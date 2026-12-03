/** The repository file a shell command starts — shared by the workflow `run:` reader and the Makefile recipe reader. */

import { posix } from "path";

/** Interpreters whose first non-flag word is a script file (`-c`, `-e` and `-m` name code or a module, not a file). */
const SCRIPT_RUNNERS = new Set(["bash", "sh", "zsh", "dash", "ksh", "source", ".", "node", "nodejs", "deno", "bun", "python", "python2", "python3", "ruby", "perl", "php", "pwsh", "powershell"]);
const COMMAND_PREFIXES = new Set(["sudo", "exec", "time", "nohup", "command", "then", "do", "else", "!", "env", "if", "while", "until"]);
const CODE_FLAGS = new Set(["-c", "-e", "-m", "-p", "-r", "--eval", "--print", "-Command", "-EncodedCommand"]);

/** Interpreter flags that take the next word as their value (`node --require ./pre.js app.js`): that word is not the script. Any other flag is read as taking none. */
const VALUE_FLAGS = new Set(["-r", "--require", "--import", "--loader", "--experimental-loader", "--env-file", "-W", "-X", "-o", "-O", "--rcfile", "--init-file", "-I", "-C", "-i"]);

/** The repository file one command of a `run:` script starts: `./x.sh`, or the script after an interpreter. */
export function runCommandPath(words: readonly string[], options: { absolute?: boolean } = {}): string | undefined {
  const abs = options.absolute === true;
  let i = 0;
  while (i < words.length && (COMMAND_PREFIXES.has(words[i]!) || /^[A-Za-z_]\w*=/.test(words[i]!))) i++;
  const w = words[i]?.replace(/^(["'])(.*)\1$/, "$2");
  if (w === undefined) return undefined;
  if (/^\.{1,2}\//.test(w) || (abs && /^\/[\w@.+-][\w@.+/-]*$/.test(w))) return w;
  if (!SCRIPT_RUNNERS.has(w)) return undefined;
  for (let k = i + 1; k < words.length; k++) {
    const a = words[k]!;
    if (CODE_FLAGS.has(a)) return undefined;
    if (a.startsWith("-")) { if (VALUE_FLAGS.has(a)) k++; continue; }
    const f = a.replace(/^(["'])(.*)\1$/, "$2");
    return (abs ? /^\/?[\w@.+-][\w@.+/-]*$/ : /^[\w@.+-][\w@.+/-]*$/).test(f) && (f.includes("/") || /\.\w+$/.test(f)) ? f : undefined;
  }
  return undefined;
}

/**
 * The folder a shell script is in as its `cd` / `pushd` / `popd` commands move it, so `cd tools && ./build-car.sh` names `tools/build-car.sh`.
 * A folder that is not a plain literal (`cd "$HOME"`, `cd -`, a bare `cd`, and an absolute one unless `absolute` is set) makes where later
 * commands run unknown: {@link resolve} then answers undefined and the caller reads no more of that script. A subshell (`( cd x && ./y )`)
 * has its own folder: {@link open} saves it at the `(` and the `close` it returns puts it back after the `)`.
 * `start` is the folder the script starts in (`""` the repository's, a container's `WORKDIR` with `absolute`); undefined when that is not known.
 */
export class ShellCwd {
  private dir: string | undefined;
  private saved: (string | undefined)[] = [];
  /** A `||` or an `else` was seen since the last `;` or line: what follows is conditional. */
  private conditional = false;
  private frames: { dir: string | undefined; saved: (string | undefined)[] }[] = [];

  constructor(start: string | undefined = "", readonly absolute = false) {
    this.dir = start;
  }

  /**
   * The words of one command with the subshell parentheses taken off, and what to call once the command has been handled. A `(` before the
   * first word opens a frame; a `)` after the last one closes one only if one is open, so `$(…)` and a `)` in a path are left alone.
   */
  open(words: readonly string[], sep?: string): { words: string[]; close: () => void } {
    // A `||` makes what follows it conditional until the next `;` or line: a `cd` there may or may not have run.
    if (sep === "||") this.conditional = true;
    else if (sep === undefined || sep === ";") this.conditional = false;
    const w = [...words];
    while (w[0] !== undefined && w[0]!.startsWith("(")) {
      this.frames.push({ dir: this.dir, saved: [...this.saved] });
      w[0] = w[0]!.slice(1);
      if (w[0] === "") w.shift();
    }
    let closes = 0;
    while (w.length > 0 && closes < this.frames.length && w[w.length - 1]!.endsWith(")")) {
      const last = w[w.length - 1]!;
      w[w.length - 1] = last.slice(0, -1);
      closes++;
      if (w[w.length - 1] === "") w.pop();
    }
    return {
      words: w,
      close: () => {
        for (let k = 0; k < closes; k++) {
          const f = this.frames.pop();
          if (f) { this.dir = f.dir; this.saved = f.saved; }
        }
      },
    };
  }

  /** Takes the command's words when it is `cd`, `pushd` or `popd`; false for any other command. */
  apply(all: readonly string[]): boolean {
    // `then cd x`, `if cd x`, `do cd x` run the cd; `else cd x` is the other branch of something unseen.
    let at = 0;
    let other = false;
    while (all[at] === "then" || all[at] === "if" || all[at] === "do" || all[at] === "else" || all[at] === "!") { if (all[at] === "else") other = true; at++; }
    const words = at === 0 ? all : all.slice(at);
    const cmd = words[0];
    if (cmd !== "popd" && cmd !== "cd" && cmd !== "pushd") return false;
    if (this.conditional || other) {
      // Which of the branches ran is not known: the folder is not either of them.
      if (cmd === "pushd") this.saved.push(this.dir);
      else if (cmd === "popd") this.saved.pop();
      this.dir = undefined;
      return true;
    }
    if (cmd === "popd") { this.dir = this.saved.length > 0 ? this.saved.pop() : undefined; return true; }
    let arg = words[1];
    // `cd -- dir`, `cd -P dir`, `cd -L dir`: the options come first.
    let k = 1;
    while (arg !== undefined && (arg === "--" || arg === "-P" || arg === "-L" || arg === "-e" || arg === "-@")) arg = words[++k];
    if (cmd === "pushd") this.saved.push(this.dir);
    const target = arg?.replace(/^(["'])(.*)\1$/, "$2");
    if (target === undefined || !/^[\w@.+/-]+$/.test(target) || target === "-") this.dir = undefined;
    else if (target.startsWith("/")) this.dir = this.absolute ? posix.normalize(target).replace(/(.)\/$/, "$1") : undefined;
    else if (this.dir !== undefined) this.dir = posix.normalize(posix.join(this.dir, target)).replace(/^\.$/, "").replace(/(.)\/$/, "$1");
    return true;
  }

  /** `path` as run from the current folder, as written when the script has not moved; undefined once the folder is unknown. */
  resolve(path: string): string | undefined {
    if (this.absolute && path.startsWith("/")) return posix.normalize(path);
    if (this.dir === undefined) return undefined;
    return this.dir === "" ? path : posix.normalize(posix.join(this.dir, path));
  }
}

/**
 * The repository (or container) path of every command in `segments` that starts a script, as `cwd` resolves it after the `cd`s before it: each
 * segment's subshell parentheses are taken off, a `cd` / `pushd` / `popd` moves `cwd`, any other command is read by {@link runCommandPath}
 * (absolute paths when `cwd` is) and a path `cwd` can resolve goes to `onPath`. The caller filters and records what it needs.
 */
export function commandRunPaths(cwd: ShellCwd, segments: Iterable<{ words: readonly string[]; sep?: string }>, onPath: (at: string) => void): void {
  for (const seg of segments) {
    const sub = cwd.open(seg.words, seg.sep);
    if (!cwd.apply(sub.words)) {
      const p = runCommandPath(sub.words, { absolute: cwd.absolute });
      const at = p === undefined ? undefined : cwd.resolve(p);
      if (at !== undefined) onPath(at);
    }
    sub.close();
  }
}

/** A script line cut into commands at `&&` `||` `;` `|`, each with the separator before it (undefined for the first). */
export function shellSegments(t: string): { text: string; sep?: string }[] {
  const parts = t.split(/(&&|\|\||[;|])/);
  const out: { text: string; sep?: string }[] = [{ text: parts[0]! }];
  for (let k = 1; k < parts.length; k += 2) out.push({ text: parts[k + 1] ?? "", sep: parts[k]! });
  return out;
}
