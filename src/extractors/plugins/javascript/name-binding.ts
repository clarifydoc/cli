import type { Node } from "web-tree-sitter";
import type { CallInfo, DeclarationSpan } from "../../../types/analysis.js";
import { nameBindingFields } from "../../shared/name-binding-fields.js";
import { FUNCTION_VALUES, bindingAt, nearestBinding, patternNames, spanOf } from "./block-scope.js";
import { handlerOf, wrappedCalleeName, wrappedFunction } from "./wrapped-functions.js";

/**
 * `CallInfo.declaredAt`: where the one declaration a called name is bound to stands, stated only where the file declares a
 * function of that name elsewhere too. Line spans and wrapper shapes guess which of several namesakes a call means; the scopes
 * of the syntax tree say it. A minified bundle, whose every scope reuses the same few letters, is where it matters most.
 */

const IMPORTED: ReadonlySet<string> = new Set(["import_specifier", "import_clause", "namespace_import"]);
const DECLARATIONS = [...IMPORTED, "function_declaration", "generator_function_declaration", "class_declaration", "abstract_class_declaration", "variable_declarator", "assignment_expression", "export_specifier"];
const HOLDABLE: ReadonlySet<string> = new Set(["arrow_function", "function_expression", "generator_function", "method_definition"]);
const READ = [...DECLARATIONS, ...HOLDABLE, "import_alias"];

interface TreeNames {
  /** Per name, the declarations that may be listed as a function or class of it (node ids); an import and an export's new name (`export { lap as race }`) too. */
  declared: Map<string, Set<number>>;
  /** Per name, the assignments that give it a function written in place (`lap = function () {}`): it stands apart from the declaration. */
  assigned: Map<string, Node[]>;
  /** Per name, the assignments that load a module into it (`Card = require("card").Card`). */
  loaded: Map<string, Node[]>;
  /** `assigned` and `loaded` by the binding each writes (its node id), per name: read on the first call of the name, as a bundle has as many calls as writes. */
  writes: Map<string, Map<number, Writes>>;
  /** Per name, the functions the file holds as a member (`heldAsMember`), which the scan lists by the bare name. */
  members: Map<string, HeldMember[]>;
  /** The names an import statement binds to a value, and those a TypeScript alias does (`import lap = Club.lap`). */
  imported: Set<string>;
  aliased: Set<string>;
  /** Per name, the statements that give it anything else (`lap = Club.lap`, `({ lap } = Club)`). */
  rewritten: Map<string, Node[]>;
  /** The bindings such a statement writes, per name; whether the file copies members onto the global object; the words of a call a binding holds the result of. Read when asked. */
  rebound: Map<string, Set<number>>;
  copiesToGlobal?: boolean;
  words: Map<number, Set<string>>;
  /** What `saidOf` answered, by name and binding (its node id): a binding is asked at every call of its name. */
  said: Map<string, Said>;
}
/** The functions the statements that write a binding give it, and the module one loads into it. */
interface Writes { functions: Node[]; module: Node | null }
/** Per tree, dropped with it. */
const memos = new WeakMap<object, TreeNames>();

/** A function held as a member; `global` where its holder may be the global object, whose members a bare name reaches. `holders`: the expressions that name the holder. */
interface HeldMember { fn: Node; global: boolean; holders: Node[] }

const WRAPPERS: ReadonlySet<string> = new Set(["parenthesized_expression", "as_expression", "satisfies_expression", "non_null_expression"]);
/** `exports`, `module.exports`, or a class or namespace by its spelling (`Club`, `League.Club`): never the global object, nor a local that stands for it (`root.kickOff = …`). */
const OWN_HOLDER = /^(?:module\.)?exports$|(?:^|\.)[A-Z][\w$]*[a-z][\w$]*$/;

/**
 * The members a function written in place is held as, by name: what `exports.lap = function () {}` (also through a wrapper's
 * call, and each name of a chain) or an object literal's `lap: () => {}` / `lap() {}` gives it. None of these binds the
 * name in a scope. A literal a variable holds is left out: its members are listed by their path (`club.lap`).
 */
function heldAsMember(fn: Node): Array<[string, HeldMember]> {
  const out: Array<[string, HeldMember]> = [];
  const ofLiteral = (literal: Node | null, key: Node | null): void => {
    const name = key?.type === "property_identifier" ? key.text : key?.type === "string" ? key.text.slice(1, -1) : null;
    const held = name && literal?.type === "object" ? literalHolder(literal) : null;
    if (held) out.push([name!, { fn, ...held }]);
  };
  if (fn.type === "method_definition") {
    ofLiteral(fn.parent, fn.childForFieldName("name"));
    return out;
  }
  let node = fn;
  for (let p = fn.parent; p; node = p, p = p.parent) {
    if (WRAPPERS.has(p.type) || p.type === "arguments" || (p.type === "call_expression" && node.type === "arguments")) continue;
    if (p.type === "pair") ofLiteral(p.parent, p.childForFieldName("key"));
    if (p.type !== "assignment_expression" || p.childForFieldName("right")?.id !== node.id) break;
    const left = p.childForFieldName("left");
    const name = left?.type === "member_expression" ? left.childForFieldName("property") : null;
    const holder = left?.childForFieldName("object");
    if (name && holder) out.push([name.text, { fn, global: !OWN_HOLDER.test(holder.text), holders: [holder] }]);
  }
  return out;
}

/** What holds an object literal (or one it is nested in): null for a variable, or a function that returns it. */
function literalHolder(literal: Node): Pick<HeldMember, "global" | "holders"> | null {
  let global = false;
  const holders: Node[] = [];
  let node = literal;
  for (let p = literal.parent; p; node = p, p = p.parent) {
    // `Object.assign(window, { lap() {} })`: a value beside the literal may be the global object. A name (`Vue.component("lap", {…})`) is none.
    if (p.type === "arguments") {
      for (const a of p.namedChildren) {
        if (a.id === node.id || a.type === "string" || a.type === "comment") continue;
        global = true;
        if (a.type === "identifier" || a.type === "member_expression") holders.push(a);
      }
    } else if (p.type === "assignment_expression") return { global, holders: [...holders, p.childForFieldName("left")!] };
    else if (p.type === "export_statement" || p.type === "expression_statement") return { global, holders };
    else if (!WRAPPERS.has(p.type) && p.type !== "call_expression" && p.type !== "new_expression" && p.type !== "pair" && p.type !== "object") return null;
  }
  return null;
}

/** `import { type Lap }` and `import type { Lap }` bind no value. The list between the two is as long as the import is wide: it is not read. */
function typeOnlyImport(d: Node): boolean {
  const typed = (n: Node): boolean => n.children.some((c) => c.type === "type");
  if (d.type === "import_specifier" && typed(d)) return true;
  let statement: Node | null = d.parent;
  while (statement && statement.type !== "import_statement") statement = statement.parent;
  return !!statement && typed(statement);
}

const pushTo = <T>(map: Map<string, T[]>, name: string, value: T): void => {
  const list = map.get(name);
  if (list) list.push(value);
  else map.set(name, [value]);
};

function fileNames(node: Node): TreeNames {
  const known = memos.get(node.tree);
  if (known) return known;
  const out: TreeNames = { declared: new Map(), assigned: new Map(), loaded: new Map(), writes: new Map(), members: new Map(), imported: new Set(), aliased: new Set(), rewritten: new Map(), rebound: new Map(), words: new Map(), said: new Map() };
  memos.set(node.tree, out);
  for (const d of node.tree.rootNode.descendantsOfType(READ)) {
    if (HOLDABLE.has(d.type)) {
      for (const [name, held] of heldAsMember(d)) pushTo(out.members, name, held);
      continue;
    }
    if (d.type === "import_alias") {
      const name = d.namedChildren.find((c) => c.type === "identifier");
      if (name) out.aliased.add(name.text);
      continue;
    }
    if (d.type === "assignment_expression") {
      const left = d.childForFieldName("left");
      const right = d.childForFieldName("right");
      if (!left || !right) continue;
      if (left.type === "identifier") pushTo(FUNCTION_VALUES.has(right.type) ? out.assigned : loads(right) ? out.loaded : out.rewritten, left.text, d);
      else if (left.type === "object_pattern" || left.type === "array_pattern") {
        const names = new Set<string>();
        patternNames(left, names);
        for (const name of names) pushTo(out.rewritten, name, d);
      }
      continue;
    }
    if (d.type === "variable_declarator") {
      // A function of the file written in place, or through a call that wraps one (`useCallback(() => …)`).
      const value = d.childForFieldName("value")?.type;
      if (!value || (value !== "call_expression" && !FUNCTION_VALUES.has(value))) continue;
    }
    // An import declares its local name: `t` of `{ lap as t }`, else `lap`, and the clause's own (`import kit from …`).
    const name = IMPORTED.has(d.type) ? d.childForFieldName("alias") ?? d.childForFieldName("name") ?? d.namedChildren.find((c) => c.type === "identifier") : d.childForFieldName(d.type === "export_specifier" ? "alias" : "name");
    if (!name || (name.type !== "identifier" && name.type !== "type_identifier")) continue;
    if (IMPORTED.has(d.type) && !typeOnlyImport(d)) out.imported.add(name.text);
    const ids = out.declared.get(name.text);
    if (ids) ids.add(d.id);
    else out.declared.set(name.text, new Set([d.id]));
  }
  return out;
}

/** What the statements that write `name` give each binding of it. */
function writesOf(names: TreeNames, name: string): Map<number, Writes> {
  const known = names.writes.get(name);
  if (known) return known;
  const out = new Map<number, Writes>();
  names.writes.set(name, out);
  for (const [list, module] of [[names.assigned.get(name), false], [names.loaded.get(name), true]] as const) {
    for (const a of list ?? []) {
      const bound = bindingAt(a, name);
      if (!bound) continue;
      const to = out.get(bound.id) ?? { functions: [], module: null };
      if (module) to.module = a.childForFieldName("right");
      else to.functions.push(a);
      out.set(bound.id, to);
    }
  }
  return out;
}

/** Whether a statement gives the binding a value that is neither a function written in place nor a module's (`lap = Club.lap`): then it may be any function. */
function isRewritten(names: TreeNames, name: string, bound: Node): boolean {
  let ids = names.rebound.get(name);
  if (!ids) names.rebound.set(name, ids = new Set((names.rewritten.get(name) ?? []).flatMap((a) => bindingAt(a, name)?.id ?? [])));
  return ids.has(bound.id);
}

/** What a module loaded in place is bound through: `require("./club").Club`, `await import("./club")`, `lazy(() => import("./club"))`. */
const LOADERS: ReadonlySet<string> = new Set(["call_expression", "member_expression", "await_expression"]);
/**
 * A loader's call: by its name, any bare function a bundle names it (`_dereq_("./club")`, `e("../club")`) given a relative path, or a
 * test runner's member of the name (`jest.requireActual("./club")`, `await importOriginal()`).
 */
const LOADS = /(?:^|[^\w$.])(?:(?:require|import|_dereq_|__\w+_require__)\(|[\w$]+\(["'`]\.\.?\/)|\.(?:require|import)(?:Actual|Mock)[<(]|(?:^|[^\w$.])importOriginal[<(]/;

/** Whether a value is what a module exports: another file's function, or in a bundle one of this very file. */
function loads(value: Node | null): boolean {
  return !!value && LOADERS.has(value.type) && LOADS.test(value.text.slice(0, 200));
}

const holds = (outer: Node, inner: Node): boolean => outer.startIndex <= inner.startIndex && inner.endIndex <= outer.endIndex;

/**
 * Whether the module `value` loads is none that holds one of `members`. In a bundle the loader is a parameter of the function
 * around each module (`define(function (require, exports) {…})`), or a function of the file: another module of the file may be
 * the one it loads, so only members of the loading module itself are surely not meant.
 */
function loadsElsewhere(value: Node, members: readonly HeldMember[]): boolean {
  const loader = /([\w$]+)\(/.exec(LOADS.exec(value.text.slice(0, 200))?.[0] ?? "")?.[1];
  const bound = loader ? nearestBinding(value, loader) : undefined;
  if (bound === undefined) return true;
  if (!bound) return false;
  if (bound.type === "variable_declarator") return /\bcreateRequire\b/.test(bound.childForFieldName("value")?.text.slice(0, 200) ?? "");
  const module = bound.parent;
  if (!module || (bound.type !== "formal_parameters" && module.childForFieldName("parameter")?.id !== bound.id)) return false;
  return members.every((m) => holds(module, m.fn));
}

/**
 * Whether the call a binding holds the result of names what could lead back to a member of the file: the name itself
 * (`trace(Club.lap)`), a holder of it (`bindAll(Club)`), the module's exports or `this`.
 */
function mentionsMember(names: TreeNames, name: string, bound: Node, call: Node, members: readonly HeldMember[]): boolean {
  let words = names.words.get(bound.id);
  if (!words) names.words.set(bound.id, words = new Set(call.text.match(/[\w$]+/g)));
  return words.has(name) || words.has("exports") || words.has("this") || members.some((m) => m.holders.some((h) => h.text.match(/[\w$]+/g)?.some((w) => words.has(w))));
}

/** Whether a declarator given a call is a function of its own to the scan: one a wrapper is handed, in place or by name (`debounce(save)`). */
function isListedWrapper(bound: Node, call: Node): boolean {
  return bound.childForFieldName("name")?.type === "identifier" && !!(wrappedCalleeName(call) ?? wrappedFunction(call) ?? handlerOf(call, bound.parent?.parent?.type === "export_statement"));
}

/**
 * What a name's binding holds: `own`, surely no member of the file (a function or class written in the declaration itself, or a
 * parameter), `outside`, what another file's function hands back (`const { lap } = useClub()`, an import or a name nothing in the
 * file binds), or null where it may be a member.
 */
function heldBy(names: TreeNames, name: string, bound: Node, members: readonly HeldMember[]): "own" | "outside" | null {
  if (bound.type !== "variable_declarator") return /_declaration$|^(?:function_expression|generator_function|class|formal_parameters|identifier)$/.test(bound.type) ? "own" : null;
  const value = bound.childForFieldName("value");
  const call = value?.type === "await_expression" ? value.namedChild(0) : value;
  if (call?.type !== "call_expression") return value && FUNCTION_VALUES.has(value.type) ? "own" : null;
  if (isListedWrapper(bound, call)) return "own";
  if (mentionsMember(names, name, bound, call, members)) return null;
  if (call.childForFieldName("arguments")?.namedChildren.some((a) => FUNCTION_VALUES.has(a.type))) return "own";
  let head: Node | null = call;
  while (head && (head.type === "call_expression" || head.type === "member_expression")) head = head.childForFieldName(head.type === "call_expression" ? "function" : "object");
  const from = head?.type === "identifier" ? nearestBinding(call, head.text) : null;
  return from === undefined || (from?.type === "variable_declarator" && loads(from.childForFieldName("value"))) ? "outside" : null;
}

/**
 * Whether the site is in a statement a component's template left in the parsed text (`;(lap(1));`, `withMarkupExpressions`):
 * there a bare name reads the component's own members first.
 */
function inTemplateStatement(site: Node): boolean {
  let top = site;
  while (top.parent && top.parent.type !== "program") top = top.parent;
  return top.type === "expression_statement" && top.namedChild(0)?.type === "parenthesized_expression";
}

/**
 * The hook `CallExtractionHooks.declaredAt`: the span of the declaration (or parameter) `name` is bound to at `site`, or of
 * the one assignment that gives that binding a function. Null where the file has no other function or import of that name, no one
 * declaration binds it, it is a loaded module's, or several assignments write it.
 *
 * A function the file holds as a member (`exports.lap = function () {…}`, `export default { lap() {…} }`) is listed as `lap`, and
 * no bare `lap()` runs it: it counts as one more function of the name beside a declaration, and `"outside"` says that the
 * name is an import, a `require` or another file's result here, or that nothing in the file binds it. A binding that may hold
 * the member itself states nothing.
 */
export function declaredAt(site: Node, name: string): DeclarationSpan | "outside" | null {
  if (!/^[\w$]+$/.test(name)) return null;
  const names = fileNames(site);
  const ids = names.declared.get(name);
  const written = names.assigned.get(name);
  const members = names.members.get(name);
  if (!ids && !written && !members) return null;
  const bound = nearestBinding(site, name);
  if (bound === null) return null;
  let said: Said;
  if (bound === undefined) {
    const outside = members && (names.imported.has(name) || (!ids && boundNowhere(site, names, name, members)));
    said = { at: outside ? "outside" : null, byMember: true };
  } else {
    const key = `${bound.id} ${name}`;
    said = names.said.get(key) ?? saidOf(names, name, bound);
    names.said.set(key, said);
  }
  return said.at && said.byMember && inTemplateStatement(site) ? null : said.at;
}

/** An answer of `declaredAt`; `byMember` where only a member of the name makes it worth stating. */
interface Said { at: DeclarationSpan | "outside" | null; byMember: boolean }

/** What a call of `name` runs where the scopes bind it to `bound`. */
function saidOf(names: TreeNames, name: string, bound: Node): Said {
  const ids = names.declared.get(name);
  const members = names.members.get(name);
  const said = (at: Said["at"], byMember = true): Said => ({ at, byMember });
  const writes = writesOf(names, name).get(bound.id);
  const mine = writes?.functions ?? [];
  const others = (ids?.size ?? 0) - (ids?.has(bound.id) ? 1 : 0) + (names.assigned.get(name)?.length ?? 0) - mine.length;
  const value = bound.type === "variable_declarator" ? bound.childForFieldName("value") : null;
  const loaded = loads(value) ? value : writes?.module;
  if (loaded) {
    // Where the file declares a function of the name too, a bundle's module may be the one that exports it.
    const outside = members && mine.length === 0 && others === 0 && !isRewritten(names, name, bound) && loadsElsewhere(loaded, members);
    return said(outside ? "outside" : null);
  }
  if (mine.length > 1 || (mine.length === 1 && ids?.has(bound.id))) return said(null);
  const at = mine[0] ?? bound;
  if (others > 0) return said(spanOf(at), false);
  if (!members || isRewritten(names, name, bound)) return said(null);
  const held = mine.length === 1 ? "own" : heldBy(names, name, bound, members);
  if (held === "outside") return said("outside");
  return said(held && members.some((m) => !holds(at, m.fn)) ? spanOf(at) : null);
}

/** Whether nothing in the file gives the bare `name` a function: no alias, no assignment, and no member the global object may hold. */
function boundNowhere(site: Node, names: TreeNames, name: string, members: readonly HeldMember[]): boolean {
  if (names.aliased.has(name) || names.rewritten.has(name) || names.assigned.has(name) || names.loaded.has(name) || members.some((m) => m.global)) return false;
  // `Object.assign(global, exports)`; the members of a literal copied there say so themselves (`HeldMember.global`).
  names.copiesToGlobal ??= /\b(?:assign|extend)\((?:global|globalThis|window|self), ?[\w$]/.test(site.tree.rootNode.text);
  return !names.copiesToGlobal;
}

/** `declaredAt` as the field of a call row a reader builds itself (`mutationFn: save`, `{ save }`). */
export function declaredField(site: Node, name: string): Pick<CallInfo, "declaredAt" | "boundOutside"> {
  return nameBindingFields(declaredAt(site, name));
}
