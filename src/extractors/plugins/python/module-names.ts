import type { Node, Tree } from "web-tree-sitter";
import type { BoundMember, ModuleNameSpan } from "../../../types/analysis.js";
import { moduleNameSpans } from "../../shared/module-name-spans.js";
import { isDottedName } from "./identifiers.js";

/** The identifiers an assignment target binds: `x`, `a, b`, `(a, b)`, `[a, *rest]`; an attribute or subscript binds none. */
function targetNames(node: Node | null): string[] {
  if (!node) return [];
  if (node.type === "identifier") return [node.text];
  if (node.type === "pattern_list" || node.type === "tuple_pattern" || node.type === "list_pattern" || node.type === "list_splat_pattern"
    // `with load() as (cup, bay)` reads its target as an expression.
    || node.type === "tuple" || node.type === "list") return node.namedChildren.flatMap(targetNames);
  return [];
}

/** Where a walrus binds a name of its own scope, not the module's. A comprehension is none: `:=` in it binds outside it. */
const OWN_SCOPES = new Set(["function_definition", "class_definition", "decorated_definition", "lambda"]);

/** The names `:=` binds in `node`, functions and classes in it left out. */
function walrusNames(node: Node): string[] {
  if (OWN_SCOPES.has(node.type)) return [];
  const own = node.type === "named_expression" ? targetNames(node.childForFieldName("name")) : [];
  return [...own, ...node.namedChildren.flatMap(walrusNames)];
}

/** Names bound by a top-level `X = …`, `X: T = …`, `X += …` or a chain `a = b = …`, and with `walrus` those `:=` binds in it. */
function assignedNames(top: Node, walrus: boolean): string[] {
  if (top.type !== "expression_statement") return [];
  const out: string[] = [];
  let node: Node | null = top.namedChild(0);
  while (node && (node.type === "assignment" || node.type === "augmented_assignment")) {
    out.push(...targetNames(node.childForFieldName("left")));
    node = node.childForFieldName("right");
  }
  return walrus ? [...out, ...walrusNames(top)] : out;
}

/**
 * `FileAnalysis.moduleNames` for Python: the module-level assignments and the lines each owns. This is what `impact`
 * uses to charge only the importers that read an edited constant: a module imported whole (`from p import m`) counts as
 * a reader, spelled by the module's own stem; a value derived from the name in another file (`CAP = LIMIT * 2`) hands
 * nothing on, and a line inserted right after a name reads as an edit of it.
 */
export function extractPythonModuleNames(tree: Tree, sourceText: string): ModuleNameSpan[] {
  const walrus = sourceText.includes(":=");
  return moduleNameSpans(tree, (top) => assignedNames(top, walrus));
}

/** The names the statements of a module or class body bind, in its blocks too: an assignment, a loop target, a `with … as`, a class or function declared in a block, with `walrus` a `:=`, with `imports` an import. */
function statementNames(statements: readonly Node[], walrus: boolean, imports: boolean): string[] {
  const out: string[] = [];
  const visit = (node: Node, inWith: boolean, inBlock: boolean): void => {
    if (OWN_SCOPES.has(node.type)) {
      const declared = node.type === "decorated_definition" ? node.childForFieldName("definition") : node;
      const name = inBlock ? declared?.childForFieldName("name") : null;
      if (name) out.push(name.text);
      return;
    }
    if (node.type === "expression_statement") return void out.push(...assignedNames(node, walrus));
    if (node.type === "named_expression") return void out.push(...walrusNames(node));
    if (node.type === "import_statement" || node.type === "import_from_statement") {
      if (imports) out.push(...importedNames(node));
      return;
    }
    if (node.type === "for_statement") out.push(...targetNames(node.childForFieldName("left")));
    else if (node.type === "as_pattern" && inWith) out.push(...(node.childForFieldName("alias")?.namedChildren ?? []).flatMap(targetNames));
    for (const c of node.namedChildren) visit(c, node.type === "with_item", true);
  };
  for (const s of statements) visit(s, false, false);
  return out;
}

/** The names an import statement binds: `from away import Kit, Bay as Pit` → Kit, Pit; `import league.cup` → league. */
function importedNames(node: Node): string[] {
  return node.childrenForFieldName("name").flatMap((n) => (n?.type === "aliased_import" ? n.childForFieldName("alias")?.text : n?.text.split(".")[0]) ?? []);
}

/**
 * `FileAnalysis.blockNames` for a package's `__init__.py`: the names its module-level blocks bind, by an assignment, a
 * loop target, a `with … as` or a `:=`, none of which `moduleNames` owns lines for. Such a name is the package's
 * attribute, not the submodule of its name. None for any other file, which has no submodules.
 */
export function extractPythonBlockNames(tree: Tree, sourceText: string, filePath: string): string[] {
  if (!/(?:^|\/)__init__\.pyi?$/.test(filePath)) return [];
  // A statement of the top level itself is in `moduleNames`.
  const blocks = tree.rootNode.namedChildren.filter((top) => top.type !== "expression_statement");
  return [...new Set(statementNames(blocks, sourceText.includes(":="), false))];
}

/** Every name a class body binds by a statement or in a block (`draw, paint = …`, `if fast: draw = …`). */
export function classBodyNames(body: Node): string[] {
  return statementNames(body.namedChildren, body.text.includes(":="), true);
}

/** A name spelled like a class, the only kind a nested class can have in practice: no constant (`MAX_SEATS`), no field (`seats`). */
const CLASS_LIKE = /^_*[A-Z]\w*[a-z]/;

/** `ClassInfo.boundMembers`: the class-like names a class body binds by a statement; one `declared` as a field only where it is a path to a class. */
export function boundMembersField(body: Node | null, declared: ReadonlyArray<{ name: string }>): { boundMembers?: BoundMember[] } {
  if (!body) return {};
  const names = classBodyNames(body).filter((n) => CLASS_LIKE.test(n));
  if (names.length === 0) return {};
  const paths = new Map<string, string>();
  for (const s of body.namedChildren) {
    const a = s.type === "expression_statement" ? s.namedChild(0) : null;
    const left = a?.type === "assignment" ? a.childForFieldName("left") : null;
    const right = a?.childForFieldName("right")?.text;
    if (left?.type === "identifier" && right && isDottedName(right) && !/^(?:None|True|False)$/.test(right)) paths.set(left.text, right);
  }
  const times = new Map<string, number>();
  for (const name of names) times.set(name, (times.get(name) ?? 0) + 1);
  const fields = new Set(declared.map((d) => d.name));
  const boundMembers = [...times].flatMap(([name, count]): BoundMember[] => {
    const of = count === 1 ? paths.get(name) : undefined;
    return of ? [{ name, of }] : fields.has(name) ? [] : [{ name }];
  });
  return boundMembers.length > 0 ? { boundMembers } : {};
}
