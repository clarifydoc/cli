import { ShellCwd, runCommandPath } from "./script-commands.js";

/**
 * The repository files a `Makefile`, `GNUmakefile`, `makefile` or `*.mk` names — read as plain text, one forward pass over the logical
 * lines (a backslash continuation joined), no make parse. Pure; `infraReferences` resolves each path from the makefile's own folder,
 * only through `insideRoot`, and keeps a row only for a file that exists.
 *
 *   `run`           a recipe line that starts a repository file (`./scripts/build-car.sh`, `bash tools/x.sh`, `python3 tools/y.py`), after the
 *                   `@` `-` `+` prefixes, each command split at `&&` `||` `;` `|` (the same reading as a workflow's `run:`; a line after a `cd`
 *                   is not read; a first word holding a slash, `tools/x.sh`, is a relative path run as written), and the makefile a `$(MAKE) -C dir` / `make -f x.mk` starts (`folder` set when only a directory is named).
 *   `include`       `include` / `-include` / `sinclude` words.
 *   `prerequisite`  a word after a rule's colon (`garage.o: garage.c garage.h`), before any `|` order-only part; a target of the same
 *                   makefile that is not a file is no edge (the resolver drops a path that does not exist).
 *
 * Variables: `$(NAME)` / `${NAME}` is replaced only when the file assigns `NAME` once, with `:=` `::=` `=` or `?=`, to a literal holding no
 * `$`; a name assigned twice, with `+=`, or from another variable stays unexpanded and its path is dropped, never guessed. `$(MAKE)` is `make`.
 * Not read: pattern rules and `%` / glob words, `.PHONY`-style special targets, `define … endef` bodies, a `$@` / `$(shell …)` / `$$VAR`
 * path, and a recipe command that is not a script (`gcc`, `rm`, `npm test`).
 */

export interface MakeReference {
  construct: "run" | "include" | "prerequisite";
  /** The path as written, variables expanded. */
  path: string;
  line: number;
  /** A directory (`make -C dir`): the resolver looks for the makefile inside it. */
  folder?: boolean;
}

interface Logical { text: string; line: number }

/** Logical lines: a trailing backslash joins the next physical line (a recipe line keeps its leading tab). */
function logicalLines(text: string): Logical[] {
  const lines = text.split(/\r?\n/);
  const out: Logical[] = [];
  for (let i = 0; i < lines.length; i++) {
    let t = lines[i]!;
    const line = i + 1;
    while (t.endsWith("\\") && i + 1 < lines.length) { t = `${t.slice(0, -1)} ${lines[++i]!.trimStart()}`; }
    out.push({ text: t, line });
  }
  return out;
}

const ASSIGN_RE = /^[ ]*(?:(?:export|override|private)[ \t]+)*([A-Za-z_][\w.-]*)[ \t]*(\+=|::=|:=|\?=|!=|=)[ \t]*(.*)$/;
const VAR_RE = /\$\(([A-Za-z_][\w.-]*)\)|\$\{([A-Za-z_][\w.-]*)\}/g;
const DIRECTIVE_RE = /^[ ]*(?:-?include|sinclude|ifeq|ifneq|ifdef|ifndef|else|endif|define|endef|export|unexport|override|vpath|undefine|private)(?:[ \t]|$)/;

/** A makefile comment cut: a `#` at the start or after whitespace (a `\#` is text). */
const cutComment = (s: string): string => { const m = /(?:^|[ \t])#/.exec(s); return m ? s.slice(0, m.index) : s; };

/** The variables a file assigns exactly once to a `$`-free literal. */
function simpleVariables(lines: readonly Logical[]): Map<string, string> {
  const vars = new Map<string, string>();
  const dropped = new Set<string>();
  let define = 0;
  for (const { text } of lines) {
    if (/^[ ]*define[ \t]/.test(text)) { define++; continue; }
    if (define > 0) { if (/^[ ]*endef/.test(text)) define--; continue; }
    if (text.charCodeAt(0) === 9) continue;
    const m = ASSIGN_RE.exec(text);
    if (!m) continue;
    const name = m[1]!;
    const value = cutComment(m[3]!).trim();
    if (m[2] === "+=" || m[2] === "!=" || value.includes("$") || dropped.has(name) || vars.has(name)) { vars.delete(name); dropped.add(name); continue; }
    vars.set(name, value);
  }
  return vars;
}

/** A recipe line cut into commands at `&&` `||` `;` `|` outside quotes (a `sed 's|a|b|'` expression is one word). One pass. */
function splitCommands(t: string): { text: string; sep?: string }[] {
  const out: { text: string; sep?: string }[] = [];
  let sep: string | undefined;
  let quote = 0;
  let from = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i);
    if (quote !== 0) { if (c === quote) quote = 0; else if (c === 92 && quote === 34) i++; continue; }
    if (c === 34 || c === 39) quote = c;
    else if (c === 92) i++;
    else if (c === 59 || c === 124 || c === 38) {
      out.push({ text: t.slice(from, i), ...(sep !== undefined ? { sep } : {}) });
      // `&&` and `||` are one separator; a lone `&` (background) too.
      const at = i;
      while (i + 1 < t.length && (t.charCodeAt(i + 1) === c)) i++;
      sep = t.slice(at, i + 1);
      from = i + 1;
    }
  }
  out.push({ text: t.slice(from), ...(sep !== undefined ? { sep } : {}) });
  return out;
}

/** The references of one makefile, in line order. Linear: each logical line is split once and each word is looked at once. */
export function makeNames(text: string): MakeReference[] {
  const out: MakeReference[] = [];
  const lines = logicalLines(text);
  const vars = simpleVariables(lines);
  const expand = (s: string): string => (s.includes("$") ? s.replace(/\$[({]MAKE[)}]/g, "make").replace(VAR_RE, (all, a: string | undefined, b: string | undefined) => vars.get((a ?? b)!) ?? all) : s);
  let define = 0;
  const recipe = (cmd: string, line: number): void => {
    const t = expand(cmd.trim().replace(/^[@+\-\t ]+/, ""));
    if (t === "" || t.charCodeAt(0) === 35) return;
    // Each recipe line is a shell of its own: a `cd` moves only the commands after it on the same line.
    const cwd = new ShellCwd();
    const put = (construct: "run", path: string, extra: { folder?: boolean } = {}): void => {
      const at = cwd.resolve(path);
      if (at !== undefined) out.push({ construct, path: at, line, ...extra });
    };
    const handle = (words: string[]): void => {
      if (words.length === 0 || cwd.apply(words)) return;
      if (words[0] === "make" || words[0] === "gmake") {
        let dir: string | undefined;
        let file: string | undefined;
        for (let k = 1; k < words.length; k++) {
          const w = words[k]!;
          if ((w === "-C" || w === "--directory") && words[k + 1] !== undefined) dir = words[++k]!;
          else if ((w === "-f" || w === "--file" || w === "--makefile") && words[k + 1] !== undefined) file = words[++k]!;
          else if (w.startsWith("-C") && w.length > 2) dir = w.slice(2);
          else if (w.startsWith("--directory=")) dir = w.slice(12);
          else if (w.startsWith("--file=")) file = w.slice(7);
        }
        const unq = (s: string): string => s.replace(/^(["'])(.*)\1$/, "$2");
        if (file !== undefined) put("run", dir !== undefined ? `${unq(dir)}/${unq(file)}` : unq(file));
        else if (dir !== undefined) put("run", unq(dir), { folder: true });
        return;
      }
      // A command word with a slash and no variable is a relative path the shell runs as written (`tools/build-car.sh`).
      const first = words[0]!.replace(/^(["'])(.*)\1$/, "$2");
      const p = runCommandPath(words) ?? (/^[\w.@+-][\w.@+/-]*\/[\w.@+-]+$/.test(first) ? first : undefined);
      if (p !== undefined) put("run", p);
    };
    for (const seg of splitCommands(t)) {
      const sub = cwd.open(seg.text.trim().split(/[ \t]+/), seg.sep);
      handle(sub.words);
      sub.close();
    }
  };
  for (const { text: raw, line } of lines) {
    if (/^[ ]*define[ \t]/.test(raw)) { define++; continue; }
    if (define > 0) { if (/^[ ]*endef/.test(raw)) define--; continue; }
    if (raw.charCodeAt(0) === 9) { recipe(raw, line); continue; }
    const t = cutComment(raw).trim();
    if (t === "" || ASSIGN_RE.test(t)) continue;
    const inc = /^(?:-?include|sinclude)[ \t]+(.*)$/.exec(t);
    if (inc) {
      for (const w of expand(inc[1]!).split(/[ \t]+/)) if (w !== "") out.push({ construct: "include", path: w, line });
      continue;
    }
    if (DIRECTIVE_RE.test(t)) continue;
    // A rule: `targets: prerequisites | order-only ; recipe`. A `:=` / `::=` after the first colon is a target-specific assignment.
    const colon = t.indexOf(":");
    if (colon <= 0) continue;
    const targets = t.slice(0, colon);
    if (/^\./.test(targets.trim()) || targets.includes("%")) continue;
    let rest = t.slice(colon + 1).replace(/^:/, "");
    if (/^[ \t]*[\w.-]+[ \t]*(?:[:+?]|::)?=/.test(rest)) continue;
    const semi = rest.indexOf(";");
    if (semi >= 0) { recipe(rest.slice(semi + 1), line); rest = rest.slice(0, semi); }
    const pipe = rest.indexOf("|");
    if (pipe >= 0) rest = rest.slice(0, pipe);
    for (const w of expand(rest).split(/[ \t]+/)) {
      if (w === "" || w.includes("%") || /[*?[]/.test(w)) continue;
      out.push({ construct: "prerequisite", path: w, line });
    }
  }
  return out;
}
