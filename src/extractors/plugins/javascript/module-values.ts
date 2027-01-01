import type { Node, Tree } from "web-tree-sitter";
import { renderUrlExpr } from "./url-expr.js";

/** Cheap gate: a string literal containing a `/` somewhere in the file, or a name like a route path or a table of them. */
const URLISH_LITERAL = /['"`][^'"`\n]*\/|\b\w*(?:[pP]ath|[rR]oute)\s*:|\b\w*(?:[pP]aths|[rR]outes|PATHS|ROUTES|[pP]refix(?:es)?|PREFIX(?:ES)?)\s*[:=]|\benum\b/;
/**
 * A member whose value is a route path even without a `/`: one named like a path (`detailsPath: 'squad'`), or
 * any member of a table of paths, routes or prefixes (`ClubPaths.DETAIL = ':id'`, `PREFIXES.legacy = 'legacy'`)
 * — what `@Get(ClubPaths.DETAIL)` names.
 */
const PATH_MEMBER = /(?:^|\.)\w*(?:[pP]ath|[rR]oute)$|^\w*(?:[pP]aths|[rR]outes|PATHS|ROUTES|[pP]refix(?:es)?|PREFIX(?:ES)?)\./;

/** How many values are kept of a file. */
const MOST = 200;
/** How many characters may be put in the holes of the values of a file: a few lines can name each other into any size. */
const LONGEST = 1 << 25;

/**
 * URL-shaped values a module defines at its top level, keyed by name (an
 * object's members by `name.member`, three levels deep):
 *
 *     const IP = 'localhost';
 *     export const environment = { apiUrl: 'http://' + IP + ':5000/api/' };
 *       → { "environment.apiUrl": "http://localhost:5000/api/" }
 *     const PREFIX = "/api"; export const config = { PREFIX };
 *       → { "PREFIX": "/api", "config.PREFIX": "/api" }
 *
 * A service elsewhere sets `baseUrl = environment.apiUrl`; the project pass
 * that resolves `${this.baseUrl}` in a call's URL follows the import to this
 * table. Values reference each other within the file and are substituted
 * here; what stays unknown stays a `${…}` hole. Only values with a `/`, and
 * API versions (`'v1'`), are kept — an endpoint table, not every string
 * constant.
 */
export function extractModuleValues(tree: Tree, sourceText: string): Record<string, string> {
  if (!URLISH_LITERAL.test(sourceText)) return {};
  const raw = new Map<string, string>();
  // A string enum's members (`enum ReportKey { squad = 'squad' }`): what a computed key `[ReportKey.squad]` is.
  const enumValues = new Map<string, string>();
  for (const e of tree.rootNode.descendantsOfType("enum_declaration")) {
    const enumName = e?.childForFieldName("name")?.text;
    for (const m of e?.childForFieldName("body")?.namedChildren ?? []) {
      if (m.type !== "enum_assignment") continue;
      const key = m.childForFieldName("name")?.text.replace(/^['"]|['"]$/g, "");
      const value = m.childForFieldName("value");
      if (enumName && key && value?.type === "string") enumValues.set(`${enumName}.${key}`, value.text.slice(1, -1));
    }
  }

  const collect = (key: string, value: Node | null, depth: number): void => {
    let v = value;
    while (v && (v.type === "as_expression" || v.type === "satisfies_expression" || v.type === "parenthesized_expression")) {
      v = v.namedChild(0);
    }
    if (!v) return;
    if (v.type === "object") {
      if (depth >= 3) return;
      for (const member of v.namedChildren) {
        if (member.type === "pair") {
          const k = member.childForFieldName("key");
          const name = k?.type === "string" ? k.text.slice(1, -1)
            : k?.type === "computed_property_name" ? enumValues.get(k.text.slice(1, -1).trim()) ?? null
            : k?.text;
          if (name && /^[\w$]+$/.test(name)) collect(`${key}.${name}`, member.childForFieldName("value"), depth + 1);
        } else if (member.type === "shorthand_property_identifier") {
          raw.set(`${key}.${member.text}`, `\${${member.text}}`);
        }
      }
      return;
    }
    const rendered = renderUrlExpr(v);
    if (rendered !== null && rendered.length <= 300) raw.set(key, rendered);
  };

  let defaultOf: string | null = null;
  for (const stmt of tree.rootNode.namedChildren) {
    // `export default { garages: '/api/garages' }`: what `import urls from "./urls"; urls.garages` reads is `default.garages`;
    // `export default urls` hands the module's own `urls` on.
    if (stmt.type === "export_statement" && !stmt.childForFieldName("declaration")) {
      const exported = stmt.childForFieldName("value");
      if (exported?.type === "object") collect("default", exported, 0);
      else if (exported?.type === "identifier") defaultOf = exported.text;
      continue;
    }
    const decl = stmt.type === "export_statement" ? stmt.childForFieldName("declaration") : stmt;
    if (!decl || (decl.type !== "lexical_declaration" && decl.type !== "variable_declaration")) continue;
    for (const d of decl.namedChildren) {
      if (d.type !== "variable_declarator") continue;
      const name = d.childForFieldName("name");
      if (name?.type === "identifier") collect(name.text, d.childForFieldName("value"), 0);
    }
  }

  if (defaultOf) for (const [key, value] of [...raw]) if (key.startsWith(`${defaultOf}.`)) raw.set(`default${key.slice(defaultOf.length)}`, value);

  // Each value with what it names, four deep, worked out once for each depth.
  const known: Map<string, string>[] = [new Map(), new Map(), new Map(), new Map()];
  let left = LONGEST;
  const resolve = (key: string, value: string, depth: number): string => {
    if (depth > 3 || !value.includes("${")) return value;
    const before = known[depth]!.get(key);
    if (before !== undefined) return before;
    const resolved = value.replace(/\$\{([\w$.]+)\}/g, (hole, ref: string) => {
      const bound = raw.get(ref);
      if (bound === undefined) return hole;
      const text = resolve(ref, bound, depth + 1);
      if (text.length > left) return hole;
      left -= text.length;
      return text;
    });
    known[depth]!.set(key, resolved);
    return resolved;
  };
  const out: Record<string, string> = {};
  let kept = 0;
  // A string enum's members are values too, a controller prefix among them (`@Controller(RouteKey.Club)`):
  // kept whatever they look like, so core can fill a reference whose import it cannot follow. A project's one
  // `enum.ts` often holds every enum it has (hundreds of members), so the bound is per enum, not per file.
  const perEnum = new Map<string, number>();
  for (const [key, value] of enumValues) {
    const name = key.slice(0, key.indexOf("."));
    const n = perEnum.get(name) ?? 0;
    if (n >= 200 || perEnum.size > 300) continue;
    perEnum.set(name, n + 1);
    out[key] = value;
  }
  for (const [key, value] of raw) {
    if (kept >= MOST) break;
    if (Object.hasOwn(out, key)) continue;
    const resolved = resolve(key, value, 0);
    // An endpoint table: URL-shaped values, API versions (`'v1'`) that URLs splice in, and route paths a member
    // names — `''` too, an index route's (`dashboard: { path: '' }` under `/app`).
    const routePath = PATH_MEMBER.test(key) && /^[\w\-:.*]*$/.test(resolved);
    if (!resolved.includes("/") && !/^v?\d+(?:\.\d+)*$/.test(resolved) && !routePath) continue;
    out[key] = resolved;
    kept++;
  }
  return out;
}
