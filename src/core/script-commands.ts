/** The repository file a shell command starts — shared by the workflow `run:` reader and the Makefile recipe reader. */

import { posix } from "path";

/** Interpreters whose first non-flag word is a script file (`-c`, `-e` and `-m` name code or a module, not a file). */
const SCRIPT_RUNNERS = new Set(["bash", "sh", "zsh", "dash", "ksh", "source", ".", "node", "nodejs", "deno", "bun", "python", "python2", "python3", "ruby", "perl", "php", "pwsh", "powershell"]);
const COMMAND_PREFIXES = new Set(["sudo", "exec", "time", "nohup", "command", "then", "do", "else", "!", "env", "if", "while", "until"]);
const CODE_FLAGS = new Set(["-c", "-e", "-m", "-p", "-r", "--eval", "--print", "-Command", "-EncodedCommand"]);

/** Interpreter flags that take the next word as their value (`node --require ./pre.js app.js`): that word is not the script. Any other flag is read as taking none. */
const VALUE_FLAGS = new Set(["-r", "--require", "--import", "--loader", "--experimental-loader", "--env-file", "-W", "-X", "-o", "-O", "--rcfile", "--init-file", "-I", "-C", "-i"]);

/** The repository file one command of a `run:` script starts: `./x.sh`, or the script after an interpreter. */
export function runCommandPath(words: readonly string[]): string | undefined {
  let i = 0;
  while (i < words.length && (COMMAND_PREFIXES.has(words[i]!) || /^[A-Za-z_]\w*=/.test(words[i]!))) i++;
  const w = words[i]?.replace(/^(["'])(.*)\1$/, "$2");
  if (w === undefined) return undefined;
  if (/^\.{1,2}\//.test(w)) return w;
  if (!SCRIPT_RUNNERS.has(w)) return undefined;
  for (let k = i + 1; k < words.length; k++) {
    const a = words[k]!;
    if (CODE_FLAGS.has(a)) return undefined;
    if (a.startsWith("-")) { if (VALUE_FLAGS.has(a)) k++; continue; }
    const f = a.replace(/^(["'])(.*)\1$/, "$2");
    return /^[\w@.+-][\w@.+/-]*$/.test(f) && (f.includes("/") || /\.\w+$/.test(f)) ? f : undefined;
  }
  return undefined;
}

/**
 * The folder a shell script is in as its `cd` / `pushd` / `popd` commands move it, so `cd tools && ./build-car.sh` names `tools/build-car.sh`.
 * A folder that is not a plain relative literal (`cd "$HOME"`, `cd -`, `cd /srv`, a bare `cd`) makes where later commands run unknown:
 * {@link resolve} then answers undefined and the caller reads no more of that script.
 */
export class ShellCwd {
  private dir: string | undefined = "";
  private readonly saved: (string | undefined)[] = [];

  /** Takes the command's words when it is `cd`, `pushd` or `popd`; false for any other command. */
  apply(words: readonly string[]): boolean {
    const cmd = words[0];
    if (cmd === "popd") { this.dir = this.saved.length > 0 ? this.saved.pop() : undefined; return true; }
    if (cmd !== "cd" && cmd !== "pushd") return false;
    let arg = words[1];
    // `cd -- dir`, `cd -P dir`, `cd -L dir`: the options come first.
    let k = 1;
    while (arg !== undefined && (arg === "--" || arg === "-P" || arg === "-L" || arg === "-e" || arg === "-@")) arg = words[++k];
    if (cmd === "pushd") this.saved.push(this.dir);
    const target = arg?.replace(/^(["'])(.*)\1$/, "$2");
    if (this.dir === undefined || target === undefined || !/^[\w@.+/-]+$/.test(target) || target === "-" || target.startsWith("/")) this.dir = undefined;
    else this.dir = posix.normalize(posix.join(this.dir, target)).replace(/^\.$/, "").replace(/\/$/, "");
    return true;
  }

  /** `path` as run from the current folder, as written when the script has not moved; undefined once the folder is unknown. */
  resolve(path: string): string | undefined {
    if (this.dir === undefined) return undefined;
    return this.dir === "" ? path : posix.normalize(posix.join(this.dir, path));
  }
}
