import type { Node, Tree } from "web-tree-sitter";
import type { PathArgCall } from "../../../types/analysis.js";
import { JS_BUILTIN_MEMBERS } from "./manifest.js";
import { enclosingFunctionNode, FUNCTION_NODE, paramNames, stripQuotes } from "../../shared/node-helpers.js";

/** Cheap gate: some call takes a string/template starting with `/` (or `./`, `api/`, `${BASE}/`…) as an argument. */
const PATH_ARGUMENT = /[(,]\s*(?:['"`](?:\/[\w-]|[.]?[\w-]+\/)|`\$\{[\w$.]+\}(?:\/[\w-]|[\w-]+\/))/;

/** `/tag`, `/system/status`, `api/v1/x`, `./x/y`, `${API_BASE}/x`, `${this.baseUrl}download/x` — a path, not a word. */
const PATH_SHAPED = /^(?:\/[\w-]|[.]?[\w-]+\/|\$\{[\w$.]+\}\/[\w-]|\$\{this\.[\w$]+\}[\w-]+\/)/;

/** A bare word handed as an argument (`send("players", "POST")`): a path only where the callee turns out to be a request factory. */
const BARE_WORD = /^[A-Za-z][\w-]*$/;

/**
 * Callees beyond the builtin members (`JS_BUILTIN_MEMBERS`) whose string arguments are labels and keys, never paths:
 * translation, DOM, storage, events, test runners. Case-sensitive (`Info`, `T` are project names).
 */
const LABEL_CALLEE = new Set([
  "t", "$t", "tc", "i18n", "translate", "trans", "gettext", "trace", "warning", "print", "println",
  "emit", "on", "once", "off", "addListener", "addEventListener", "removeEventListener",
  "getElementById", "querySelector", "querySelectorAll", "closest", "getItem", "setItem", "removeItem",
  "describe", "it", "expect", "use", "dispatch", "commit", "getAttribute", "setAttribute",
  "createElement", "toggle", "contains", "require", "import",
]);

/** Names the module itself declares or imports: the objects a bare-word helper call can be made on. */
function moduleBindings(root: Node): Set<string> {
  const names = new Set<string>();
  const addPattern = (n: Node | null): void => {
    if (!n) return;
    if (n.type === "identifier") names.add(n.text);
    else for (const c of n.descendantsOfType(["identifier", "shorthand_property_identifier_pattern"])) if (c) names.add(c.text);
  };
  for (const st of root.namedChildren) {
    const decl = st.type === "export_statement" ? (st.childForFieldName("declaration") ?? st) : st;
    if (decl.type === "import_statement") {
      // Only the project's own modules (relative, `@/`, `~/`, `#alias`): a package's functions are no project factory.
      const source = decl.childForFieldName("source")?.text.slice(1, -1) ?? "";
      if (/^(?:\.|@\/|~|#|src\/)/.test(source)) for (const c of decl.namedChildren) if (c.type === "import_clause") addPattern(c);
    } else if (decl.type === "lexical_declaration" || decl.type === "variable_declaration") {
      for (const d of decl.namedChildren) if (d.type === "variable_declarator") addPattern(d.childForFieldName("name"));
    } else if (/^(?:class|function|generator_function|abstract_class)_declaration$/.test(decl.type)) {
      addPattern(decl.childForFieldName("name"));
    }
  }
  return names;
}

/** Some call takes a bare-word string as an argument. */
const BARE_ARGUMENT = /[(,]\s*['"`][A-Za-z][\w-]*['"`]\s*[,)]/;

const BUILTIN_MEMBER = new Set(JS_BUILTIN_MEMBERS);

const VERB = /^(?:get|post|put|patch|delete|head|options)$/i;

/** A client-named method a project object may declare for itself (`signedUrlService.fetch(url)`). */
const OBJECT_METHOD = /^(?:fetch|request)$/i;

/** A receiver that is the HTTP client itself (`axios`, `this.http`, `$`), whose verbs are requests. */
const CLIENT_RECEIVER = /^(?:\$|jQuery|axios|https?|api|apiClient|client|request|ky|got|this|window|globalThis|self)$/i;

/** Clients and verbs are api-calls themselves, not factories handed a URL. */
const NOT_A_FACTORY = new Set(["fetch", "axios", "get", "post", "put", "patch", "delete", "del", "request", "ajax", "require", "import"]);

/**
 * Calls handing a path literal to a project function — the call sites of a
 * request FACTORY. A real app's redux layer declares ~130 endpoints this way:
 *
 *     export const fetchStatus = createFetchHandler('system.status', '/system/status');
 *
 * where `createFetchHandler(section, url)` builds its request from `url`. The
 * factory's own api-call carries `${url}`; core substitutes each call site's
 * literal into it (`expandRequestFactories`). Only bare-identifier and member
 * callees with at least one path-shaped literal argument are recorded.
 */
export function extractPathArgCalls(tree: Tree, sourceText: string): PathArgCall[] {
  const urlObjects = moduleUrlObjects(tree.rootNode);
  if (!PATH_ARGUMENT.test(sourceText) && !BARE_ARGUMENT.test(sourceText) && !FORWARD_GATE.test(sourceText) && urlObjects.size === 0) return [];
  const out: PathArgCall[] = [];
  let bindings: Set<string> | null = null;
  for (const call of tree.rootNode.descendantsOfType("call_expression")) {
    if (!call) continue;
    const fn = call.childForFieldName("function");
    const callee =
      fn?.type === "identifier" ? fn.text : fn?.type === "member_expression" ? fn.childForFieldName("property")?.text : null;
    // `fetch(…)`, `axios.get(…)`, `http.post(…)` are requests themselves; a service's own
    // `signedUrlService.fetch(url)` is that object's method, handed a URL (never a verb: `router.post` routes).
    const object = fn?.type === "member_expression" ? fn.childForFieldName("object") : null;
    const ownMethod = !!callee && OBJECT_METHOD.test(callee) && object?.type === "identifier" && !CLIENT_RECEIVER.test(object.text);
    if (!callee || (NOT_A_FACTORY.has(callee.toLowerCase()) && !ownMethod)) continue;
    const argNodes = call.childForFieldName("arguments")?.namedChildren.filter((a) => a.type !== "comment") ?? [];
    // A URL parameter of the enclosing function handed on (`_fetch("POST", url)` inside
    // `_post(url)`) is a hole the wrapper's own call sites fill.
    const forwarded = urlParamsOf(call);
    // A local URL the caller built (`const url = `${this.baseUrl}download/${kind}` + `?id=${id}``) is handed as written.
    const args = argNodes.map((a) =>
      literalArg(a) ?? (a.type === "identifier" ? (forwarded.has(a.text) ? `\${${a.text}}` : localUrl(call, a.text)) : urlMember(a, urlObjects)),
    );
    const pathShaped = args.some((a) => a !== null && (PATH_SHAPED.test(a) || /^\$\{[\w$]+(?:\.[\w$]+)?\}$/.test(a)));
    // A bare word (`send("players", "POST")`) makes a site only for a callee that is no label function; core
    // expands it against a request factory of that name and adds nothing for any other callee.
    const bareOnly = !pathShaped && args.some((a) => a !== null && BARE_WORD.test(a) && !VERB.test(a)) && bareCallee(fn!, object, callee, (bindings ??= moduleBindings(tree.rootNode)));
    if (!pathShaped && !bareOnly) continue;
    // `` `…/download/${endpoint}` `` where `const endpoint = a ? Kind.Club : 'player'`: one URL per value, the site's own choice.
    const argAlternatives = args.map((a, i) => (argNodes[i]?.type === "identifier" && a ? choiceUrls(call, a) : undefined));
    argAlternatives.forEach((alts, i) => {
      if (alts) args[i] = alts[0]!;
    });
    // `send(url, { method: "POST", … })`: the verb the site's options state — or a verb handed positionally (`_fetch("POST", url)`).
    const options = argNodes.find((a) => a.type === "object");
    const positional = args.find((a) => a !== null && VERB.test(a));
    const method = (options ? methodOf(options) : null) ?? (positional ? positional.toUpperCase() : null);
    out.push({ callee, args, ...(argAlternatives.some((x) => x) ? { argAlternatives: argAlternatives.map((x) => x?.slice(1) ?? null) } : {}), line: call.startPosition.row + 1, ...(method ? { method } : {}), ...(ownMethod ? { receiver: object!.text } : {}), ...(bareOnly ? { bare: true as const } : {}) });
  }
  return out;
}

/**
 * A bare-word site only for a function, or a method of `this` or of an object, that the module declares or imports from the project (not a label
 * function, not a builtin member): `el.closest("x")` and `map.get("k")` hand a word, not a path.
 */
function bareCallee(fn: Node, object: Node | null, callee: string, bindings: ReadonlySet<string>): boolean {
  if (LABEL_CALLEE.has(callee) || BUILTIN_MEMBER.has(callee)) return false;
  if (fn.type === "identifier") return bindings.has(callee);
  return object?.type === "this" || (object?.type === "identifier" && bindings.has(object.text));
}

/**
 * Module objects of URLs (`const routes = { clubImport: `${prefix}/clubs/import` }`): object → the keys
 * whose value is a path. A call handed `routes.clubImport` is handed that URL.
 */
function moduleUrlObjects(root: Node): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const st of root.namedChildren) {
    const decl = st.type === "export_statement" ? st.namedChildren.find((c) => c.type === "lexical_declaration") : st;
    if (decl?.type !== "lexical_declaration") continue;
    for (const d of decl.namedChildren) {
      const value = d.type === "variable_declarator" ? d.childForFieldName("value") : null;
      const name = d.childForFieldName("name");
      if (value?.type !== "object" || name?.type !== "identifier") continue;
      const keys = new Set<string>();
      for (const pair of value.namedChildren) {
        const v = pair.type === "pair" ? pair.childForFieldName("value") : null;
        if (v && (v.type === "string" || v.type === "template_string") && PATH_SHAPED.test(v.text.slice(1))) keys.add(pair.childForFieldName("key")!.text);
      }
      if (keys.size > 0) out.set(name.text, keys);
    }
  }
  return out;
}

/** `routes.clubImport` of such an object, as the hole the pass reading module values resolves once a wrapper's row is expanded. */
function urlMember(node: Node, objects: ReadonlyMap<string, ReadonlySet<string>>): string | null {
  if (node.type !== "member_expression") return null;
  const object = node.childForFieldName("object");
  const key = node.childForFieldName("property")?.text;
  return object?.type === "identifier" && key && objects.get(object.text)?.has(key) ? `\${${node.text}}` : null;
}

/** Some function hands a URL-named parameter or local on to another call. */
const FORWARD_GATE = /\b(?:url|uri|path|endpoint|route|href|\w+(?:Url|Uri|Path))\b\s*[,)]/;
const URL_PARAM = /^(?:url|uri|path|endpoint|route|href|\w+(?:Url|Uri|Path|Endpoint))$/;

/** The URL-named parameters of the function a call sits in. */
function urlParamsOf(call: Node): Set<string> {
  const fn = enclosingFunctionNode(call);
  return new Set(fn ? paramNames(fn).filter((name) => URL_PARAM.test(name)) : []);
}

/** Per tree, by function node id: a bundle's wrapper is asked for by every call in it. */
const OWN_CONSTS = new WeakMap<Tree, Map<number, Map<string, Node[]>>>();

/** The `const` declarators of `fn` itself (not of a function inside it) by name, in source order. */
function ownConsts(fn: Node): Map<string, Node[]> {
  const read = OWN_CONSTS.get(fn.tree) ?? new Map<number, Map<string, Node[]>>();
  OWN_CONSTS.set(fn.tree, read);
  const hit = read.get(fn.id);
  if (hit) return hit;
  const out = new Map<string, Node[]>();
  for (const d of fn.descendantsOfType("variable_declarator")) {
    if (d?.parent?.firstChild?.type !== "const") continue;
    const name = d.childForFieldName("name")?.text;
    if (name === undefined) continue;
    let owner: Node | null = d.parent;
    while (owner && !FUNCTION_NODE.test(owner.type)) owner = owner.parent;
    if (owner?.id !== fn.id) continue;
    const list = out.get(name);
    if (list) list.push(d);
    else out.set(name, [d]);
  }
  read.set(fn.id, out);
  return out;
}

/** Per tree, by function node id. */
const SOLE_DECLARATORS = new WeakMap<Tree, Map<number, Map<string, Node | null>>>();

/** The one declarator of a name in `fn` and the functions inside it; null when none or several declare it. */
function soleDeclarator(fn: Node, name: string): Node | null {
  const read = SOLE_DECLARATORS.get(fn.tree) ?? new Map<number, Map<string, Node | null>>();
  SOLE_DECLARATORS.set(fn.tree, read);
  let byName = read.get(fn.id);
  if (!byName) {
    read.set(fn.id, (byName = new Map()));
    for (const d of fn.descendantsOfType("variable_declarator")) {
      const declared = d.childForFieldName("name")?.text;
      if (declared !== undefined) byName.set(declared, byName.has(declared) ? null : d);
    }
  }
  return byName.get(name) ?? null;
}

/**
 * The URL a `const` of the enclosing function holds, as written: a template, or a `+` chain of
 * strings and templates (any other piece a `${…}` hole). Null when the function reassigns the
 * name, or its value is anything else.
 */
function localUrl(call: Node, name: string): string | null {
  let fn: Node | null = call.parent;
  while (fn && !FUNCTION_NODE.test(fn.type)) fn = fn.parent;
  if (!fn) return null;
  const value = ownConsts(fn).get(name)?.filter((d) => d.startIndex <= call.startIndex).at(-1)?.childForFieldName("value");
  if (!value) return null;
  const pieces: Node[] = [];
  for (const open = [value]; open.length > 0; ) {
    const n = open.pop()!;
    if (n.type === "binary_expression" && n.childForFieldName("operator")?.text === "+") open.push(n.childForFieldName("right")!, n.childForFieldName("left")!);
    else pieces.push(n);
  }
  if (!pieces.some((p) => p.type === "string" || p.type === "template_string")) return null;
  const url = pieces.map((p) => literalArg(p) ?? `\${${p.text.replace(/\s+/g, " ")}}`).join("");
  // A hole naming a plain string `const` of the same function (`const kind = "club"`) is that string.
  return url.replace(/\$\{([A-Za-z_$][\w$]*)\}/g, (hole, id: string) => localString(fn!, call, id) ?? hole);
}

/**
 * A URL whose one hole is a `const` of the same function set by a ternary over strings and member reads
 * (`const kind = a ? Kind.Club : "player"`): the URL for each value, the member read left as a `${Kind.Club}` hole.
 * Only the path's holes count (a query string never picks a route); null for a hole that is anything else, or when several qualify.
 */
function choiceUrls(call: Node, url: string): string[] | null {
  let fn: Node | null = call.parent;
  while (fn && !FUNCTION_NODE.test(fn.type)) fn = fn.parent;
  if (!fn) return null;
  const found: Array<{ hole: string; values: string[] }> = [];
  for (const id of new Set([...url.split("?")[0]!.matchAll(/\$\{([A-Za-z_$][\w$]*)\}/g)].map((m) => m[1]!))) {
    const d = soleDeclarator(fn, id);
    if (!d) continue;
    let owner: Node | null = d.parent;
    while (owner && !FUNCTION_NODE.test(owner.type)) owner = owner.parent;
    if (owner?.id !== fn.id || d.startIndex > call.startIndex || d.parent?.firstChild?.type !== "const") continue;
    const values: string[] = [];
    const known = new Set<string>();
    const add = (value: string): void => {
      known.add(value);
      values.push(value);
    };
    const arms = (choice: Node): boolean => {
      for (const open: (Node | null)[] = [choice]; open.length > 0; ) {
        const n = open.pop();
        if (!n) return false;
        if (n.type === "parenthesized_expression") open.push(n.namedChild(0));
        else if (n.type === "ternary_expression") open.push(n.childForFieldName("alternative"), n.childForFieldName("consequence"));
        else if (n.type === "string") {
          if (!known.has(stripQuotes(n.text))) add(stripQuotes(n.text));
        } else if (n.type === "member_expression" && /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(n.text)) add(`\${${n.text}}`);
        else return false;
      }
      return true;
    };
    const init = d.childForFieldName("value");
    if (init?.type === "ternary_expression" && arms(init) && values.length > 1) found.push({ hole: `\${${id}}`, values });
  }
  return found.length === 1 ? found[0]!.values.map((v) => url.split(found[0]!.hole).join(v)) : null;
}

/** The text of a `const id = "text"` (no substitutions) declared directly in `fn` before `call`, else null. */
function localString(fn: Node, call: Node, id: string): string | null {
  const d = soleDeclarator(fn, id);
  const v = d?.childForFieldName("value");
  if (!d || !v || (v.type !== "string" && (v.type !== "template_string" || v.text.includes("${")))) return null;
  let owner: Node | null = d.parent;
  while (owner && !FUNCTION_NODE.test(owner.type)) owner = owner.parent;
  return d.startIndex < call.startIndex && owner?.id === fn.id && d.parent?.firstChild?.type === "const" ? stripQuotes(v.text) : null;
}

/** A string, or a template as written (its substitutions kept as `${…}` holes); anything else null. */
function literalArg(node: Node): string | null {
  if (node.type === "string" || node.type === "template_string") return stripQuotes(node.text);
  return null;
}

/** The literal `method` an options object states, upper-cased. */
function methodOf(obj: Node): string | null {
  for (const pair of obj.namedChildren) {
    if (pair.type !== "pair" || stripQuotes(pair.childForFieldName("key")?.text ?? "") !== "method") continue;
    const v = pair.childForFieldName("value");
    const verb = v?.type === "string" ? stripQuotes(v.text) : null;
    return verb && VERB.test(verb) ? verb.toUpperCase() : null;
  }
  return null;
}
