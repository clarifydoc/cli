import type { FileAnalysis, ImportInfo } from "../../../types/analysis.js";
import type { PreprocessContext, PreprocessOutcome } from "../../../types/language-plugin.js";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { batsPathCommands } from "./bats-path.js";

/**
 * bats test files. `@test "parks the club" { … }` is no shell syntax, so the grammar reads the file with errors; each
 * test head is rewritten to a function head (`__bats_test_3() {`) before parsing — only that line changes, so every
 * other line and column stays where the file has it — and the functions are renamed to their titles afterwards and
 * marked as cases (`FunctionInfo.testCase`), `setup` / `teardown` (and the `_file` / `_suite` forms) as hooks. In a
 * test file two more spellings are normalised, again keeping every column:
 *  - `[VAR=value] run [flags] cmd args` is `[VAR=value] cmd args` (bats' `run` only captures `$status` and `$output`), so the command is the
 *    call, or the script run by path;
 *  - a command that names a script in a folder the test (or a helper it loads) puts in front of `PATH`
 *    (`bats-path.ts`) is an `executes` import of that script, `run club-park` and a bare `club-park` alike;
 *  - `load helper` is `source "${BATS_TEST_DIRNAME}/helper.bash"`, the helper the test loads.
 * Read only from a `.bats` file: a `run` or a `load` in a plain script is the project's own function.
 */

const TEST_HEAD = /^(\s*)@test\s+(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\s*\{(.*)$/;
const RUN = /^((?:[ \t]*[A-Za-z_]\w*=(?:"[^"\n]*"|'[^'\n]*'|[^\s"']*)(?=[ \t]))*[ \t]*)run((?:\s+(?:!|-\d+|--[A-Za-z-]+))*)(?=\s+[^\s;|&<>()])/;
const LOAD = /^(\s*)load(?:\s+(?:"([^"$`\\]+)"|'([^'$`\\]+)'|([^\s"'$`\;|&<>()]+)))\s*(?:#.*)?$/;
/** The script a `run` starts by a path with no extension (`run ./bin/league-table`, `run "$BATS_TEST_DIRNAME/../bin/x"`); an `.sh` one is the import reader's. */
const RUN_SCRIPT = /^\s+["']?((?:\$\{?BATS_TEST_DIRNAME\}?\/|\.{1,2}\/)?(?:[\w.+-]+\/)+[\w+-]+)["']?(?:\s|$)/;
/** The first word of a command, when it is a plain name (no path, no expansion). */
const PATH_WORD = /^[ \t]*([\w.+-]+)(?=[ \t;|&]|$)/;
/** `cat <<EOF`, `cat <<-'EOF'`: the word that ends the body (never a `<<<` here-string). */
const HEREDOC = /(?<!<)<<-?\s*(?:"([^"]+)"|'([^']+)'|\\?(\w+))/;
const HOOKS: ReadonlySet<string> = new Set(["setup", "teardown", "setup_file", "teardown_file", "setup_suite", "teardown_suite"]);

/** The path as the import reader spells it: the test's own directory is `./`, a plain relative path is from the run directory. */
function scriptPath(raw: string): string {
  const own = /^\$\{?BATS_TEST_DIRNAME\}?\//.exec(raw);
  if (!own) return raw.replace(/^\.\/(?!\.\.?\/)/, "");
  const rest = raw.slice(own[0].length);
  return rest.startsWith("../") ? rest : `./${rest}`;
}

export function isBatsFile(relativePath: string): boolean {
  return relativePath.endsWith(".bats");
}

/** What `batsSource` reads besides the file (its `PATH` helper and folders), for the incremental cache. */
export function batsStamp(absolutePath: string, projectRoot: string): string | undefined {
  if (!isBatsFile(absolutePath)) return undefined;
  let raw: string;
  try {
    raw = readFileSync(absolutePath, "utf8");
  } catch {
    return undefined;
  }
  const { commands, stamp } = batsPathCommands(raw, relative(projectRoot, absolutePath), projectRoot);
  return commands.size ? stamp : undefined;
}

/** A bats file as the outcome that parses it as Bash and then names its tests. */
export function batsSource(raw: string, context?: PreprocessContext): PreprocessOutcome {
  const path = context ? batsPathCommands(raw, relative(context.projectRoot, context.absolutePath), context.projectRoot).commands : null;
  /** The script a command word names through the test's `PATH`, recorded as the test's `executes` import. */
  const viaPath = (rest: string, at: number): void => {
    const w = PATH_WORD.exec(rest);
    const script = w && path!.get(w[1]!);
    if (script) runs.push({ source: script, specifiers: [], isDefault: false, isNamespace: false, isType: false, executes: true, line: at + 1 });
  };
  const titles = new Map<string, string>();
  const runs: ImportInfo[] = [];
  let n = 0;
  // The word ending the heredoc being read: its body is text, whatever it spells.
  let heredoc: string | null = null;
  const lines = raw.split("\n").map((line, at) => {
    if (heredoc !== null) {
      if (line.trim() === heredoc) heredoc = null;
      return line;
    }
    if (line.includes("<<")) {
      const h = HEREDOC.exec(line);
      if (h) heredoc = h[1] ?? h[2] ?? h[3] ?? null;
    }
    if (line.includes("@test")) {
      const t = TEST_HEAD.exec(line);
      if (t) {
        const id = `__bats_test_${++n}`;
        titles.set(id, (t[2] ?? t[3] ?? "").replace(/\\(.)/g, "$1").replace(/\s+/g, " ").trim());
        return `${t[1]}${id}() {${t[4]}`;
      }
    }
    if (line.includes("run")) {
      const r = RUN.exec(line);
      if (r) {
        const script = RUN_SCRIPT.exec(line.slice(r[0].length));
        if (script) runs.push({ source: scriptPath(script[1]!), specifiers: [], isDefault: false, isNamespace: false, isType: false, executes: true, line: at + 1 });
        else if (path?.size) viaPath(line.slice(r[0].length), at);
        // The environment the test sets for the command (`CAR_COLOUR=red run car-park`) stays where it is.
        return r[1] + " ".repeat(r[0].length - r[1]!.length) + line.slice(r[0].length);
      }
    }
    if (path?.size) viaPath(line, at);
    if (line.includes("load")) {
      const l = LOAD.exec(line);
      if (l) {
        const name = l[2] ?? l[3] ?? l[4]!;
        return `${l[1]}source "\${BATS_TEST_DIRNAME}/${/\.(?:bash|sh)$/.test(name) ? name : `${name}.bash`}"`;
      }
    }
    return line;
  });
  const postExtract = (analysis: FileAnalysis): void => {
    if (runs.length) analysis.imports = [...analysis.imports, ...runs];
    for (const fn of analysis.functions) {
      // A test the grammar could not read as a function stays a bare command of the file.
      fn.calls = fn.calls.filter((c) => !/^__bats_test_\d+$/.test(c.name));
      const title = titles.get(fn.name);
      if (title) {
        fn.name = title;
        fn.testCase = { title, path: [], kind: "case" };
      } else if (HOOKS.has(fn.name)) {
        fn.testCase = { title: fn.name, path: [], kind: "hook" };
      }
    }
  };
  return { sourceText: lines.join("\n"), language: "bash", postExtract };
}
