import type { FileAnalysis, ImportInfo } from "../../../types/analysis.js";
import type { PreprocessOutcome } from "../../../types/language-plugin.js";

/**
 * bats test files. `@test "parks the club" { … }` is no shell syntax, so the grammar reads the file with errors; each
 * test head is rewritten to a function head (`__bats_test_3() {`) before parsing — only that line changes, so every
 * other line and column stays where the file has it — and the functions are renamed to their titles afterwards and
 * marked as cases (`FunctionInfo.testCase`), `setup` / `teardown` (and the `_file` / `_suite` forms) as hooks. In a
 * test file two more spellings are normalised, again keeping every column:
 *  - `run [flags] cmd args` is `cmd args` (bats' `run` only captures `$status` and `$output`), so the command is the
 *    call, or the script run by path;
 *  - `load helper` is `source "${BATS_TEST_DIRNAME}/helper.bash"`, the helper the test loads.
 * Read only from a `.bats` file: a `run` or a `load` in a plain script is the project's own function.
 */

const TEST_HEAD = /^(\s*)@test\s+(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\s*\{(.*)$/;
const RUN = /^(\s*)run((?:\s+(?:!|-\d+|--[A-Za-z-]+))*)(?=\s+[^\s;|&<>()])/;
const LOAD = /^(\s*)load(?:\s+(?:"([^"$`\\]+)"|'([^'$`\\]+)'|([^\s"'$`\;|&<>()]+)))\s*(?:#.*)?$/;
/** The script a `run` starts by a path with no extension (`run ./bin/league-table`, `run "$BATS_TEST_DIRNAME/../bin/x"`); an `.sh` one is the import reader's. */
const RUN_SCRIPT = /^\s+["']?((?:\$\{?BATS_TEST_DIRNAME\}?\/|\.{1,2}\/)?(?:[\w.+-]+\/)+[\w+-]+)["']?(?:\s|$)/;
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

/** A bats file as the outcome that parses it as Bash and then names its tests. */
export function batsSource(raw: string): PreprocessOutcome {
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
        titles.set(`${id}`, (t[2] ?? t[3] ?? "").replace(/\\(.)/g, "$1").replace(/\s+/g, " ").trim());
        return `${t[1]}${id}() {${t[4]}`;
      }
    }
    if (line.includes("run")) {
      const r = RUN.exec(line);
      if (r) {
        const script = RUN_SCRIPT.exec(line.slice(r[0].length));
        if (script) runs.push({ source: scriptPath(script[1]!), specifiers: [], isDefault: false, isNamespace: false, isType: false, executes: true, line: at + 1 });
        return " ".repeat(r[0].length) + line.slice(r[0].length);
      }
    }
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
