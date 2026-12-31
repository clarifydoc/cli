import type { Node } from "web-tree-sitter";
import { ImportExportExtractor } from "../../imports-exports/base.js";
import type { ImportInfo, ExportInfo, Language } from "../../../types/analysis.js";
import { ownValue } from "../../shared/own-value.js";
import { commandArgs, commandWord, operandText } from "./commands.js";
import { Folders, joined, type ScopeKind } from "./folders.js";

/** The parts of a script whose variables are gone behind them, and those that may not run. */
const SCOPES: Readonly<Record<string, ScopeKind>> = {
  subshell: "own", command_substitution: "own", process_substitution: "own",
  if_statement: "choice", case_statement: "cases", do_group: "maybe", function_definition: "function",
};
const WAYS: ReadonlySet<string> = new Set(["elif_clause", "else_clause", "case_item"]);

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
    const folders = new Folders();
    const walk = (node: Node): void => {
      if (node.type === "list") {
        const [first, ...others] = chainOf(node);
        if (first) walk(first);
        folders.enter("maybe");
        others.forEach(walk);
        folders.leave();
        return;
      }
      const scope = ownValue(SCOPES, node.type);
      if (scope) folders.enter(scope);
      if (WAYS.has(node.type)) folders.nextWay(isForTheRest(node));
      changeFolders(node, folders);
      if (node.type === "command") collectCommand(node, folders, imports);
      node.namedChildren.forEach(walk);
      if (scope) folders.leave();
    };
    walk(root);
  }

  protected collectExports(_node: Node, _exports: ExportInfo[]): void {}
}

/**
 * The commands of `a && b && c`, which the grammar reads as `(a && b) && c`: where one runs, all before it have run. Behind
 * `||` that is not so, and `a || b` is two whatever `a` is.
 */
function chainOf(list: Node): Node[] {
  const fromLast: Node[] = [];
  for (let at = list; ; ) {
    const members = at.namedChildren;
    const first = members[0];
    if (first?.type !== "list" || !isAnd(at) || !isAnd(first)) return [...members, ...fromLast.reverse()];
    fromLast.push(...members.slice(1).reverse());
    at = first;
  }
}

const isAnd = (list: Node): boolean => list.children.some((child) => child.type === "&&");

/** `else`, `*)`: the way for all that no other way is for. */
const isForTheRest = (way: Node): boolean => way.type === "else_clause" || way.childrenForFieldName("value").some((pattern) => pattern.text === "*");

/** Takes in what a statement does to the variables. */
function changeFolders(node: Node, folders: Folders): void {
  switch (node.type) {
    case "variable_assignment": {
      const name = node.childForFieldName("name")?.text;
      const value = node.childForFieldName("value");
      // `DIR=/opt wash` sets it for that command alone. The grammar takes in a command that stands in the next line, too.
      const before = node.parent?.type === "command" ? node.parent.childForFieldName("name") : null;
      if (!name || before?.startPosition.row === node.endPosition.row) return;
      const text = value ? unquoted(value.text, operandText(value)) : "";
      folders.assign(name, node.text.startsWith(`${name}+=`) ? `$${name}${text}` : text);
      return;
    }
    case "declaration_command":
      if (!/^(?:local|declare|typeset)\b/.test(node.text)) return;
      for (const child of node.namedChildren) {
        const name = child.type === "variable_assignment" ? child.childForFieldName("name") : child.type === "variable_name" ? child : null;
        if (name && folders.declareLocal(name.text) && name === child) folders.forget(name.text);
      }
      return;
    case "for_statement":
      folders.forget(node.childForFieldName("variable")?.text ?? "");
      return;
    case "unset_command":
      for (const child of node.namedChildren) folders.forget(child.text);
      return;
    case "command":
      if (node.childForFieldName("name")?.text === "read") for (const operand of commandArgs(node)) folders.forget(operand.text);
  }
}

/** The script that a command loads or runs. */
function collectCommand(node: Node, folders: Folders, imports: ImportInfo[]): void {
  const line = node.startPosition.row + 1;
  const name = node.childForFieldName("name")?.text ?? "";
  const operand = commandArgs(node)[0];
  const first = operand ? unquoted(operand.text, operandText(operand)) : "";
  if ((name === "source" || name === ".") && operand) {
    const path = scriptPath(first, folders);
    if (path) imports.push(imp(path, line));
  } else {
    const isShell = /^(?:bash|sh|zsh|dash|ksh)$/.test(name);
    const run = isShell ? first : unquoted(commandWord(node) ?? "");
    // `$DIR/wash.sh`, `./wash.sh`, `tools/wash.sh`: a name alone is looked for in the `PATH`.
    if (!isShell && !/^[$`]|^[.~]?\/|^[\w.-]+\//.test(run)) return;
    const path = scriptPath(run, folders);
    if (path && /\.(?:sh|bash)$/.test(path)) imports.push({ ...imp(path, line), executes: true });
  }
}

/**
 * An operand as the shell joins it: `"${DIR}"/wash.sh` is one path. Nothing where a `$` in single quotes is no variable.
 * `inner` is the operand without the quotes around it.
 */
const unquoted = (text: string, inner = text): string => (/'[^'$`]*[$`][^']*'/.test(text) ? "" : inner.trim().replace(/["']/g, ""));

/**
 * Where a path operand points. Anchored on the script's own directory
 * (`"$(dirname "$0")/lib/x.sh"`, `$DIR/x.sh`) it is relative to the
 * script: `./lib/x.sh`. Written plainly (`./scripts/build.sh`, `lib/x.sh`)
 * it is relative to the directory the script is RUN from — usually the
 * repository root — so it stays unanchored (`scripts/build.sh`) and resolves
 * from the project root or by file name. Null for an absolute path or one
 * still holding an expansion.
 */
function scriptPath(written: string, folders: Folders): string | null {
  const folder = folders.valueAt(written);
  const rest = folder ? written.slice(folder.end) : "";
  const path = folder && (/^(?:\/|$)/.test(rest) || folder.path.endsWith("/")) ? joined(folder.path, rest) : written;
  if (/[$`*?]/.test(path) || path.startsWith("/") || path.startsWith("~") || path === "") return null;
  if (path === written) return path.replace(/^\.\//, "");
  return /^\.\.?(?:\/|$)/.test(path) ? path.replace(/^\.\/(?=\.\.\/)/, "") : `./${path}`;
}

const imp = (source: string, line: number): ImportInfo => ({ source, specifiers: [], isDefault: false, isNamespace: false, isType: false, line });
