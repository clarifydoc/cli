import type { Node, Tree } from "web-tree-sitter";
import type { PathArgCall } from "../../../types/analysis.js";
import { enclosingFunctionNode, FUNCTION_NODE, paramNames, stripQuotes } from "../../shared/node-helpers.js";

/** Cheap gate: some call takes a string/template starting with `/` (or `./`, `api/`, `${BASE}/`…) as an argument. */
const PATH_ARGUMENT = /[(,]\s*(?:['"`](?:\/[\w-]|[.]?[\w-]+\/)|`\$\{[\w$.]+\}(?:\/[\w-]|[\w-]+\/))/;

/** `/tag`, `/system/status`, `api/v1/x`, `./x/y`, `${API_BASE}/x`, `${this.baseUrl}download/x` — a path, not a word. */
const PATH_SHAPED = /^(?:\/[\w-]|[.]?[\w-]+\/|\$\{[\w$.]+\}\/[\w-]|\$\{this\.[\w$]+\}[\w-]+\/)/;

/** A bare word handed as an argument (`send("players", "POST")`): a path only where the callee turns out to be a request factory. */
const BARE_WORD = /^[A-Za-z][\w-]*$/;

/** Callees whose string arguments are labels and keys, never paths: logging, translation, DOM, storage, events. */
const LABEL_CALLEE = /^(?:t|\$t|tc|i18n|translate|trans|gettext|log|info|warn|warning|error|debug|trace|print|println|emit|on|once|off|addListener|addEventListener|removeEventListener|getElementById|querySelector|querySelectorAll|getItem|setItem|removeItem|describe|it|test|expect|import|use|set|has|add|push|includes|startsWith|endsWith|indexOf|split|join|replace|test|match|dispatch|commit|get|getAttribute|setAttribute|createElement|classList|toggle|contains|require)$/i;

/** Some call takes a bare-word string as an argument. */
const BARE_ARGUMENT = /[(,]\s*['"`][A-Za-z][\w-]*['"`]\s*[,)]/;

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
    const bareOnly = !pathShaped && !LABEL_CALLEE.test(callee) && args.some((a) => a !== null && BARE_WORD.test(a) && !VERB.test(a));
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

/**
 * The URL a `const` of the enclosing function holds, as written: a template, or a `+` chain of
 * strings and templates (any other piece a `${…}` hole). Null when the function reassigns the
 * name, or its value is anything else.
 */
function localUrl(call: Node, name: string): string | null {
  let fn: Node | null = call.parent;
  while (fn && !FUNCTION_NODE.test(fn.type)) fn = fn.parent;
  if (!fn) return null;
  let value: Node | null = null;
  for (const d of fn.descendantsOfType("variable_declarator")) {
    if (!d || d.startIndex > call.startIndex || d.childForFieldName("name")?.text !== name || d.parent?.firstChild?.type !== "const") continue;
    let owner: Node | null = d.parent;
    while (owner && !FUNCTION_NODE.test(owner.type)) owner = owner.parent;
    if (owner?.id === fn.id) value = d.childForFieldName("value");
  }
  if (!value) return null;
  const pieces: Node[] = [];
  const flatten = (n: Node): void => {
    if (n.type === "binary_expression" && n.childForFieldName("operator")?.text === "+") {
      flatten(n.childForFieldName("left")!);
      flatten(n.childForFieldName("right")!);
    } else pieces.push(n);
  };
  flatten(value);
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
    const decls = fn.descendantsOfType("variable_declarator").filter((d) => d?.childForFieldName("name")?.text === id);
    if (decls.length !== 1) continue;
    const d = decls[0]!;
    let owner: Node | null = d.parent;
    while (owner && !FUNCTION_NODE.test(owner.type)) owner = owner.parent;
    if (owner?.id !== fn.id || d.startIndex > call.startIndex || d.parent?.firstChild?.type !== "const") continue;
    const values: string[] = [];
    const arms = (n: Node | null): boolean => {
      if (!n) return false;
      if (n.type === "parenthesized_expression") return arms(n.namedChild(0));
      if (n.type === "ternary_expression") return arms(n.childForFieldName("consequence")) && arms(n.childForFieldName("alternative"));
      if (n.type === "string" && !values.includes(stripQuotes(n.text))) values.push(stripQuotes(n.text));
      else if (n.type === "member_expression" && /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(n.text)) values.push(`\${${n.text}}`);
      else if (n.type !== "string") return false;
      return true;
    };
    const init = d.childForFieldName("value");
    if (init?.type === "ternary_expression" && arms(init) && values.length > 1) found.push({ hole: `\${${id}}`, values });
  }
  return found.length === 1 ? found[0]!.values.map((v) => url.split(found[0]!.hole).join(v)) : null;
}

/** The text of a `const id = "text"` (no substitutions) declared directly in `fn` before `call`, else null. */
function localString(fn: Node, call: Node, id: string): string | null {
  let found: string | null = null;
  let count = 0;
  for (const d of fn.descendantsOfType("variable_declarator")) {
    if (!d || d.childForFieldName("name")?.text !== id) continue;
    count++;
    const v = d.childForFieldName("value");
    let owner: Node | null = d.parent;
    while (owner && !FUNCTION_NODE.test(owner.type)) owner = owner.parent;
    const plain = v?.type === "string" || (v?.type === "template_string" && !v.text.includes("${"));
    if (plain && d.startIndex < call.startIndex && owner?.id === fn.id && d.parent?.firstChild?.type === "const") found = stripQuotes(v!.text);
  }
  return count === 1 ? found : null;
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
