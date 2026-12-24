import type { Node } from "web-tree-sitter";
import type { NearerReceiver } from "../../../types/language-plugin.js";
import { attributeChainText, boundNames, castType, collapse, constructedType, initializerCall, isClassName, withAliases } from "./di.js";

/**
 * The binding a call's receiver name is read from where the function's own parameter of that name is no longer it:
 * `for club in load(): club.save()`, `club = club.dump()` inside `def run(club: Club)`. Read backwards from the call: the
 * scopes around it (a comprehension, a lambda, a loop, a `with`, an `except`, a `case`), and in each block the last statement
 * before it that binds the name whichever way control took. A statement that binds it on some paths only (`if club is None:
 * club = load()`) leaves the parameter's type standing, as does an assignment that may keep the value (`club = club or load()`).
 */

const COMPREHENSIONS: ReadonlySet<string> = new Set(["list_comprehension", "set_comprehension", "dictionary_comprehension", "generator_expression"]);
/** Statements after which nothing of their block runs. */
const EXITS: ReadonlySet<string> = new Set(["return_statement", "raise_statement", "continue_statement", "break_statement"]);
/** Calls that hand back a collection of the same elements, or its elements numbered. */
const KEEPS_ELEMENTS: ReadonlySet<string> = new Set(["reversed", "sorted", "list", "set", "tuple", "iter"]);

interface FunctionNames {
  /** The parameters, and whether the source states anything of one (an annotation, a default). */
  params: Map<string, boolean>;
  /** The names something in the body binds. */
  bound: Set<string>;
  /** Those an assignment expression (`(club := load())`) binds. */
  walrus: Set<string>;
}
interface Memo {
  functions: Map<number, FunctionNames>;
  /** Per block and name: the statements that bind it on every path, in order. */
  binders: Map<string, Array<{ at: number; stated: NearerReceiver }>>;
}
/** One memo per tree, dropped with it. */
const memos = new WeakMap<object, Memo>();
const memoOf = (node: Node): Memo => {
  let memo = memos.get(node.tree);
  if (!memo) memos.set(node.tree, (memo = { functions: new Map(), binders: new Map() }));
  return memo;
};

const parts = (node: Node | null | undefined): Node[] => node?.namedChildren.filter((c) => c.type !== "comment") ?? [];

/** The names a lambda's parameter list binds: plain, defaulted and `*args` / `**kw` ones. */
export function lambdaParameterNames(lambda: Node): Set<string> {
  const names = new Set<string>();
  for (const p of lambda.childForFieldName("parameters")?.namedChildren ?? []) {
    const id = p.type === "identifier" ? p : p.type === "default_parameter" ? p.childForFieldName("name") : p.namedChildren[0];
    if (id?.type === "identifier") names.add(id.text);
  }
  return names;
}

/** The names a `case` pattern captures: a bare name, `*rest`, `as club`; never a class, a dotted value or a keyword. */
function capturedNames(pattern: Node, out: Set<string>): void {
  if (pattern.type === "identifier") {
    out.add(pattern.text);
    return;
  }
  if (pattern.type === "dotted_name") {
    if (pattern.namedChildCount === 1) out.add(pattern.text);
    return;
  }
  const skipFirst = pattern.type === "class_pattern" || pattern.type === "keyword_pattern";
  for (const c of skipFirst ? pattern.namedChildren.slice(1) : pattern.namedChildren) capturedNames(c, out);
}

const namesIn = (target: Node | null): Set<string> => {
  const out = new Set<string>();
  boundNames(target, (n) => out.add(n));
  return out;
};

function namesOf(fn: Node): FunctionNames {
  const memo = memoOf(fn).functions;
  const hit = memo.get(fn.id);
  if (hit) return hit;
  const out: FunctionNames = { params: new Map(), bound: new Set(), walrus: new Set() };
  memo.set(fn.id, out);
  for (const p of fn.childForFieldName("parameters")?.namedChildren ?? []) {
    const id = p.type === "identifier" ? p : p.childForFieldName("name") ?? p.namedChildren[0];
    const name = id?.type === "identifier" ? id : id?.namedChildren[0];
    if (name?.type === "identifier") out.params.set(name.text, p.type !== "identifier");
  }
  const bind = (n: string): void => { out.bound.add(n); };
  const walk = (node: Node): void => {
    switch (node.type) {
      case "function_definition":
      case "class_definition": {
        const name = node.childForFieldName("name");
        if (name) bind(name.text);
        return;
      }
      case "assignment":
      case "for_statement":
      case "for_in_clause":
        boundNames(node.childForFieldName("left"), bind);
        break;
      case "named_expression": {
        const name = node.childForFieldName("name");
        if (name) (bind(name.text), out.walrus.add(name.text));
        break;
      }
      case "as_pattern":
        boundNames(node.childForFieldName("alias"), bind);
        break;
      case "lambda":
        for (const n of lambdaParameterNames(node)) bind(n);
        break;
      case "case_clause":
        for (const c of node.namedChildren) if (c.type === "case_pattern") capturedNames(c, out.bound);
        break;
      case "import_statement":
      case "import_from_statement":
      case "delete_statement":
        boundNames(node, bind);
        break;
    }
    for (const c of node.namedChildren) if (c.namedChildCount > 0) walk(c);
  };
  const body = fn.childForFieldName("body");
  if (body) walk(body);
  return out;
}

/** `from` as a source the linker types, unless its own first name is one a nearer binding holds at `at`. */
function sourceAt(at: Node, from: string, rest: Omit<NearerReceiver, "from">): NearerReceiver {
  const head = /^[A-Za-z_]\w*/.exec(from)?.[0];
  return head && nearerBinding(at, head) ? {} : { from, ...rest };
}

/** Whether `value` may be the very value `name` held: the name itself, an arm of a choice or an operand of `or` / `and`. */
function mayKeep(value: Node, name: string): boolean {
  if (value.type === "identifier") return value.text === name;
  if (value.type === "conditional_expression") {
    const [then, , otherwise] = parts(value);
    return [then, otherwise].some((n) => n && mayKeep(n, name));
  }
  return (value.type === "parenthesized_expression" || value.type === "boolean_operator") && parts(value).some((n) => mayKeep(n, name));
}

/** What a value assigned to `name` states: the class it constructs, a cast, or the call or attribute it is read from. Null where it may be the value the name held. */
function valueStated(value: Node | null, name: string): NearerReceiver | null {
  if (!value) return {};
  if (mayKeep(value, name)) return null;
  while (value?.type === "parenthesized_expression") value = value.namedChild(0);
  if (!value) return {};
  const type = value.type === "call" ? constructedType(value) ?? castType(value) : null;
  if (type) return { type: collapse(type) };
  const call = initializerCall(value);
  if (call) return sourceAt(value, call.from, call.awaited ? { awaited: true } : {});
  const chain = value.type === "attribute" ? attributeChainText(value) : null;
  return chain ? sourceAt(value, chain, { member: true }) : {};
}

/** What the target of a `for` (a statement's or a comprehension's) states of `name`: the element of what it loops over. */
function loopStated(loop: Node, name: string): NearerReceiver {
  const left = loop.childForFieldName("left");
  let over = loop.childForFieldName("right");
  let counted = false;
  for (let hop = 0; over?.type === "call" && hop < 4; hop++) {
    const fn = over.childForFieldName("function");
    const args = parts(over.childForFieldName("arguments"));
    if (fn?.type !== "identifier" || args.length !== 1 || !(KEEPS_ELEMENTS.has(fn.text) || (fn.text === "enumerate" && !counted))) break;
    if (fn.text === "enumerate") counted = true;
    over = args[0]!;
  }
  const target = counted ? parts(left)[1] : left;
  if (!over || target?.type !== "identifier" || target.text !== name || (counted && parts(left).length !== 2)) return {};
  const from = over.type === "identifier" ? over.text : over.type === "attribute" ? attributeChainText(over) : initializerCall(over)?.from;
  return from ? sourceAt(over, from, { element: true }) : {};
}

/** What `with … as name` states: the result of entering the manager. Null where the statement binds no such name. */
function withStated(stmt: Node, name: string): NearerReceiver | null {
  let found: NearerReceiver | null = null;
  const enter = stmt.children.some((c) => c.type === "async") ? "__aenter__" : "__enter__";
  withAliases(stmt, () => {}, (item) => {
    const value = item.childForFieldName("value");
    const alias = value?.childForFieldName("alias") ?? null;
    if (!namesIn(alias).has(name)) return true;
    const manager = value?.namedChild(0);
    const from = manager?.type === "call" && alias?.namedChild(0)?.type === "identifier" ? constructedType(manager) ?? initializerCall(manager)?.from : undefined;
    found = from ? sourceAt(manager!, `${collapse(from)}.${enter}()`, {}) : {};
    return true;
  });
  return found;
}

/** What an assignment expression of `name` in `expr` states, or null where it holds none. */
function walrusStated(expr: Node | null, name: string): NearerReceiver | null {
  if (!expr) return null;
  const at = [expr, ...expr.descendantsOfType("named_expression")].find((n) => n.type === "named_expression" && n.childForFieldName("name")?.text === name);
  return at ? valueStated(at.childForFieldName("value"), name) : null;
}

/** Whether control never leaves `block` at its end. */
function exits(block: Node | null | undefined): boolean {
  const last = parts(block).at(-1);
  if (!last) return false;
  if (EXITS.has(last.type)) return true;
  if (last.type === "with_statement") return exits(last.childForFieldName("body"));
  if (last.type !== "if_statement") return false;
  const arms = armsOf(last);
  return arms.exhaustive && arms.blocks.every(exits);
}

/** The blocks an `if` chooses between, and whether one of them always runs. */
function armsOf(stmt: Node): { blocks: Array<Node | null>; exhaustive: boolean } {
  const blocks: Array<Node | null> = [stmt.childForFieldName("consequence")];
  let exhaustive = false;
  for (const c of stmt.namedChildren) {
    if (c.type === "elif_clause") blocks.push(c.childForFieldName("consequence"));
    else if (c.type === "else_clause") (blocks.push(c.childForFieldName("body")), (exhaustive = true));
  }
  return { blocks, exhaustive };
}

/** What every one of `blocks` that runs on states of `name`: the same thing, `{}` where they differ, null where one leaves the name alone. */
function mergedArms(blocks: ReadonlyArray<Node | null>, name: string): NearerReceiver | null {
  const arms = blocks.filter((b) => !exits(b)).map((b) => (b ? lastBinder(b, name) : null));
  if (arms.length === 0 || arms.some((a) => a === null)) return null;
  return arms.every((a) => JSON.stringify(a) === JSON.stringify(arms[0])) ? arms[0]! : {};
}

/** What `stmt` binds `name` to on every path through it, or null. */
function statementStates(stmt: Node, name: string, walrus: boolean): NearerReceiver | null {
  const inline = (expr: Node | null): NearerReceiver | null => (walrus ? walrusStated(expr, name) : null);
  switch (stmt.type) {
    case "expression_statement": {
      for (let a = stmt.namedChild(0); a?.type === "assignment"; a = a.childForFieldName("right")) {
        const left = a.childForFieldName("left");
        if (left?.type === "identifier" && left.text === name) {
          const annotation = a.childForFieldName("type");
          if (annotation) return { type: collapse(annotation.text).replace(/^(['"])(.*)\1$/, "$2") };
          let value = a.childForFieldName("right");
          while (value?.type === "assignment") value = value.childForFieldName("right");
          return valueStated(value, name);
        }
        if (left && left.type !== "attribute" && left.type !== "subscript" && patternBinds(left, name)) return {};
      }
      return inline(stmt);
    }
    case "if_statement": {
      const { blocks, exhaustive } = armsOf(stmt);
      return (exhaustive ? mergedArms(blocks, name) : null) ?? inline(stmt.childForFieldName("condition"));
    }
    case "for_statement":
      return patternBinds(stmt.childForFieldName("left"), name) ? loopStated(stmt, name) : null;
    case "while_statement":
      return inline(stmt.childForFieldName("condition"));
    case "with_statement": {
      const body = stmt.childForFieldName("body");
      return (body ? lastBinder(body, name) : null) ?? withStated(stmt, name);
    }
    case "try_statement": {
      const clause = (type: string): Node | null => stmt.namedChildren.find((c) => c.type === type) ?? null;
      const last = parts(clause("finally_clause")).at(-1);
      const always = last ? lastBinder(last, name) : null;
      if (always) return always;
      const body = stmt.childForFieldName("body");
      const otherwise = clause("else_clause")?.childForFieldName("body") ?? null;
      const main = (otherwise ? lastBinder(otherwise, name) : null) ?? (body ? lastBinder(body, name) : null);
      if (!main) return null;
      const handlers = stmt.namedChildren.filter((c) => c.type === "except_clause" || c.type === "except_group_clause").map((c) => parts(c).at(-1) ?? null).filter((b) => !exits(b));
      if (handlers.length === 0) return main;
      const caught = mergedArms(handlers, name);
      return caught && (JSON.stringify(caught) === JSON.stringify(main) ? main : {});
    }
    case "function_definition":
    case "class_definition":
      return stmt.childForFieldName("name")?.text === name ? {} : null;
    case "decorated_definition":
      return stmt.childForFieldName("definition")?.childForFieldName("name")?.text === name ? {} : null;
    case "import_statement":
    case "import_from_statement":
      return importBinds(stmt, name) ? {} : null;
    case "delete_statement":
      return parts(stmt).some((n) => patternBinds(n, name) && n.type !== "attribute" && n.type !== "subscript") ? {} : null;
    case "return_statement":
      return null;
  }
  return null;
}

/** Whether the target `pattern` binds `name` itself: never the head of a member or an index it writes (`club.rank, x = …`). */
function patternBinds(pattern: Node | null, name: string): boolean {
  if (!pattern || pattern.type === "attribute" || pattern.type === "subscript") return false;
  return pattern.type === "identifier" ? pattern.text === name : pattern.namedChildren.some((c) => patternBinds(c, name));
}

/** Whether an import statement binds `name`: `import club`, `from m import car as club`. */
function importBinds(stmt: Node, name: string): boolean {
  const from = stmt.childForFieldName("module_name");
  return parts(stmt).some((c) => c.id !== from?.id && (c.type === "aliased_import" ? c.childForFieldName("alias")?.text === name : c.type === "dotted_name" && c.text.split(".")[0] === name));
}

/** The statements directly in `block` that bind `name` on every path, in order. */
function bindersIn(block: Node, name: string): Array<{ at: number; stated: NearerReceiver }> {
  const memo = memoOf(block).binders;
  const key = `${block.id}:${name}`;
  const hit = memo.get(key);
  if (hit) return hit;
  const out: Array<{ at: number; stated: NearerReceiver }> = [];
  memo.set(key, out);
  let fn: Node | null = block;
  while (fn && fn.type !== "function_definition") fn = fn.parent;
  const walrus = !!fn && namesOf(fn).walrus.has(name);
  for (const stmt of block.namedChildren) {
    const stated = statementStates(stmt, name, walrus);
    if (stated) out.push({ at: stmt.startIndex, stated });
  }
  return out;
}

const lastBinder = (block: Node, name: string): NearerReceiver | null => bindersIn(block, name).at(-1)?.stated ?? null;

/** What the scope `p`, met on the way up from `child`, binds `name` to for it, or null. */
function scopeStates(p: Node, child: Node, name: string, walrus: boolean): NearerReceiver | null {
  const isField = (field: string): boolean => p.childForFieldName(field)?.id === child.id;
  if (COMPREHENSIONS.has(p.type)) {
    // A clause sees the clauses before it; the first iterable is read outside the comprehension.
    const before = p.namedChildren.filter((c) => c.type === "for_in_clause" && ((child.type !== "for_in_clause" && child.type !== "if_clause") || c.startIndex < child.startIndex));
    const clause = before.reverse().find((c) => patternBinds(c.childForFieldName("left"), name));
    return clause ? loopStated(clause, name) : null;
  }
  switch (p.type) {
    case "lambda":
      return isField("body") && lambdaParameterNames(p).has(name) ? {} : null;
    case "block":
    case "module":
      return bindersIn(p, name).filter((b) => b.at < child.startIndex).at(-1)?.stated ?? null;
    case "for_statement":
      return !isField("right") && !isField("left") && patternBinds(p.childForFieldName("left"), name) ? loopStated(p, name) : null;
    case "with_statement":
      return isField("body") ? withStated(p, name) : null;
    case "except_clause":
    case "except_group_clause": {
      const caught = p.namedChildren.find((c) => c.type === "as_pattern");
      if (!caught || caught.id === child.id || !namesIn(caught.childForFieldName("alias")).has(name)) return null;
      const type = caught.namedChild(0);
      return p.type === "except_clause" && type && (type.type === "identifier" || type.type === "attribute") && isClassName(type.text) ? { type: type.text } : {};
    }
    case "case_clause": {
      const captured = new Set<string>();
      if (child.type !== "case_pattern") for (const c of p.namedChildren) if (c.type === "case_pattern") capturedNames(c, captured);
      return captured.has(name) ? {} : null;
    }
    case "try_statement": {
      const body = p.childForFieldName("body");
      return child.type === "else_clause" && body ? lastBinder(body, name) : null;
    }
    case "if_statement":
    case "elif_clause":
    case "while_statement":
      return walrus && !isField("condition") ? walrusStated(p.childForFieldName("condition"), name) : null;
    case "boolean_operator":
      return walrus && isField("right") ? walrusStated(p.childForFieldName("left"), name) : null;
    case "conditional_expression":
      return walrus && parts(p)[1]?.id !== child.id ? walrusStated(parts(p)[1] ?? null, name) : null;
  }
  return null;
}

/**
 * What the binding of `name` that reaches `site` states, where it is not the parameter `name` of the function around it; null
 * where the parameter's own value may still be the one read, and where no parameter of the name is in reach.
 */
function nearerBinding(site: Node, name: string): NearerReceiver | null {
  let fn: Node | null = site.parent;
  while (fn && fn.type !== "function_definition") fn = fn.parent;
  const names = fn ? namesOf(fn) : null;
  const stated = names?.params.get(name);
  if (!fn || !names || stated === undefined || !names.bound.has(name)) return null;
  const walrus = names.walrus.has(name);
  for (let child = site, p = site.parent; p && p.id !== fn.id; child = p, p = p.parent) {
    // A method of a class the function declares has names of its own.
    if (p.type === "class_definition") return null;
    const nearer = scopeStates(p, child, name, walrus);
    // Nothing is known of either: the call reads the same with or without the binding between them.
    if (nearer) return stated || nearer.type || nearer.from ? nearer : null;
  }
  return null;
}

/** The hook `CallExtractionHooks.nearerReceiver`. */
export function nearerReceiver(site: Node, name: string): NearerReceiver | null {
  const head = name.slice(0, name.indexOf("."));
  return /^[A-Za-z_]\w*$/.test(head) ? nearerBinding(site, head) : null;
}
