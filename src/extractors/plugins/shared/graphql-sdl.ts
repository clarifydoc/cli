import type { ClassInfo, EntityRelation, PropertyInfo, RouteInfo, RouteParamInfo } from "../../../types/analysis.js";
import { applyRouteMeta, type GuardAttr } from "../../shared/route-metadata.js";
import { splitBracketedArgs } from "./regex-base.js";

/**
 * GraphQL SDL — the schema grammar, shared by the GraphQL plugin (schema
 * files) and any plugin whose code embeds a schema (Apollo's inline
 * `typeDefs = gql\`type Query …\``). Schema definition files (`.graphql`/`.gql`/`.graphqls`). A GraphQL API's
 * contract lives entirely in the schema, so it plays the same contract-first
 * role as OpenAPI/WSDL for the linker:
 *
 *   type User {                         → entity "User" (data-model node)
 *     id: ID!
 *     orders: [Order!]!                 → User → Order (one-to-many)
 *   }
 *   type Query {
 *     users: [User!]!                   → route POST /graphql/users  (handler: users)
 *     user(id: ID!): User               → route POST /graphql/user   (handler: user)
 *   }
 *   type Mutation {
 *     createUser(input: NewUser!): User → route POST /graphql/createUser
 *   }
 *
 * Each root Query/Mutation/Subscription field becomes a synthetic
 * `POST /graphql/<field>` `api` route whose handler is the field name — the
 * symbol-linker joins it to the same-named resolver, and frontend `gql`
 * operations (extracted in the javascript plugin as api-calls with the SAME
 * synthetic URL) join to it through the standard api↔route path match, so the
 * chain component → operation → schema field → resolver → DB is complete.
 *
 * The schema is the contract, so the route attribute layer is filled from it
 * with nothing `inferred`: field arguments → `params` (binding `body` — they
 * travel as operation variables in the POST body; the type text keeps `!`),
 * auth-style directives on the field (or its root type, inherited) → `auth`
 * (`@auth(requires: ADMIN)` / `@hasRole(role: "X")` → roles, `@isAuthenticated`
 * → policy, `@public` → anonymous), `@deprecated(…)` → a `middleware` entry as
 * written (GraphQL has no API versioning, so `deprecatedVersions` stays
 * absent). Type fields keep their raw type text (`[Order!]!`) and `!` sets
 * `isRequired`, which `request-schema.ts` reads back for a body schema.
 */

const ROOT_TYPES = new Set(["Query", "Mutation", "Subscription"]);
/** The types that every schema has without declaring them. */
export const BUILTIN_SCALARS = new Set(["ID", "String", "Int", "Float", "Boolean"]);

interface GqlArg {
  name: string;
  /** As written, wrappers included (`ID!`, `[String!]`). */
  type: string;
}

interface GqlField {
  name: string;
  /** The field's type with list/non-null wrappers stripped (`[Order!]!` → `Order`). */
  typeName: string;
  /** As written, wrappers included (`[Order!]!`). */
  rawType: string;
  isList: boolean;
  /** Outer `!` — the field is non-null. */
  isRequired: boolean;
  args: GqlArg[];
  /** Directive texts as written, minus the `@` (`auth(requires: ADMIN)`, `deprecated(reason: "x")`). */
  directives: string[];
  line: number;
}

interface GqlType {
  kind: string; // type | interface | input | enum | scalar | union
  name: string;
  fields: GqlField[];
  /** Directives on the type header itself. */
  directives: string[];
  line: number;
}

/**
 * The text with its `#` comments blanked, a space for each character, so that every line and column stays. A `#` in a
 * string (`"Kit #9"`) or a description (`"""…"""`) opens none. A `"` that no other closes ends with its line.
 */
export function blankSdlComments(text: string): string {
  if (!text.includes("#")) return text;
  let out = "";
  let from = 0;
  for (let i = 0; i < text.length; ) {
    if (text[i] === '"') {
      i = stringEnd(text, i);
    } else if (text[i] === "#") {
      const end = lineEnd(text, i);
      out += text.slice(from, i) + " ".repeat(end - i);
      from = i = end;
    } else i++;
  }
  return out + text.slice(from);
}

/** Where the line of `at` ends. */
function lineEnd(text: string, at: number): number {
  const end = text.indexOf("\n", at);
  return end < 0 ? text.length : end;
}

/** Behind the string or the description that opens at `at`. */
function stringEnd(text: string, at: number): number {
  if (text.startsWith('"""', at)) {
    for (let close = text.indexOf('"""', at + 3); close >= 0; close = text.indexOf('"""', close + 1)) {
      if (text[close - 1] !== "\\") return close + 3;
    }
    // One that nothing closes says nothing of what is behind it, up to the end.
    return text.length;
  }
  for (let i = at + 1; i < text.length && text[i] !== "\n"; i++) {
    if (text[i] === '"') return i + 1;
    if (text[i] === "\\" && text[i + 1] !== "\n") i++;
  }
  return lineEnd(text, at);
}

/** A word of the schema language: a name, a value, a string or one sign. */
interface Token {
  text: string;
  at: number;
  line: number;
}

const TOKEN = /[A-Za-z_]\w*|-?\d[\w.+-]*|"|[^\s,]/gu;
const IS_NAME = /^[A-Za-z_]/;

/** The words of a text without comments. A comma means nothing between them. */
function tokensOf(text: string): Token[] {
  const tokens: Token[] = [];
  let line = 1;
  let feed = text.indexOf("\n");
  TOKEN.lastIndex = 0;
  for (let m = TOKEN.exec(text); m; m = TOKEN.exec(text)) {
    const at = m.index;
    for (; feed >= 0 && feed < at; feed = text.indexOf("\n", feed + 1)) line++;
    if (m[0] === '"') TOKEN.lastIndex = stringEnd(text, at);
    tokens.push({ text: m[0] === '"' ? text.slice(at, TOKEN.lastIndex) : m[0], at, line });
  }
  return tokens;
}

const NAMED_TYPE_RE = /([A-Za-z_]\w*)/;

const PARSE_CACHE = new WeakMap<string[], GqlType[]>();

function parsedOf(lines: string[]): GqlType[] {
  let types = PARSE_CACHE.get(lines);
  if (!types) {
    types = parseSchema(lines);
    PARSE_CACHE.set(lines, types);
  }
  return types;
}

/** The words that declare a type. */
const TYPE_KINDS = new Set(["type", "interface", "input", "enum", "scalar", "union"]);
/** Those that begin another definition, with a name behind them. */
const OTHER_DEFINITIONS = new Set(["extend", "fragment", "query", "mutation", "subscription"]);

/**
 * The types a schema declares, read by its grammar and not by its lines: a type on one line, a brace on the line below
 * and arguments on lines of their own are all the same to it.
 */
function parseSchema(lines: string[]): GqlType[] {
  return new SchemaReader(blankSdlComments(lines.join("\n"))).types();
}

class SchemaReader {
  private readonly tokens: Token[];
  private i = 0;

  constructor(private readonly text: string) {
    this.tokens = tokensOf(text);
  }

  types(): GqlType[] {
    const types: GqlType[] = [];
    while (this.i < this.tokens.length) {
      if (this.startsType()) types.push(this.type());
      // The selection of an operation, a `schema { … }`, the arguments of a directive.
      else if (this.is("{") || this.is("(")) this.skipBrackets();
      // `fragment type on Club` declares no type.
      else this.i += this.is("fragment") ? 2 : 1;
    }
    return types;
  }

  private is(text: string, ahead = 0): boolean {
    return this.tokens[this.i + ahead]?.text === text;
  }

  private isName(ahead = 0): boolean {
    return IS_NAME.test(this.tokens[this.i + ahead]?.text ?? "");
  }

  /** `type Club`. A field or an argument named `type` has a `:` or a `(` behind it, a directive `@type` an `@` before it. */
  private startsType(): boolean {
    return TYPE_KINDS.has(this.tokens[this.i]?.text ?? "") && this.isName(1) && !this.is("@", -1);
  }

  /** Whether a definition begins here, of a type or of something else. */
  private startsDefinition(): boolean {
    if (this.is("schema")) return this.is("{", 1) || this.is("@", 1);
    if (this.is("directive")) return this.is("@", 1);
    return this.startsType() || (OTHER_DEFINITIONS.has(this.tokens[this.i]?.text ?? "") && this.isName(1));
  }

  private type(): GqlType {
    const { text: kind, line } = this.tokens[this.i]!;
    const type: GqlType = { kind, name: this.tokens[this.i + 1]!.text, fields: [], directives: [], line };
    this.i += 2;
    // `implements Named & Dated`.
    if (this.is("implements")) while ((this.isName() || this.is("&")) && !this.startsDefinition()) this.i++;
    type.directives = this.directives();
    if (kind === "scalar" || kind === "union" || !this.is("{")) return type;
    if (kind === "enum") {
      this.skipBrackets();
      return type;
    }
    this.i++;
    while (this.i < this.tokens.length && !this.is("}")) {
      // A body that nothing closes ends where the next type begins.
      if (this.startsType()) return type;
      if (this.is("{")) this.skipBrackets();
      else {
        const field = this.field();
        if (field) type.fields.push(field);
      }
    }
    this.i++;
    return type;
  }

  /** `player(id: ID!): Player @auth`; null, and one word on, where none stands. */
  private field(): GqlField | null {
    const { text: name, line } = this.tokens[this.i++]!;
    if (!IS_NAME.test(name)) return null;
    const args = this.is("(") ? this.args() : [];
    const rawType = this.typeText();
    if (!rawType) return null;
    this.skipDefault();
    const typeName = NAMED_TYPE_RE.exec(rawType)![1]!;
    return { name, typeName, rawType, isList: rawType.includes("["), isRequired: rawType.endsWith("!"), args, directives: this.directives(), line };
  }

  /** `(id: ID!, filter: UserFilter = {})` → [{ id, ID! }, { filter, UserFilter }]. */
  private args(): GqlArg[] {
    const args: GqlArg[] = [];
    this.i++;
    while (this.i < this.tokens.length && !this.is(")") && !this.is("}")) {
      const name = this.tokens[this.i++]!.text;
      const type = IS_NAME.test(name) ? this.typeText() : null;
      if (!type) continue;
      args.push({ name, type });
      this.skipDefault();
      this.directives();
    }
    if (this.is(")")) this.i++;
    return args;
  }

  /** `: [Order!]!` → `[Order!]!`; null, and no word read but the `:`, where no type stands. */
  private typeText(): string | null {
    if (!this.is(":")) return null;
    this.i++;
    let end = this.i;
    while (this.tokens[end]?.text === "[") end++;
    if (!IS_NAME.test(this.tokens[end]?.text ?? "")) return null;
    end++;
    // `club: player: Player`: the type of `club` is missing (an interpolation of a template), and `player` is a field.
    if (this.tokens[end]?.text === ":" || this.tokens[end]?.text === "(") return null;
    while (this.tokens[end]?.text === "!" || this.tokens[end]?.text === "]") end++;
    const text = this.tokens.slice(this.i, end).map((token) => token.text).join("");
    this.i = end;
    return text;
  }

  /** `= {}`, `= [LEFT]`, `= 9`. */
  private skipDefault(): void {
    if (!this.is("=")) return;
    this.i++;
    if (this.is("{") || this.is("[")) this.skipBrackets();
    else if (!this.is(")") && !this.is("}")) this.i++;
  }

  /** The directives that stand here, as they are written but for the `@` and the white space. */
  private directives(): string[] {
    const directives: string[] = [];
    while (this.is("@") && this.isName(1)) {
      let text = this.tokens[this.i + 1]!.text;
      this.i += 2;
      if (this.is("(")) {
        const from = this.tokens[this.i]!.at;
        this.skipBrackets();
        const last = this.tokens[this.i - 1]!;
        // Arguments that nothing closes are none.
        if (last.text === ")") text += this.text.slice(from, last.at + 1).replace(/\s+/g, " ");
      }
      directives.push(text);
    }
    return directives;
  }

  /** From a bracket to behind the one that closes it, whatever kinds are in it. */
  private skipBrackets(): void {
    let depth = 0;
    do {
      const { text } = this.tokens[this.i++]!;
      if (text === "{" || text === "(" || text === "[") depth++;
      else if (text === "}" || text === ")" || text === "]") depth--;
    } while (depth > 0 && this.i < this.tokens.length);
  }
}

// ─── Directives → guards ───────────────────────────────────────────────────────

/** Directive names that gate access, across the common schema-directive libraries. */
const AUTH_DIRECTIVES = new Set([
  "auth", "authorize", "authorized", "authenticated", "isAuthenticated", "requireAuth", "requiresAuth",
  "hasRole", "hasRoles", "hasPermission", "hasScope", "hasScopes", "requireRole", "requiresRole",
  "permission", "permissions", "protected", "secured", "roles", "role", "guard", "access",
]);
const ANONYMOUS_DIRECTIVES = new Set(["public", "anonymous", "skipAuth", "allowAnonymous", "noAuth"]);
const ROLE_ARGS = new Set(["requires", "role", "roles", "hasRole", "requiredRole", "requiredRoles"]);

/** `requires: ADMIN` / `roles: ["A", "B"]` / `role: "X"` → the bare names. */
function argValues(text: string): string[] {
  return [...text.matchAll(/"([^"]*)"|\b([A-Z][A-Z0-9_]*)\b/g)]
    .map((m) => m[1] ?? m[2]!)
    .filter((v) => v.length > 0);
}

/** An auth directive as a guard, or null for anything else. */
export function guardOfDirective(directive: string): GuardAttr | null {
  const m = /^([A-Za-z_]\w*)(?:\((.*)\))?$/s.exec(directive);
  if (!m) return null;
  const name = m[1]!;
  const text = `@${directive}`;
  if (ANONYMOUS_DIRECTIVES.has(name)) return { text, anonymous: true };
  if (!AUTH_DIRECTIVES.has(name)) return null;
  const args = m[2] ?? "";
  if (!args.trim()) return { text, policies: [name] };
  const roles: string[] = [];
  const policies: string[] = [];
  for (const arg of splitBracketedArgs(args)) {
    const kv = /^\s*([A-Za-z_]\w*)\s*:\s*(.*)$/s.exec(arg);
    if (!kv) continue;
    const values = argValues(kv[2]!);
    if (ROLE_ARGS.has(kv[1]!)) roles.push(...values);
    else policies.push(...values.map((v) => `${kv[1]}:${v}`));
  }
  if (roles.length === 0 && policies.length === 0) policies.push(name);
  return { text, roles, policies };
}

function guardsOf(directives: string[]): GuardAttr[] {
  const out: GuardAttr[] = [];
  for (const d of directives) {
    const g = guardOfDirective(d);
    if (g) out.push(g);
  }
  return out;
}

// ─── Routes: root-type fields → synthetic /graphql/<field> api routes ──────────

export function extractGraphqlRoutes(lines: string[]): RouteInfo[] {
  const routes: RouteInfo[] = [];
  for (const t of parsedOf(lines)) {
    if (!ROOT_TYPES.has(t.name)) continue;
    const inheritedGuards = guardsOf(t.directives);
    for (const field of t.fields) {
      const route: RouteInfo = {
        path: `/graphql/${field.name}`,
        httpMethod: "POST",
        kind: "api",
        handler: field.name,
        calls: [],
        middleware: [],
        line: field.line,
      };
      // Arguments arrive as operation variables in the POST body.
      const params: RouteParamInfo[] = field.args.map((a) => ({ name: a.name, type: a.type, binding: "body" }));
      applyRouteMeta(route, { inheritedGuards, guards: guardsOf(field.directives), params });
      // No API versioning in GraphQL: deprecation is recorded as the directive text.
      for (const d of field.directives) if (/^deprecated\b/.test(d)) route.middleware.push(`@${d}`);
      routes.push(route);
    }
  }
  return routes;
}

// ─── Entities: object/interface/input types → data-model nodes ─────────────────

function isEntityType(t: GqlType): boolean {
  return (t.kind === "type" || t.kind === "interface" || t.kind === "input") && !ROOT_TYPES.has(t.name);
}

export function extractGraphqlEntities(lines: string[]): ClassInfo[] {
  const out: ClassInfo[] = [];
  for (const t of parsedOf(lines)) {
    if (!isEntityType(t)) continue;
    const props: PropertyInfo[] = t.fields.map((f) => {
      const p: PropertyInfo = {
        name: f.name,
        type: f.rawType,
        visibility: "public",
        isStatic: false,
        isReadonly: false,
      };
      if (f.isRequired) p.isRequired = true;
      return p;
    });
    out.push({
      name: t.name,
      extends: null,
      implements: [],
      decorators: [],
      markers: ["entity", "graphql"],
      methods: [],
      properties: props,
      isExported: true,
      line: t.line,
      endLine: t.line,
    });
  }
  return out;
}

export function extractGraphqlRelations(lines: string[], classes: ClassInfo[]): EntityRelation[] {
  const known = new Set(classes.map((c) => c.name));
  const out: EntityRelation[] = [];
  for (const t of parsedOf(lines)) {
    if (!isEntityType(t)) continue;
    for (const field of t.fields) {
      // Object-typed field → relation; scalars/enums are plain columns.
      if (BUILTIN_SCALARS.has(field.typeName) || !known.has(field.typeName) || field.typeName === t.name) continue;
      out.push({
        fromEntity: t.name,
        fromField: field.name,
        toEntity: field.typeName,
        cardinality: field.isList ? "one-to-many" : "many-to-one",
        orm: "graphql",
        confidence: "EXTRACTED",
      });
    }
  }
  return out;
}

