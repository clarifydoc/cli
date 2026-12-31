import type { Node } from "web-tree-sitter";
import { ImportExportExtractor } from "../../imports-exports/base.js";
import type { ImportInfo, ExportInfo, Language } from "../../../types/analysis.js";
import { commandArgs, commandWord, operandText } from "./commands.js";

/** The folder of the script itself, without quotes. */
const DIRNAME = String.raw`\$\(\s*dirname\s+(?:--\s+)?\$\{?(?:0|BASH_SOURCE)\b[^()]*\)`;
/**
 * A folder that is worked out from the script's own, as scripts spell it: `$(dirname $0)`, `${BASH_SOURCE%/*}`,
 * `$(cd $(dirname $0)/.. && pwd)`, `$(cd $DIR/.. && pwd)`. Groups: the variable that `cd` starts from, the way it goes on.
 */
const FOLDER_RE = new RegExp(
  String.raw`^(?:\$\{?BATS_TEST_DIRNAME\b\}?|\$\{(?:0|BASH_SOURCE(?:\[0\])?)%\/\*\}|${DIRNAME}|\$\(\s*cd\s+(?:-P\s+)?(?:--\s+)?(?:${DIRNAME}|\$\{?(\w+)\}?)((?:\/[\w.-]+)*)\/?\s*(?:[&\d]?>\s*(?:\/dev\/null|&\d)\s*)*(?:&&|;)\s*pwd(?:\s+-P)?\s*\))`,
  "",
);
/** The rest of a path that names no further value. */
const PLAIN_REST = /^(?:\/[\w.-]+)*\/?$/;

/**
 * Shell imports:
 *  - `source lib/x.sh` / `. "$(dirname "$0")/lib/x.sh"` — LOADED: its
 *    functions come into scope (the manifest's `importsShareScope`);
 *  - `./scripts/build.sh …` / `bash deploy.sh` — RUN (`executes`): a
 *    dependency, but nothing of it comes into scope.
 * A variable that the file sets to the script's own directory, or to a path from
 * there (`DIR=$(cd "$(dirname "$0")/.." && pwd)`), reads as that path (`./..`).
 */
export class BashImportExtractor extends ImportExportExtractor {
  readonly languages: Language[] = ["bash"];

  protected collectImports(root: Node, imports: ImportInfo[]): void {
    const folders = new Map<string, string>();
    const walk = (node: Node) => {
      if (node.type === "variable_assignment") {
        const name = node.childForFieldName("name")?.text;
        const value = node.childForFieldName("value");
        // `DIR=/opt wash` sets it for that command alone. The grammar takes in a command that stands in the next line, too.
        const before = node.parent?.type === "command" ? node.parent.childForFieldName("name") : null;
        if (name && value && before?.startPosition.row !== node.endPosition.row) setFolder(folders, name, unquoted(operandText(value)));
      }
      if (node.type === "command") {
        const line = node.startPosition.row + 1;
        const name = node.childForFieldName("name")?.text ?? "";
        const first = commandArgs(node)[0];
        if ((name === "source" || name === ".") && first) {
          const path = scriptPath(operandText(first), folders);
          if (path) imports.push(imp(path, line));
        } else if (/^(?:bash|sh|zsh|dash|ksh)$/.test(name) && first && /\.(?:sh|bash)$/.test(operandText(first))) {
          const path = scriptPath(operandText(first), folders);
          if (path) imports.push({ ...imp(path, line), executes: true });
        } else {
          const run = unquoted(commandWord(node) ?? "");
          // `$DIR/wash.sh`, `./wash.sh`, `tools/wash.sh`: a name alone is looked for in the `PATH`.
          if (/^\$|^[.~]?\/|^[\w.-]+\//.test(run)) {
            const path = scriptPath(run, folders);
            if (path && /\.(?:sh|bash)$/.test(path)) imports.push({ ...imp(path, line), executes: true });
          }
        }
      }
      for (const child of node.namedChildren) walk(child);
    };
    walk(root);
  }

  protected collectExports(_node: Node, _exports: ExportInfo[]): void {}
}

/** The text as the shell joins it: `"${DIR}"/wash.sh` is one path. */
const unquoted = (text: string): string => text.trim().replace(/["']/g, "");

/** The known folder a path starts with, from the script (`.`, `./..`), and where it ends. */
function folderAt(path: string, folders: ReadonlyMap<string, string>): { folder: string; end: number } | null {
  const spelled = FOLDER_RE.exec(path);
  if (spelled) {
    const from = spelled[1] === undefined ? "." : folders.get(spelled[1]);
    return from === undefined ? null : { folder: from + (spelled[2] ?? ""), end: spelled[0].length };
  }
  const variable = /^\$\{?(\w+)\}?(?=\/|$)/.exec(path);
  const folder = variable && folders.get(variable[1]!);
  return folder ? { folder, end: variable[0].length } : null;
}

/** What a variable holds from here on. One that is set to something else is known no more, unless that is made from itself. */
function setFolder(folders: Map<string, string>, name: string, value: string): void {
  const at = folderAt(value, folders);
  const rest = at ? value.slice(at.end) : "";
  if (at && PLAIN_REST.test(rest)) folders.set(name, at.folder + rest.replace(/\/$/, ""));
  else if (!value.includes(`$${name}`) && !value.includes(`\${${name}`)) folders.delete(name);
}

/**
 * Where a path operand points. Anchored on the script's own directory
 * (`"$(dirname "$0")/lib/x.sh"`, `$DIR/x.sh`) it is relative to the
 * script: `./lib/x.sh`. Written plainly (`./scripts/build.sh`, `lib/x.sh`)
 * it is relative to the directory the script is RUN from — usually the
 * repository root — so it stays unanchored (`scripts/build.sh`) and resolves
 * from the project root or by file name. Null for an absolute path or one
 * still holding an expansion.
 */
function scriptPath(raw: string, folders: ReadonlyMap<string, string>): string | null {
  const written = unquoted(raw);
  const at = folderAt(written, folders);
  const path = at ? at.folder + written.slice(at.end) : written;
  if (/[$`*?]/.test(path) || path.startsWith("/") || path.startsWith("~") || path === "") return null;
  return path.replace(at ? /^\.\/(?=\.\.\/)/ : /^\.\//, "");
}

const imp = (source: string, line: number): ImportInfo => ({ source, specifiers: [], isDefault: false, isNamespace: false, isType: false, line });
