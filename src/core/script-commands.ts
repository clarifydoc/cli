/** The repository file a shell command starts — shared by the workflow `run:` reader and the Makefile recipe reader. */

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
