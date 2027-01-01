/**
 * MQTT topics: a topic argument that is a constant of the file (declared once) reads as its value (a template keeps
 * its `${…}` holes and fills ones the file's constants name); a name a project module exports (a JS import) is a row
 * with `target: null` + `targetRef` that core's module-value pass fills; a lowercase variable or parameter names no
 * topic. Module values are reported as `FileAnalysis.moduleValues`/`stringConstants` (module-values.ts,
 * string-constants.ts). `DataSourceInfo.column` (0-based UTF-16 code units, a JS string index) is stated from the
 * node's `startPosition.column`.
 */

import { convexDbAccess, convexReference } from "./convex-data.js";
import { argumentNodes } from "./call-verb.js";
import { VUE_MACROS } from "./vue-macros.js";
import { namesConvex } from "./routes/convex.js";
import { classifyVerbCall } from "./routes/verb-call.js";
import { HTTP_RECEIVER_RE, SERVER_ROUTER_OBJECTS } from "./routes/verb-shapes.js";
import { DYNAMO_FILE_RE, dynamoAccess } from "./dynamodb.js";
import { responseReadsOf, type BodyStyle } from "./response-reads.js";
import { expectedResponseFieldsOf } from "./expected-response.js";
import { resolveRtkHooks } from "./rtk-query.js";
import { resolveKubbClientCalls } from "./kubb.js";
import type { Node, Tree } from "web-tree-sitter";
import type { Confidence, DataSourceInfo, CallInfo, FileAnalysis, JsonSchemaNode, Language } from "../../../types/analysis.js";
import { DataSourceExtractor, type ProjectApiCall } from "../../data-sources/base.js";
import type { ProjectContext } from "../../../types/project.js";
import { resolveUrlBuilders } from "./url-builders.js";
import { dropCollectionLookups } from "./collection-lookups.js";
import { confirmImportedClients } from "./imported-clients.js";
import { extractCalls } from "../../shared/call-graph.js";
import { codeText, enclosingFunctionNode, literalString as sharedLiteralString, stripQuotes, unwrapExpression } from "../../shared/node-helpers.js";
import { escapeRegex } from "../shared/path-utils.js";
import { foldValue, toAppRelativeUrl } from "../../shared/value-resolver.js";
import { astToValueExpr, buildScope, unparenthesized } from "./value-capture.js";
import { npmPackages } from "./packages.js";
import { extractGqlOperationCalls } from "../shared/graphql-operations.js";
import { GENERATED_CLIENT_MARKER, generatedClientCall } from "./generated-clients.js";
import { joinedTableRows, tableFrom } from "../shared/sql-string-sources.js";
import { sqlVerbAccess } from "../shared/db-access.js";
import { filterOrigins } from "./arg-origins.js";
import { DAPR_TOPIC_RE, daprRow } from "../shared/dapr-pubsub.js";
import { awaitedCall } from "./node-utils.js";
import { wholeText } from "../../../core/cut-text.js";
import { ownValue } from "../../shared/own-value.js";
import { unionMembers } from "./type-aliases.js";
import { SKIP, walkNamedNodes } from "../../shared/tree-walk.js";

/** How many URL arguments are followed, one from the other. */
const MOST_FOLLOWED = 200;

/** How many stored values of signals are read for one URL: signals set from each other have a way for each order of them. */
const MOST_STORED = 4096;

/** A resolved api-call URL: the app-relative path plus recovered provenance. */
interface ResolvedUrl {
  url: string;
  /** The other values the URL can take (a local set by a ternary or in each branch of an `if`). */
  alternatives?: string[];
  /** The alternatives are values one condition picks between (any may be the request), not a helper's branches. */
  choice?: boolean;
  baseEnv?: string;
  confidence: Confidence;
}

const SIMPLE_ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", "0": "\0" };

/** What an escape sequence of a template's literal piece stands for; null when it is no plain one. */
function decodeEscape(raw: string): string | null {
  const body = raw.slice(1);
  if (body === "\n" || body === "\r\n") return ""; // a line continuation
  if (Object.hasOwn(SIMPLE_ESCAPES, body)) return ownValue(SIMPLE_ESCAPES, body)!;
  const hex = /^(?:u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|u\{([0-9a-fA-F]{1,6})\})$/.exec(body);
  if (hex) {
    const code = parseInt((hex[1] ?? hex[2] ?? hex[3])!, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : null;
  }
  return /^[^0-9a-zA-Z\r\n]$/.test(body) ? body : null; // `\\`, `\``, `\$`, `\/`
}

/**
 * A template literal rebuilt from its parts, for writing it into another call: escapes in the literal
 * pieces decoded, whitespace collapsed only inside the `${…}` holes. A hole that is itself a template
 * (or a string) is spliced in place — `` `/api/${`clubs/${id}`}` `` becomes `` `/api/clubs/${id}` `` —
 * so the outer holes stay readable. Null when a decoded literal piece holds a newline, a backtick or
 * `${` (it could not be written back as one template).
 *
 * A template literal nested inside a `${}` hole (`` `/api/${`clubs/${id}`}` ``) is spliced into the outer URL
 * (`resolveTemplateUrl`, `rebuiltTemplate`, `renderUrlExpr`), so the outer holes stay readable for the route join; a
 * same-named decoy path is not that call's target.
 */
function rebuiltTemplate(template: Node, depth = 0): string | null {
  if (depth > 4) return null;
  let out = "`";
  // The literal text since the last hole: checked whole, so `\$` beside a `{id}` fragment is no hole.
  let literal = "";
  const flush = (): boolean => {
    if (/[\n`]|\$\{/.test(literal)) return false;
    out += literal;
    literal = "";
    return true;
  };
  for (const part of template.children) {
    if (part.type === "`") continue;
    if (part.type === "template_substitution") {
      const expr = part.namedChild(0);
      if (expr?.type === "template_string") {
        const nested = rebuiltTemplate(expr, depth + 1);
        if (nested === null || !flush()) return null;
        out += nested.slice(1, -1);
        continue;
      }
      if (expr?.type === "string") {
        const text = stripQuotes(expr.text);
        if (/[\n`]|\$\{/.test(text) || !flush()) return null;
        literal += text;
        continue;
      }
      const inner = part.text.slice(2, -1);
      if (inner.includes("`") || !flush()) return null;
      out += `\${${inner.replace(/\s+/g, " ").trim()}}`;
    } else {
      const text = part.type === "escape_sequence" ? decodeEscape(part.text) : part.text;
      if (text === null) return null;
      literal += text;
    }
  }
  return flush() ? `${out}\`` : null;
}

/** `(this.constructor as any)`, `(this.constructor as unknown as typeof Club)`, `(<any>this.constructor)`: `this.constructor`. */
const CAST_CONSTRUCTOR = /\(\s*(?:<[^<>()]*>\s*)?this\s*\.\s*constructor(?:\s+(?:as|satisfies)\s[^()]*|\s*)\)/g;
function uncastConstructor(target: string): string {
  return target.replace(CAST_CONSTRUCTOR, "this.constructor");
}

const MEMBER_HOLE = /^\$\{[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+\}$/;

/** Named HTTP clients — trusted as API calls without a URL-shape check. */
const HTTP_ROOTS = new Set(["fetch", "axios", "http", "request", "ajax", "needle", "got"]);

/**
 * HTTP "verb" methods. These collide with non-HTTP APIs (`Map.get`,
 * `URLSearchParams.get`, `array.includes`), so a verb call is only an API call
 * when its argument is URL-shaped — see `looksLikeUrl`.
 *
 * `del` is here because `delete` is a reserved word: superagent, koa-route and
 * several wrappers spell the DELETE verb `del`, and a client that wraps them
 * (`const requests = { del: url => superagent.del(...) }`) inherits the name.
 * Leaving it out silently dropped every DELETE call in a codebase — hand-labelling
 * found exactly that on a demo app's frontend, where `get`/`post`/`put`
 * all resolved and all four DELETEs went missing.
 */
const HTTP_VERBS = new Set(["get", "post", "put", "patch", "delete", "del"]);
/** `import { API } from "aws-amplify"` (or `@aws-amplify/api`): Amplify's REST client, `API.get(apiName, path)`. */
const AMPLIFY_API_IMPORT = /\bimport\s*\{[^}]*\bAPI\b[^}]*\}\s*from\s*["'](?:aws-amplify|@aws-amplify\/api)["']/;

/** React hook patterns that indicate data sources */
const STATE_HOOKS = new Set([
  "useState", "useReducer", "useRef", "useMemo",
  "useCallback", "useDeferredValue", "useTransition",
  "useSyncExternalStore",
]);

const CONTEXT_HOOKS = new Set(["useContext"]);

const STORE_HOOKS = new Set([
  "useSelector", "useStore", "useDispatch",
  "useRecoilValue", "useAtom",
  "useQuery", "useSWR", "useSWRImmutable", "useInfiniteQuery", "useMutation",
  // Pinia / Vuex
  "defineStore", "storeToRefs",
]);

/** Vue Composition API reactive sources */
const VUE_COMPOSITION_SOURCES = new Set([
  "ref", "reactive", "computed", "shallowRef",
  "shallowReactive", "readonly", "toRef", "toRefs", "customRef",
]);

/** Vue Composition API watchers */
const VUE_WATCHERS = new Set([
  "watch", "watchEffect", "watchPostEffect", "watchSyncEffect",
]);

/** Vue Composition API lifecycle hooks */
const VUE_LIFECYCLE = new Set([
  "onMounted", "onUpdated", "onUnmounted",
  "onBeforeMount", "onBeforeUpdate", "onBeforeUnmount",
  "onErrorCaptured", "onActivated", "onDeactivated", "onServerPrefetch",
]);

/**
 * Generic ORM root identifiers — a call whose chain starts with one of these is
 * a DB op regardless of the leaf method (`db.prepare("sql").all()`,
 * `prisma.user.findMany()`). Model classes (`Product`, `User`) are recognised
 * generically by {@link isModelLikeRoot}, not hardcoded here.
 */
const ORM_ROOTS = new Set(["prisma", "db", "client"]);

/** An HTTP client's configuration or a query cache's API: `interceptors`, `setConfig`, `getQueryData`, `invalidateQueries`, … */
const CLIENT_API_SEGMENT = /^(?:interceptors|setConfig|getConfig|getQueryData|getQueriesData|setQueryData|setQueriesData|invalidateQueries|removeQueries|cancelQueries|prefetchQuery|fetchQuery|ensureQueryData|refetchQueries|resetQueries|getQueryCache|getMutationCache)$/;

/** The packages the plugin's catalog files as ORMs or database drivers: importing one is ORM evidence. */
const ORM_PACKAGES = new Set(npmPackages.filter((r) => r.category === "orm" || r.category === "database").flatMap((r) => r.names ?? []));

/** `@scope/pkg/sub` → `@scope/pkg`, `drizzle-orm/pg-core` → `drizzle-orm`. */
function packageOf(source: string): string {
  const segs = source.split("/");
  return source.startsWith("@") ? segs.slice(0, 2).join("/") : segs[0]!;
}

/** What a file's imports tell the ORM-evidence gate, read once from its text. */
interface ImportEvidence {
  /** It imports an ORM or database driver. */
  orm: boolean;
  /** Every name an import or `require` binds. */
  names: Set<string>;
  /** Capitalized names imported from a `models/` path or declared as a model class: local models. */
  models: Set<string>;
  /** Names imported from the project's own modules (`./http`, `@/api`), never a package. */
  projectNames: Set<string>;
}

/** A module specifier naming the project's own code: relative, or a conventional source alias. */
const PROJECT_SPECIFIER = /^(?:\.{1,2}\/|[@~#]\/|src\/)/;

function importEvidence(src: string): ImportEvidence {
  const evidence: ImportEvidence = { orm: false, names: new Set(), models: new Set(), projectNames: new Set() };
  const bind = (list: string, source: string, separator: RegExp): void => {
    if (ORM_PACKAGES.has(packageOf(source))) evidence.orm = true;
    const fromModels = /\bmodels?\b/.test(source);
    const fromProject = PROJECT_SPECIFIER.test(source);
    for (const part of list.replace(/[{}]|\*\s+as\s+/g, ",").split(",")) {
      const name = part.trim().split(separator).pop()?.trim();
      if (!name || !/^[A-Za-z_$][\w$]*$/.test(name)) continue;
      evidence.names.add(name);
      if (fromProject) evidence.projectNames.add(name);
      if (fromModels && /^[A-Z]/.test(name)) evidence.models.add(name);
    }
  };
  for (const m of src.matchAll(/\bimport\s+(?:type\s+)?([^'";]*?)\s+from\s+['"]([^'"]+)['"]/g)) bind(m[1]!, m[2]!, /\s+as\s+/);
  for (const m of src.matchAll(/(?:const|let|var)\s+(\{[^}]*\}|[A-Za-z_$][\w$]*)\s*=\s*require\(\s*['"]([^'"]+)['"]/g)) bind(m[1]!, m[2]!, /:/);
  for (const m of src.matchAll(/\bclass\s+([A-Z]\w*)\s+extends\s+(?:Model|BaseEntity|Entity)\b/g)) evidence.models.add(m[1]!);
  for (const m of src.matchAll(/\b(?:const|let|var)\s+([A-Z]\w*)\s*=\s*(?:mongoose\.)?model\s*\(/g)) evidence.models.add(m[1]!);
  return evidence;
}

/** A segment that names a database handle: `ctx.knex`, `this.orm`. */
const ORM_HANDLE_SEGMENT = /^(?:db|knex|sequelize|mongoose|drizzle|kysely|orm)$/;

/**
 * ORM evidence in a receiver chain itself: a trusted root (`prisma`, `db`, a
 * `*Repository`), or a repository/model/handle-shaped segment before the verb
 * (`ctx.prisma.user`, `this.userRepo`, `ctx.knex`).
 */
function chainHasOrmEvidence(parts: readonly string[]): boolean {
  if (ORM_ROOTS.has(parts[0]!) || /Repository$/.test(parts[0]!)) return true;
  return parts.slice(0, -1).some((seg) => ORM_ROOTS.has(seg) || ORM_SEGMENT_RE.test(seg) || ORM_HANDLE_SEGMENT.test(seg));
}

/**
 * Driver methods that take raw SQL as their first argument: node-postgres and
 * mysql2 (`query`, `execute`), better-sqlite3 / sqlite (`prepare`, `exec`,
 * `run`, `all`, `get`), pg-promise (`any`, `one`, `oneOrNone`, `many`,
 * `none`, `manyOrNone`), Knex/Sequelize/Prisma escapes (`raw`, `$queryRaw…`),
 * postgres.js (`sql.unsafe`).
 * The verb alone proves nothing (`Map.get`, `router.all`); the SQL literal it
 * is handed does.
 */
const RAW_SQL_VERBS = new Set([
  "query", "execute", "exec", "prepare", "run", "all", "get",
  "any", "one", "oneOrNone", "many", "manyOrNone", "none",
  "raw", "unsafe", "$queryRaw", "$queryRawUnsafe", "$executeRaw", "$executeRawUnsafe",
]);

/** The literal must OPEN with a statement — `tableFrom` alone would read "Select a file from the list". */
const SQL_OPENER = /^\s*\(?\s*(?:SELECT|INSERT|UPDATE|DELETE|WITH|REPLACE|MERGE|TRUNCATE)\b/i;

/**
 * The table and access of raw SQL handed to a driver call, or null. A template
 * literal's substitutions become `?` (only the SQL around them matters).
 * `sql` is the statement, for the tables it reads beside its own.
 */
function rawSqlAccess(firstArg: Node | null): { table: string; access?: "read" | "write"; sql: string } | null {
  if (!firstArg || (firstArg.type !== "string" && firstArg.type !== "template_string")) return null;
  const text = stripQuotes(firstArg.type === "template_string" ? firstArg.text.replace(/\$\{[^}]*\}/g, "?") : firstArg.text);
  if (!SQL_OPENER.test(text)) return null;
  const found = tableFrom(text);
  if (!found) return null;
  const table = found.table.split(".").pop()!;
  const access = sqlVerbAccess(found.verb);
  return { table, ...(access ? { access } : {}), sql: text };
}

/**
 * Packages whose `sql` template tag (or a client a factory of theirs builds)
 * sends the template to the database: postgres.js (`const sql = postgres(url)`),
 * `@vercel/postgres`, `@neondatabase/serverless` (`const sql = neon(url)`),
 * slonik, and drizzle-orm / kysely's `sql` (handed to `db.execute` or `.execute(db)`).
 */
const SQL_TAG_PACKAGES = new Set(["postgres", "@vercel/postgres", "@neondatabase/serverless", "slonik", "drizzle-orm", "kysely"]);

/** Tag leaves that are SQL whatever imported them: `sql`…``, Prisma's `$queryRaw`…`` / `$executeRaw`…``. */
const SQL_TAG_LEAVES = new Set(["sql", "SQL", "$queryRaw", "$executeRaw"]);

/** Members of a `sql` tag that are themselves tags: slonik `sql.unsafe`…``, `sql.type(Club)`…``, `sql.typeAlias("id")`…``. */
const SQL_TAG_MEMBERS = new Set(["unsafe", "type", "typeAlias"]);

/**
 * The names a file binds to a SQL template tag: everything it imports from a
 * {@link SQL_TAG_PACKAGES} package, and every local a call of one builds
 * (`const db = postgres(url)`, `const sql = neon(process.env.URL)`).
 */
function sqlTagNames(src: string): Set<string> {
  const names = new Set<string>();
  const bind = (list: string, separator: RegExp): void => {
    for (const part of list.replace(/[{}]|\*\s+as\s+/g, ",").split(",")) {
      const name = part.trim().split(separator).pop()?.trim();
      if (name && /^[A-Za-z_$][\w$]*$/.test(name) && name !== "type") names.add(name);
    }
  };
  for (const m of src.matchAll(/\bimport\s+([^'";]*?)\s+from\s+['"]([^'"]+)['"]/g)) if (SQL_TAG_PACKAGES.has(m[2]!)) bind(m[1]!, /\s+as\s+/);
  for (const m of src.matchAll(/(?:const|let|var)\s+(\{[^}]*\}|[A-Za-z_$][\w$]*)\s*=\s*require\(\s*['"]([^'"]+)['"]/g)) if (SQL_TAG_PACKAGES.has(m[2]!)) bind(m[1]!, /:/);
  if (names.size === 0) return names;
  for (const m of src.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=\s*(?:await\s+)?([A-Za-z_$][\w$]*)\s*\(/g)) {
    if (names.has(m[2]!)) names.add(m[1]!);
  }
  return names;
}

/**
 * The tag of a tagged template, as written without its type arguments and
 * with a configuring call peeled off (`sql.type(Club)` → `sql.type`), or null
 * when it is not a name or member chain. tree-sitter-typescript reads a
 * generic tag (`sql<{ id: string }[]>`…``) as `instantiation_expression`
 * under a `non_null_expression` with a MISSING `!`, an awaited one with the
 * `await` inside.
 */
function templateTag(fn: Node | null): Node | null {
  let tag = fn;
  for (let guard = 0; tag && guard < 6; guard++) {
    if (tag.type === "non_null_expression" || tag.type === "parenthesized_expression") tag = tag.namedChild(0);
    else if (tag.type === "instantiation_expression") tag = tag.namedChild(0);
    else if (tag.type === "await_expression") tag = tag.namedChild(tag.namedChildCount - 1);
    else if (tag.type === "call_expression") tag = tag.childForFieldName("function");
    else break;
  }
  return tag && (tag.type === "identifier" || tag.type === "member_expression") ? tag : null;
}

/** Is this tag one that sends its template to the database (see {@link SQL_TAG_PACKAGES})? */
function isSqlTag(tag: Node, tagNames: () => Set<string>): boolean {
  const parts = tag.text.replace(/\s+/g, "").split(".");
  const leaf = parts[parts.length - 1]!;
  if (SQL_TAG_LEAVES.has(leaf)) return true;
  const root = parts[0]!;
  if (parts.length === 1) return tagNames().has(root);
  // `sql.unsafe`…``, `db.unsafe`…`` (postgres.js), `sql.type(Club)`…`` (slonik).
  return parts.length === 2 && SQL_TAG_MEMBERS.has(leaf) && (root === "sql" || tagNames().has(root));
}

/**
 * The SQL of a tagged template a SQL tag sends to the database — the tag
 * (`sql`, `prisma.$queryRaw`) and the template — or null. Two shapes:
 * a call whose arguments ARE the template (`sql`select …``), and
 * tree-sitter-typescript's misparse of a tag with simple type arguments,
 * `sql<Club>`select …`` read as `(sql < Club) > `select …``.
 */
function taggedSqlTemplate(node: Node, tagNames: () => Set<string>): { tag: Node; template: Node } | null {
  if (node.type === "call_expression") {
    const template = node.childForFieldName("arguments");
    if (template?.type !== "template_string") return null;
    const tag = templateTag(node.childForFieldName("function"));
    return tag && isSqlTag(tag, tagNames) ? { tag, template } : null;
  }
  if (node.type === "binary_expression") {
    const template = node.childForFieldName("right");
    if (template?.type !== "template_string" || node.childForFieldName("operator")?.text !== ">") return null;
    const left = node.childForFieldName("left");
    if (left?.type !== "binary_expression" || left.childForFieldName("operator")?.text !== "<") return null;
    const typeArg = left.childForFieldName("right");
    if (!typeArg || !/^(?:identifier|member_expression)$/.test(typeArg.type)) return null;
    const tag = templateTag(left.childForFieldName("left"));
    return tag && isSqlTag(tag, tagNames) ? { tag, template } : null;
  }
  return null;
}

/** Kysely query-builder clause verbs whose first argument names the table. */
const KYSELY_TABLE_VERBS = new Set(["selectFrom", "insertInto", "updateTable", "deleteFrom", "replaceInto", "mergeInto"]);

/** ORM method names that are unambiguously database operations. */
const ORM_METHODS = new Set([
  // Prisma
  "findUnique", "findFirst", "findMany", "create", "createMany",
  "update", "updateMany", "upsert", "delete", "deleteMany", "count", "aggregate", "groupBy",
  // TypeORM / Sequelize / Mongoose
  "findOne", "findAll", "findByPk", "findOrCreate", "save", "remove", "destroy",
  "bulkCreate", "bulkUpdate", "bulkDelete",
  // Mongoose finder/mutator family — these collide with no JS builtin or Array
  // method, so they're unambiguous DB ops on any receiver (`Model.findById(id)`,
  // `Model.findByIdAndUpdate(...)`, `Model.countDocuments()`).
  "findById", "findByIdAndUpdate", "findByIdAndDelete", "findByIdAndRemove",
  "findOneAndUpdate", "findOneAndDelete", "findOneAndRemove", "findOneAndReplace",
  "updateOne", "deleteOne", "replaceOne", "insertMany", "bulkWrite",
  "countDocuments", "estimatedDocumentCount", "distinct",
  // AdonisJS Lucid's statics, named for no other API (`Club.findOrFail(id)`, `Club.updateOrCreate(…)`).
  "findOrFail", "findByOrFail", "firstOrFail", "findManyBy", "firstOrCreate", "updateOrCreate", "fetchOrCreateMany", "updateOrCreateMany",
  // Drizzle's `get`/`all`/`values`/`execute`/`returning` are NOT here: they
  // collide with Map.get / Array-ish leaves on arbitrary receivers (phantom
  // `this.__data__.get` "entities" from lodash internals). On a trusted ORM
  // root (`db`, `prisma`, `*Repository`) ANY leaf already classifies as DB via
  // the trustedRoot fallthrough in isOrmCall, so real Drizzle chains still count.
  // Knex / query builder — bare `join` is dropped too (Array.prototype.join).
  "insert", "del", "where", "leftJoin", "rightJoin",
]);

/**
 * ORM methods that MUTATE (a subset of {@link ORM_METHODS}). Used to tag a
 * database data source's read/write nature so the dataflow-lite reach pass can
 * answer "which endpoints reach a DB write". The verb knowledge lives here in
 * the plugin, never in core. A leaf not in either set stays unclassified (the
 * reach pass keeps it as the coarse `db` effect).
 */
const ORM_WRITE_METHODS = new Set([
  "create", "createMany", "update", "updateMany", "upsert",
  "delete", "deleteMany", "save", "remove", "destroy",
  "bulkCreate", "bulkUpdate", "bulkDelete",
  "findByIdAndUpdate", "findByIdAndDelete", "findByIdAndRemove",
  "findOneAndUpdate", "findOneAndDelete", "findOneAndRemove", "findOneAndReplace",
  "updateOne", "deleteOne", "replaceOne", "insertMany", "bulkWrite",
  "insert", "del",
  "firstOrCreate", "updateOrCreate", "fetchOrCreateMany", "updateOrCreateMany",
]);

/** What a loaded or constructed ORM document does to its own row (`club.save()`, `club.deleteOne()`). */
const DOCUMENT_WRITES = new Set(["save", "remove", "deleteOne", "updateOne", "destroy"]);

/** Model queries that hand back a document of that model. */
const DOCUMENT_LOADS = /^(?:findById|findOne|findByPk|findOrCreate|create|findOneAndUpdate|findByIdAndUpdate|build)$/;

/**
 * The model a local holds, by its declaration in the enclosing function: `new Club({…})`,
 * `await Club.findById(id)` / `Club.findOne({…})`. Null when the declaration says nothing.
 */
function localDocumentModel(node: Node, name: string): string | null {
  let scope: Node | null = node.parent;
  while (scope && !/^(?:function_declaration|function_expression|arrow_function|method_definition|program)$/.test(scope.type)) scope = scope.parent;
  if (!scope) return null;
  const decl = firstDeclaratorsBelow(scope).get(name);
  if (!decl) return null;
  let value = decl.childForFieldName("value");
  if (value?.type === "await_expression") value = value.namedChild(0);
  if (value?.type === "new_expression") {
    const ctor = value.childForFieldName("constructor");
    return ctor?.type === "identifier" && /^[A-Z]/.test(ctor.text) ? ctor.text : null;
  }
  const fn = value?.type === "call_expression" ? value.childForFieldName("function") : null;
  // `Club.findById(id).populate("owner")`: the load is the chain's first call.
  let call: Node | null | undefined = fn;
  while (call?.type === "member_expression" && call.childForFieldName("object")?.type === "call_expression") call = call.childForFieldName("object")!.childForFieldName("function");
  if (call?.type === "member_expression") {
    const obj = call.childForFieldName("object");
    const prop = call.childForFieldName("property")?.text ?? "";
    if (obj?.type === "identifier" && /^[A-Z]/.test(obj.text) && DOCUMENT_LOADS.test(prop)) return obj.text;
  }
  return null;
}

const declaratorsBelow = new WeakMap<Node["tree"], Map<number, ReadonlyMap<string, Node>>>();

/** The first declarator of each name anywhere in a function or the file, read once. */
function firstDeclaratorsBelow(scope: Node): ReadonlyMap<string, Node> {
  let read = declaratorsBelow.get(scope.tree);
  if (!read) declaratorsBelow.set(scope.tree, (read = new Map()));
  const hit = read.get(scope.id);
  if (hit) return hit;
  const out = new Map<string, Node>();
  for (const decl of scope.descendantsOfType("variable_declarator")) {
    const name = decl?.childForFieldName("name")?.text;
    if (decl && name !== undefined && !out.has(name)) out.set(name, decl);
  }
  read.set(scope.id, out);
  return out;
}

/** Classify a DB op's leaf method as read/write when known; undefined otherwise. */
function ormAccessKind(leaf: string): "read" | "write" | undefined {
  if (ORM_WRITE_METHODS.has(leaf)) return "write";
  if (ORM_METHODS.has(leaf)) return "read";
  // Lucid's `Club.all()` / `Club.findBy('name', x)`: a read, on a model-like receiver only (see isOrmCall).
  if (leaf === "all" || leaf === "findBy") return "read";
  return undefined;
}

// ─── Message queues (amqplib + kafkajs) ─────────────────────────────────────
// `sendToQueue` exists only on an amqplib channel, so the name alone is
// trusted. `publish`/`consume` are common words — they need a channel-shaped
// receiver. kafkajs verbs (`send`/`subscribe`) are gated on producer/consumer
// receivers plus the `{ topic }` descriptor shape.

/** Immediate receiver that reads like an AMQP channel (`ch`, `channel`, `this.channel`). */
const MQ_CHANNEL_RECEIVER_RE = /^ch$|channel/i;
const MQ_PRODUCER_RECEIVER_RE = /producer/i;
const MQ_CONSUMER_RECEIVER_RE = /consumer/i;

// ─── Job queues (BullMQ / Bull) and Socket.IO events ───────────────────────
// Both are gated on the file importing the library. A BullMQ `add` is a
// publish only on a receiver the file binds to a queue (`new Queue("emails")`,
// NestJS `@InjectQueue("audio") private audio: Queue`), which also names the
// queue; Socket.IO `emit`/`on` only on a socket-shaped receiver, and never for
// the library's own lifecycle events.

const BULL_IMPORT_RE = /(?:from\s*|require\(\s*)['"](?:bullmq|bull|@nestjs\/bullmq|@nestjs\/bull)['"]/;
const SOCKET_IO_IMPORT_RE = /(?:from\s*|require\(\s*)['"]socket\.io(?:-client)?['"]/;
const SOCKET_RECEIVER_RE = /socket|^io$|^client$|^server$|^nsp$|namespace/i;
/**
 * The `phoenix` client: `socket.channel("match:1")` joins a Phoenix channel,
 * whose `push("new_goal", …)` sends the event its server module's
 * `handle_in("new_goal", …)` handles, and whose `on("goal_scored", …)` hears
 * what the server pushes or broadcasts — channels named by event, as
 * Socket.IO's are. A receiver is a channel when the file binds it from
 * `.channel(…)` or it is named like one.
 */
const PHOENIX_IMPORT_RE = /(?:from\s*|require\(\s*)['"]phoenix['"]/;
const PHOENIX_CHANNEL_RECEIVER_RE = /channel$|^chan$/i;
const SOCKET_IO_RESERVED = new Set([
  "connect", "connection", "connect_error", "disconnect", "disconnecting", "error", "reconnect",
  "reconnect_attempt", "reconnect_error", "reconnect_failed", "reconnecting", "ping", "pong", "newListener", "removeListener",
]);

/** An RTK Query API slice: the file builds one, and the base its `fetchBaseQuery` names. */
function rtkEvidence(src: string): { slice: boolean; base: string } {
  const slice = /\bcreateApi\s*\(|\.injectEndpoints\s*\(/.test(src);
  const base = slice ? /fetchBaseQuery\s*\(\s*\{[^}]*?\bbaseUrl\s*:\s*['"`]([^'"`$]*)['"`]/.exec(src)?.[1] ?? "" : "";
  return { slice, base };
}

/** A string or template an options object states for a key (`{ path: `/clubs/${id}` }`), as written; null when absent. */
function optionString(obj: Node, key: RegExp): string | null {
  for (const pair of obj.namedChildren) {
    if (pair.type !== "pair" || !key.test(stripQuotes(pair.childForFieldName("key")?.text ?? ""))) continue;
    const v = pair.childForFieldName("value");
    return v && (v.type === "string" || v.type === "template_string") ? stripQuotes(v.text) : null;
  }
  return null;
}

/** The name `{ refetch }` / `{ refetch: reload }` binds in a destructured query result. */
function refetchBinding(pattern: Node): Node | null {
  for (const p of pattern.namedChildren) {
    if (p.type === "shorthand_property_identifier_pattern" && p.text === "refetch") return p;
    if (p.type === "pair_pattern" && p.childForFieldName("key")?.text === "refetch") {
      const v = p.childForFieldName("value");
      return v?.type === "identifier" ? v : null;
    }
  }
  return null;
}

/** What a function returns: its expression body, or the value of every `return` in its block (nested functions left out). */
function returnedValues(fn: Node): Node[] {
  const body = fn.childForFieldName("body");
  if (!body) return [];
  if (body.type !== "statement_block") {
    const value = body.type === "parenthesized_expression" ? body.namedChild(0) : body;
    return value ? [value] : [];
  }
  const out: Node[] = [];
  walkNamedNodes(body, (n) => {
    if (FUNCTION_SCOPES.has(n.type)) return SKIP;
    if (n.type !== "return_statement") return;
    const v = n.namedChild(0);
    if (v) out.push(v.type === "parenthesized_expression" ? v.namedChild(0) ?? v : v);
    return SKIP;
  });
  return out;
}

/** How this client's response body is handed to the caller (response-reads.ts). */
function bodyStyleOf(fnName: string): BodyStyle {
  return /^(?:fetch|ky)$/i.test(fnName) ? "json" : /^(?:\$fetch|ofetch)$/.test(fnName) ? "direct" : "data";
}

/** The fields the caller reads off this call's response (response-reads.ts), by how its client hands the body over. */
function readsFor(node: Node, fnName: string): { responseReads?: string[] } {
  const reads = responseReadsOf(node, bodyStyleOf(fnName));
  return reads ? { responseReads: reads } : {};
}

/** Required closed members of the response type the call states (`get<ClubDto>`, typed `json()` local). */
function expectedFor(node: Node, fnName: string): { expectedResponseFields?: string[] } {
  const fields = expectedResponseFieldsOf(node, bodyStyleOf(fnName));
  return fields ? { expectedResponseFields: fields } : {};
}

/** A tRPC client call's verb → the HTTP method its link sends (subscriptions go over a socket). */
const TRPC_CLIENT_VERBS = new Map<string, string>([
  ...["query", "useQuery", "useSuspenseQuery", "useInfiniteQuery", "useSuspenseInfiniteQuery", "queryOptions", "infiniteQueryOptions",
    "fetch", "prefetch", "fetchInfinite", "prefetchInfinite", "ensureData"].map((v) => [v, "GET"] as const),
  ...["mutate", "mutateAsync", "useMutation", "mutationOptions"].map((v) => [v, "POST"] as const),
]);

interface MqEvidence {
  /** Queue name by the receiver holding it; null when the file does not import Bull/BullMQ. */
  bullQueues: Map<string, string> | null;
  socketIo: boolean;
  /**
   * Receivers holding a Phoenix channel, each with the topic it was joined on
   * (`match:*` for `` `match:${id}` ``; null when bound twice or not literal);
   * null when the file does not import `phoenix`.
   */
  phoenixChannels: Map<string, string | null> | null;
  /** The file imports NestJS's event emitter (`@nestjs/event-emitter`). */
  nestEvents: boolean;
  /** The file imports the Dapr SDK (`@dapr/dapr`). */
  dapr: boolean;
  /** Receivers the file creates as an in-process emitter (`new EventEmitter()`, `mitt()`), or `this` in a class extending one. */
  emitters: Set<string>;
  /** The file imports a Redis client (`redis`, `ioredis`). */
  redis: boolean;
  /** The file imports an MQTT client (`mqtt`, `async-mqtt`). */
  mqtt: boolean;
}

/**
 * The emitter receivers a file creates: `const bus = new EventEmitter()`,
 * `export const events = mitt()`, and `this` in a class that extends
 * EventEmitter. A name read elsewhere (`import { bus } from "./events"`)
 * counts when it reads like one (`bus`, `emitter`, `eventBus`, `events`).
 */
function emitterReceivers(src: string): Set<string> {
  const out = new Set<string>();
  for (const m of src.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:new\s+(?:\w+\.)?EventEmitter\d*\b|mitt\s*\()/g)) out.add(m[1]!);
  if (/\bclass\s+\w+\s+extends\s+(?:\w+\.)?EventEmitter\b/.test(src)) out.add("this");
  return out;
}
/** A receiver name that reads like an in-process event bus. */
export const EMITTER_NAME_RE = /^(?:bus|emitter|events|eventBus|eventEmitter|eventHub|eventManager|hub|pubsub)$|EventBus$|Emitter$|EventManager$/;
/** Receivers whose `on`/`emit` are never a message channel: the process, HTTP objects, streams, the DOM. */
const NOT_A_CHANNEL_RE = /^(?:process|req|request|res|response|stream|readable|writable|window|document|el|element|\$|server|app|child|proc|ws|wss|db|knex|vm|emit)$/;
/** AWS SDK v3 commands that put a message on a queue or topic, or take one off. */
const AWS_SEND_COMMANDS = new Map<string, { kind: "queue-publish" | "queue-consume"; key: string; name: string }>([
  ["SendMessageCommand", { kind: "queue-publish", key: "QueueUrl", name: "SQS: send" }],
  ["SendMessageBatchCommand", { kind: "queue-publish", key: "QueueUrl", name: "SQS: send" }],
  ["ReceiveMessageCommand", { kind: "queue-consume", key: "QueueUrl", name: "SQS: receive" }],
  ["PublishCommand", { kind: "queue-publish", key: "TopicArn", name: "SNS: publish" }],
  ["PublishBatchCommand", { kind: "queue-publish", key: "TopicArn", name: "SNS: publish" }],
]);
/** SDK v2 methods, the same operations. */
const AWS_V2_METHODS = new Map<string, { kind: "queue-publish" | "queue-consume"; key: string; name: string }>([
  ["sendMessage", { kind: "queue-publish", key: "QueueUrl", name: "SQS: send" }],
  ["sendMessageBatch", { kind: "queue-publish", key: "QueueUrl", name: "SQS: send" }],
  ["receiveMessage", { kind: "queue-consume", key: "QueueUrl", name: "SQS: receive" }],
]);
/**
 * A queue or topic named by its URL, ARN or the variable holding it: the URL's
 * last segment (`…/123/orders` → `orders`), the ARN's (`arn:…:orders-topic`),
 * an env var's name (`process.env.ORDERS_QUEUE_URL`), or an identifier.
 */
function queueTarget(node: Node | null): string | null {
  if (!node) return null;
  const lit = literalString(node);
  if (lit) return lit.split(/[/:]/).filter(Boolean).pop() ?? lit;
  const env = /^process\.env\.([A-Za-z_][\w]*)$|^process\.env\[['"]([^'"]+)['"]\]$/.exec(node.text);
  if (env) return env[1] ?? env[2]!;
  return node.type === "identifier" || node.type === "member_expression" ? node.text.split(".").pop()! : null;
}

/** An MQTT topic: its text, or (when a project module defines it) the name the project pass resolves. */
interface MqttTopic {
  target: string | null;
  ref?: string;
}

function mqEvidence(src: string): MqEvidence {
  let bullQueues: Map<string, string> | null = null;
  if (BULL_IMPORT_RE.test(src)) {
    bullQueues = new Map();
    for (const m of src.matchAll(/(?:^|[\s,;({])(?:this\.)?([A-Za-z_$][\w$]*)\s*(?:[?!]?:\s*[\w$.<>]+\s*)?=\s*(?:new\s+)?(?:Queue|Bull)\s*(?:<[^>]*>)?\s*\(\s*['"`]([^'"`]+)['"`]/g)) {
      bullQueues.set(m[1]!, m[2]!);
    }
    for (const m of src.matchAll(/@InjectQueue\(\s*['"`]([^'"`]+)['"`]\s*\)\s*(?:(?:private|protected|public|readonly)\s+)*([A-Za-z_$][\w$]*)/g)) {
      bullQueues.set(m[2]!, m[1]!);
    }
  }
  return {
    bullQueues,
    socketIo: SOCKET_IO_IMPORT_RE.test(src),
    phoenixChannels: PHOENIX_IMPORT_RE.test(src) ? phoenixChannelBindings(src) : null,
    nestEvents: /['"]@nestjs\/event-emitter['"]/.test(src),
    emitters: emitterReceivers(src),
    redis: /(?:from\s*|require\(\s*)['"](?:redis|ioredis|@redis\/client)['"]/.test(src),
    mqtt: /(?:from\s*|require\(\s*)['"](?:mqtt|async-mqtt|precompiled-mqtt)['"]/.test(src),
    dapr: /(?:from\s*|require\(\s*)['"]@dapr\/dapr['"]/.test(src),
  };
}

/** `const channel = socket.channel(<topic>, …)`: each receiver bound to a channel, with its topic pattern. */
function phoenixChannelBindings(src: string): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (const m of src.matchAll(/(?:^|[\s,;({])(?:this\.)?([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*(?:this\.)?[\w$.]*\.channel\s*\(\s*([^,)\n]*)/g)) {
    const topic = phoenixTopicPattern(m[2]!);
    out.set(m[1]!, out.has(m[1]!) && out.get(m[1]!) !== topic ? null : topic);
  }
  return out;
}

/** A topic as written → `lobby`, or `match:*` for `` `match:${id}` `` / `"match:" + id`; null otherwise. */
export function phoenixTopicPattern(written: string): string | null {
  const w = written.trim();
  let m = /^(['"`])([^'"`$\\]*)\1$/.exec(w);
  if (m) return m[2]!;
  m = /^`([^`$\\]+)\$\{[^}]*\}`$/.exec(w) ?? /^(?:'([^'\\]+)'|"([^"\\]+)")\s*\+\s*[\w$.]+$/.exec(w);
  if (!m) return null;
  return `${m[1] ?? m[2]}*`;
}

export class JavaScriptDataSourceExtractor extends DataSourceExtractor {
  readonly languages: Language[] = ["typescript", "javascript"];

  /**
   * A row with its URL's `(this.constructor as any).BASE` read as `this.constructor.BASE`: the cast
   * is TypeScript's own syntax, and core reads the uncast spelling as the class's static.
   */
  protected override ds(info: Parameters<DataSourceExtractor["ds"]>[0]): DataSourceInfo {
    const row = super.ds(info);
    if (row.target?.includes("this.constructor")) row.target = uncastConstructor(row.target);
    if (row.targetAlternatives?.some((t) => t.includes("this.constructor"))) row.targetAlternatives = row.targetAlternatives.map(uncastConstructor);
    return row;
  }

  /** The literal topics a client subscribes to in this file (`client.subscribe('a/+')`, `client.subscribe(['a', 'b'])`). */
  private subscribedTopics(client: string): MqttTopic[] {
    const out: MqttTopic[] = [];
    const re = new RegExp(String.raw`(?<![\w$])${escapeRegex(client)}\s*\.\s*subscribe\s*\(\s*(\[[^\]]*\]|(['"\x60])[^'"\x60]*\2|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)`, "g");
    for (const m of this.sourceText.matchAll(re)) {
      // Each element of a list: a quoted literal, a constant the file declares or one a project module exports.
      for (const t of m[1]!.replace(/^\[|\]$/g, "").split(",")) {
        const el = t.trim();
        const quoted = /^(['"\x60])([^'"\x60]*)\1$/.exec(el);
        const topic: MqttTopic | null = quoted ? { target: quoted[2]! } : this.namedTopic(el);
        if (topic && !out.some((o) => o.target === topic.target && o.ref === topic.ref)) out.push(topic);
      }
    }
    return out;
  }

  /**
   * A name as an MQTT topic: this file's constant, else a name a project module exports or a
   * `Class.member` of this file (the project pass reads its value from the declaring class).
   */
  private namedTopic(ref: string): MqttTopic | null {
    const value = this.constantString(ref);
    if (value) return { target: value };
    if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(ref)) return null;
    const head = ref.split(".")[0]!;
    const imported = (this.imports ??= importEvidence(this.sourceText)).projectNames.has(head);
    // Two classes of one file may share a field name (`ClubTopics.TOPIC` / `LeagueTopics.TOPIC`): keep the
    // declaring class in `targetRef` so core's class index tells them apart — never a bare leaf guess.
    const classMember = ref.includes(".") && /^[A-Z]/.test(head);
    return imported || classMember ? { target: null, ref } : null;
  }

  /**
   * The string a name the file declares once stands for: `const TOPIC = 'league/scores'`, a
   * template that keeps its `${…}` holes, or a key of a `const TOPICS = { score: 'league/scores' }`
   * object (`TOPICS.score`). Null when the name is declared twice, assigned something else or not a
   * plain literal / template.
   */
  private constantString(ref: string): string | null {
    const [head, key] = ref.split(".") as [string, string | undefined];
    if (!/^[A-Za-z_$][\w$]*$/.test(head) || (key !== undefined && !/^[A-Za-z_$][\w$]*$/.test(key))) return null;
    const decl = new RegExp(String.raw`(?<![\w$.])(?:const|let|var)\s+${escapeRegex(head)}\s*(?::[^=;]+)?=\s*([^;\n]*)`, "g");
    const found = [...this.sourceText.matchAll(decl)];
    if (found.length !== 1 || new RegExp(String.raw`(?<![\w$.])${escapeRegex(head)}\s*=[^=]`).test(this.sourceText.replace(decl, ""))) return null;
    if (!/(?<![\w$.])const\s/.test(found[0]![0])) return null;
    const init = found[0]![1]!.trim();
    if (key === undefined) return this.topicLiteralText(init);
    const body = new RegExp(String.raw`${escapeRegex(head)}\s*(?::[^=;]+)?=\s*\{([^}]*)\}`).exec(this.sourceText)?.[1];
    if (!body) return null;
    const quoted = new RegExp(String.raw`(?:^|[,{\s])${escapeRegex(key)}\s*:\s*(['"])([^'"$]*)\1`).exec(body)?.[2];
    if (quoted !== undefined) return quoted;
    return new RegExp(String.raw`(?:^|[,{\s])${escapeRegex(key)}\s*:\s*\`([^\`]*)\``).exec(body)?.[1] ?? null;
  }

  /** A quoted topic string, or a template that keeps its `${…}` holes (`league/${clubId}/score`). */
  private topicLiteralText(init: string): string | null {
    const plain = /^(['"])([^'"$]*)\1(?:\s+as\s+const)?[,;]?$/.exec(init);
    if (plain) return plain[2]!;
    return /^`([^`]*)`(?:\s+as\s+const)?[,;]?$/.exec(init)?.[1] ?? null;
  }

  /**
   * An MQTT topic argument: a literal (a template keeps `${…}` holes, filling ones this file's
   * constants name), a constant the file declares, a `Class.member`, or an imported name.
   */
  private mqttTopic(node: Node | null): MqttTopic | null {
    const n = unwrapExpression(node);
    if (n?.type === "template_string") {
      let out = "";
      for (const part of n.children) {
        if (part.type === "`") continue;
        if (part.type === "template_substitution") {
          const inner = part.namedChild(0);
          const hit = inner?.type === "identifier" ? this.constantString(inner.text) : null;
          out += hit ?? part.text;
        } else {
          out += part.text;
        }
      }
      return out.length > 0 ? { target: out } : null;
    }
    const lit = literalString(node);
    if (lit) return { target: lit };
    return node && (node.type === "identifier" || node.type === "member_expression") && !declaredParamInScope(node.text.split(".")[0]!, node) ? this.namedTopic(node.text) : null;
  }

  /**
   * URL-builder helper calls in api-call targets
   * (`axios.get(requestUri('teamtalk','v4'))` → `/api/v4/institution/{}/teamtalk`):
   * a call funneled through a project URL helper gets the concrete path the
   * cross-tier linker can join.
   */
  override resolveProject(calls: ProjectApiCall[], analyses: FileAnalysis[], ctx: ProjectContext): number {
    // A lookup in a collection another function returned is no request (collection-lookups.ts).
    dropCollectionLookups(calls, ctx);
    // A verb on an imported binding is a request only when its module builds an HTTP client instance (imported-clients.ts).
    confirmImportedClients(calls, ctx);
    // Calls of Kubb-generated clients (kubb.ts) are added first: the module they name is not on disk.
    return resolveKubbClientCalls(calls, analyses, ctx) + resolveRtkHooks(calls, analyses, ctx) + resolveUrlBuilders(calls, analyses, ctx);
  }

  /**
   * File-local map of `const X = '…url…'` bindings so a `fetch(X)` /
   * `` fetch(`${X}?q=…`) `` can recover the endpoint URL. Real Vue/React data
   * layers hoist endpoints into module consts — frequently
   * `import.meta.env.VITE_X ?? '/site/cui_checkout_json'` — and call `fetch` with
   * the identifier, so without this the api-call carried no URL and never joined
   * to a backend route.
   *
   * Built LAZILY (a whole-tree walk) the first time a URL argument is actually a
   * bare identifier or template — the overwhelmingly common string-literal
   * `fetch('/x')` and the many files with no fetch at all never pay for it.
   * `null` = not yet built; reset after each `extract()` (the extractor is a
   * per-worker singleton run sequentially), so it never leaks across files.
   */
  private root: Node | null = null;
  private urlBindings: UrlBindings | null = null;
  /** File source, kept for the one-time gql-operation scan (see {@link scanGql}). */
  private sourceText = "";
  private gqlScanned = false;
  /** The file is an openapi-generator client (see generated-clients.ts). */
  private generatedClient = false;
  /** What the file's imports say about ORM use, read on first need (most files never ask). */
  private imports: ImportEvidence | null = null;
  /** What the file's imports say about job queues and Socket.IO, read on first need. */
  private mq: MqEvidence | null = null;
  /** The file names tRPC (its client import), so `x.y.useQuery()` chains are procedure calls. */
  private trpcClient: boolean | null = null;
  /** The file names Convex (its server module, generated API or client package). */
  private convexFile: boolean | null = null;
  private dynamoFile: boolean | null = null;

  /**
   * A table call on a receiver imported from a project module (`import db from "./lib/store"; db.put({ TableName })`):
   * the file never names the SDK, its wrapper does. Only the receiver's origin opens the gate; the request
   * must still state a `TableName` (`dynamoAccess`), so a namesake `put` states nothing.
   */
  private viaProjectWrapper(node: Node): boolean {
    if (node.type !== "call_expression") return false;
    const fn = node.childForFieldName("function");
    const head = fn?.type === "member_expression" ? fn.childForFieldName("object") : null;
    return head?.type === "identifier" && (this.imports ??= importEvidence(this.sourceText)).projectNames.has(head.text);
  }
  /** Names the file's Kysely queries give their common table expressions. */
  private kyselyCtes: Set<string> | null = null;
  /** Names the file binds to a SQL template tag (see `sqlTagNames`), read on first need. */
  private sqlTags: Set<string> | null = null;
  /** RTK Query: whether the file defines an API slice, and the slice's `fetchBaseQuery` base. */
  private rtk: { slice: boolean; base: string } | null = null;
  /** RTK Query triggers a generated hook hands back (`const [remove] = useDeleteGameMutation()`), with the scope that declares them. */
  private rtkTriggers: Map<string, { hook: string; endpoint: string; start: number; end: number }> | null = null;

  /**
   * RTK Query. In an API slice (`createApi` / `injectEndpoints`), each
   * `build.query({ query: … })` / `build.mutation(…)` endpoint is an api-call
   * at the slice's base URL plus the path its `query` returns (a string, or
   * `{ url, method }`), tagged with the endpoint's name. Elsewhere, a generated
   * hook (`useGetPostsQuery`, `useLazyGetPostsQuery`, `useAddPostMutation`) or
   * `api.endpoints.getPosts.initiate()` is a call to that endpoint, whose
   * method and URL the project pass fills from the slice the hook is imported
   * from (`resolveRtkHooks`).
   */
  /** The object is what an RTK Query endpoint's `query` returns. */
  private inRtkQuery(node: Node): boolean {
    if (!(this.rtk ??= rtkEvidence(this.sourceText)).slice) return false;
    let n: Node | null = node.parent;
    for (let i = 0; n && i < 6; i++, n = n.parent) {
      if ((n.type === "pair" || n.type === "method_definition") && (n.childForFieldName("key") ?? n.childForFieldName("name"))?.text === "query") return true;
    }
    return false;
  }

  /**
   * `httpResource(() => `/api/clubs/${id()}`)`, `httpResource<Club[]>(() => "/api/clubs")`,
   * `httpResource({ url, method: "POST" })`, `httpResource(() => ({ url, method }))`, `httpResource.text(…)`:
   * the request is the URL the function (or options object) returns — a GET unless a method is stated. Only
   * where the file imports `httpResource` from `@angular/common/http`.
   *
   * An Angular `httpResource(() => url)` / `httpResource({ url, method })` /
   * `httpResource.text|json|blob|arrayBuffer(…)` is an api-call at that URL (GET unless a method is stated), only in
   * a file importing it from `@angular/common/http` (any local name: `import { httpResource as hr }`). A `method`
   * there, in a `fetch(url, { method })` init or in a request descriptor may be a `const` the file declares
   * (`const verb = "POST"`, `{ method: verb }`, `{ method }` — `heldLiteral`; a parameter or a `let` is never
   * followed); the options object is not read a second time as a request descriptor.
   */
  private httpResourceCall(node: Node, fn: Node | null, sources: DataSourceInfo[]): boolean {
    if (!(this.httpResourceFile ??= this.sourceText.includes("httpResource"))) return false;
    const callee = fn?.type === "member_expression" && /^(?:text|json|blob|arrayBuffer)$/.test(fn.childForFieldName("property")?.text ?? "") ? fn.childForFieldName("object") : fn;
    if (callee?.type !== "identifier" || !this.httpResourceNames().has(callee.text)) return false;
    let value: Node | null = node.childForFieldName("arguments")?.namedChildren.find((a) => a.type !== "comment") ?? null;
    if (value && (value.type === "arrow_function" || value.type === "function_expression" || value.type === "function")) {
      const body: Node | null = value.childForFieldName("body");
      if (body?.type === "statement_block") {
        const returns = body.namedChildren.filter((c) => c.type === "return_statement");
        value = returns.length === 1 ? returns[0]!.namedChild(0) : null;
      } else value = body;
    }
    while (value?.type === "parenthesized_expression") value = value.namedChild(0);
    let method = "get";
    if (value?.type === "object") {
      if (hasProp(value, "method")) {
        const verb = heldLiteral(value, "method")?.toLowerCase();
        if (!verb || !HTTP_VERBS.has(verb)) return true;
        method = verb;
      }
      value = objectPropValue(value, "url");
    }
    const resolved = value ? this.resolveUrlArg(value) : null;
    if (resolved) {
      sources.push(this.ds({
        kind: "api-call",
        name: method,
        target: resolved.url,
        ...(resolved.alternatives?.length ? { targetAlternatives: resolved.alternatives } : {}),
        line: node.startPosition.row + 1,
        column: node.startPosition.column,
      }));
    }
    return true;
  }

  /** Whether an object literal is what an `httpResource` call returns or is handed — read by `httpResourceCall`. */
  private isHttpResourceOptions(obj: Node): boolean {
    if (!(this.httpResourceFile ??= this.sourceText.includes("httpResource"))) return false;
    let up: Node | null = obj.parent;
    while (up && (up.type === "parenthesized_expression" || up.type === "arrow_function" || up.type === "return_statement" || up.type === "statement_block" || up.type === "function_expression")) up = up.parent;
    if (up?.type !== "arguments") return false;
    const callee = up.parent?.childForFieldName("function");
    const head = callee?.type === "member_expression" ? callee.childForFieldName("object") : callee;
    return head?.type === "identifier" && this.httpResourceNames().has(head.text);
  }

  /** The local names `httpResource` is imported under (`import { httpResource as hr }` → `hr`). */
  private httpResourceLocals?: Set<string>;
  /** Whether the file spells `httpResource` at all, asked once per file: every call asks it. */
  private httpResourceFile: boolean | null = null;

  private httpResourceNames(): Set<string> {
    if (this.httpResourceLocals) return this.httpResourceLocals;
    const names = new Set<string>();
    const clause = /\bimport\s*(?:type\s*)?\{([^}]*)\}\s*from\s*['"]@angular\/common\/http['"]/g;
    for (let m = clause.exec(this.sourceText); m; m = clause.exec(this.sourceText)) {
      for (const spec of m[1]!.split(",")) {
        const alias = /^\s*httpResource(?:\s+as\s+([\w$]+))?\s*$/.exec(spec);
        if (alias) names.add(alias[1] ?? "httpResource");
      }
    }
    return (this.httpResourceLocals = names);
  }

  private rtkCall(node: Node, fn: Node | null, fnName: string, sources: DataSourceInfo[]): boolean {
    const line = node.startPosition.row + 1;
    const column = node.startPosition.column;
    if (fn?.type === "member_expression" && (fnName === "query" || fnName === "mutation" || fnName === "infiniteQuery")) {
      const rtk = (this.rtk ??= rtkEvidence(this.sourceText));
      const pair = node.parent?.type === "pair" ? node.parent : null;
      const endpoint = pair?.childForFieldName("key")?.text;
      if (!rtk.slice || !endpoint || fn.childForFieldName("object")?.type !== "identifier") return false;
      const def = node.childForFieldName("arguments")?.namedChildren[0];
      // `query: (id) => …`, or the method shorthand `query(id) { return … }`.
      const query = def?.type === "object"
        ? objectPropValue(def, "query") ?? def.namedChildren.find((m) => m.type === "method_definition" && m.childForFieldName("name")?.text === "query") ?? null
        : null;
      // What `query` returns — each `return` of a block body — as a path or a
      // `{ url, method }`; a URL held in a local (`let url = …; return url`,
      // `return { url, params }`) or a ternary gives every value it can take.
      const returned = query && /arrow_function|function|method_definition/.test(query.type) ? returnedValues(query) : [];
      const paths: string[] = [];
      let stated: string | null = null;
      for (const r of returned) {
        const spec = r.type === "object" ? r : null;
        const lit = literalString(spec ? objectPropValue(spec, "url") : r);
        const urls = lit !== null ? [lit] : spec ? this.descriptorUrls(spec, "url") : this.urlsOf(r);
        paths.push(...urls.filter((u) => !/^\$\{[^}]*\}$/.test(u)));
        stated ??= spec ? literalString(objectPropValue(spec, "method")) : null;
      }
      if (paths.length === 0) return false;
      const method = stated?.toUpperCase() ?? (fnName === "mutation" ? "POST" : "GET");
      const targets = [...new Set(paths.map((path) => rtk.base ? `${rtk.base.replace(/(?<!\/)\/+$/, "")}/${path.replace(/^\/+/, "")}` : path.startsWith("/") ? path : `/${path}`))];
      sources.push(this.ds({
        kind: "api-call", name: method, target: targets[0]!, line, column, endpoint: stripQuotes(endpoint),
        ...(targets.length > 1 ? { targetAlternatives: targets.slice(1) } : {}),
      }));
      return true;
    }
    // `useGetPostsQuery(…)` imported from a slice; `api.endpoints.getPosts.initiate(…)`.
    const hook = fn?.type === "identifier" ? /^use(?:Lazy)?([A-Z][\w$]*?)(?:Query|Mutation|InfiniteQuery|QueryState)$/.exec(fnName) : null;
    const initiate = fn?.type === "member_expression" && fnName === "initiate" ? /\.endpoints\.([\w$]+)\.initiate$/.exec(fn.text.replace(/\s+/g, "")) : null;
    if (hook && (this.imports ??= importEvidence(this.sourceText)).names.has(fnName)) {
      // A project hook handed the request's path in its options (`useApiQuery({ path: `/trophy/${id}/folder` })`):
      // that path, with the verb the options state (a query's is GET).
      const options = node.childForFieldName("arguments")?.namedChildren.find((a) => a.type !== "comment");
      const path = options?.type === "object" ? optionString(options, /^(?:path|url)$/) : null;
      if (path !== null && /^\/|^\$\{[\w$.]+\}\//.test(path)) {
        const verb = optionString(options!, /^method$/)?.toUpperCase() ?? (/Query$/.test(fnName) ? "GET" : fnName);
        sources.push(this.ds({ kind: "api-call", name: verb, target: path, line, column }));
        return true;
      }
      const endpoint = hook[1]![0]!.toLowerCase() + hook[1]!.slice(1);
      sources.push(this.ds({ kind: "api-call", name: fnName, target: null, line, column, endpoint }));
      // `const [remove] = useDeleteGameMutation()`: the mutation (or lazy query)
      // is sent where the trigger is called — in a click handler, not at render;
      // a query's `const { refetch: reload } = useGetGamesQuery()` sends it again.
      const decl = node.parent?.type === "variable_declarator" ? node.parent : null;
      const pattern = decl?.childForFieldName("name");
      const trigger = pattern?.type === "array_pattern"
        ? (/Mutation$|^useLazy/.test(fnName) ? pattern.namedChildren[0] : null)
        : pattern?.type === "object_pattern" ? refetchBinding(pattern) : null;
      if (trigger?.type === "identifier" || trigger?.type === "shorthand_property_identifier_pattern") {
        let scope: Node | null = decl!.parent;
        while (scope && !FUNCTION_SCOPES.has(scope.type)) scope = scope.parent;
        (this.rtkTriggers ??= new Map()).set(trigger.text, { hook: fnName, endpoint, start: scope?.startIndex ?? 0, end: scope?.endIndex ?? Infinity });
      }
      return true;
    }
    const trigger = fn?.type === "identifier" ? this.rtkTriggers?.get(fnName) : undefined;
    if (trigger && node.startIndex > trigger.start && node.startIndex < trigger.end) {
      sources.push(this.ds({ kind: "api-call", name: trigger.hook, target: null, line, column, endpoint: trigger.endpoint }));
      return true;
    }
    if (initiate) {
      sources.push(this.ds({ kind: "api-call", name: fn!.text.replace(/\s+/g, "").split(".")[0]!, target: null, line, column, endpoint: initiate[1]! }));
      return true;
    }
    return false;
  }

  override beginFile(tree: Tree, sourceText: string): void {
    this.root = tree.rootNode;
    this.urlBindings = null;
    this.generatedClient = sourceText.includes(GENERATED_CLIENT_MARKER);
    this.sourceText = sourceText;
    this.gqlScanned = false;
    this.imports = null;
    this.mq = null;
    this.trpcClient = null;
    this.convexFile = null;
    this.dynamoFile = null;
    this.kyselyCtes = null;
    this.sqlTags = null;
    this.rtk = null;
    this.httpResourceLocals = undefined;
    this.httpResourceFile = null;
    this.rtkTriggers = null;
    this.collectionReceivers = null;
    this.clientKinds = null;
    this.instances = null;
    this.clientInstances.clear();
    this.fetchHeld = null;
    this.optionsApi = /\b(?:props|data)\s*[:(]/.test(sourceText);
  }

  /** The file may declare an Options-API component (`props:` / `data()`): gates the object check in `visitNode`. */
  private optionsApi = false;

  /**
   * A generic verb (`create`, `update`, `remove`, `findAll`) is a database
   * operation only with evidence for one: the file imports an ORM or driver, or
   * the receiver chain is repository/model-shaped (`this.userRepository.save`,
   * `ctx.prisma.user.create`), or its root is a model the file imports from a
   * `models/` path or declares. Without it `wrapper.findAll` (vue-test-utils),
   * `ContactAPI.create` (an API client) and `view.destroy` were database rows.
   */
  private hasOrmEvidence(chain: string): boolean {
    const imports = (this.imports ??= importEvidence(this.sourceText));
    if (imports.orm) return true;
    const parts = chain.split(".").map((p) => p.trim());
    if (chainHasOrmEvidence(parts)) return true;
    const root = parts[0]!.replace(/^this$/, parts[1] ?? "");
    if (imports.models.has(root)) return true;
    // A PascalCase root the file does not import is a model in scope (a global, an
    // injected model, a test snippet); one imported from elsewhere (`ContactAPI`
    // from '../api/contacts') or named like a client is not.
    if (isModelLikeRoot(root) && !/(?:API|Api|Service|Client|Store|Helper|Utils?|Wrapper|View)$/.test(root)) {
      return !imports.names.has(root);
    }
    return false;
  }

  /** The rows of raw SQL a call sends (see `rawSqlAccess`): its own table, then every further table it reads. */
  private rawSqlRows(rawSql: NonNullable<ReturnType<typeof rawSqlAccess>>, callee: string, node: Node, sources: DataSourceInfo[]): void {
    const name = callee.replace(/\s+/g, "");
    const line = node.startPosition.row + 1;
    sources.push(this.ds({
      kind: "database",
      name,
      target: rawSql.table,
      entity: rawSql.table,
      line,
      ...(rawSql.access ? { access: rawSql.access } : {}),
    }));
    // Every further table the statement reads: `FROM clubs c JOIN standings s`.
    sources.push(...joinedTableRows(rawSql.sql, rawSql.table, name, line, { lastPart: true }));
  }

  override endFile(): void {
    this.root = null;
    this.urlBindings = null;
    this.sourceText = "";
  }

  /**
   * Emit api-calls for the file's `gql`…`` / `graphql`…`` operation templates,
   * ONCE per file (there is no whole-file hook in the fused walk, so it piggy-
   * backs on the first node visit). Gated on the gql tag so gql-free files —
   * the overwhelming majority — pay only a substring check.
   */
  private scanGql(sources: DataSourceInfo[]): void {
    this.gqlScanned = true;
    const src = this.sourceText;
    if (!src.includes("gql`") && !src.includes("graphql`")) return;
    sources.push(...extractGqlOperationCalls(src));
  }

  /** Lazily build + cache the file's URL bindings (see {@link urlBindings}). */
  private bindings(): UrlBindings | null {
    if (this.urlBindings === null && this.root) this.urlBindings = new UrlBindings(this.root);
    return this.urlBindings;
  }

  /**
   * Resolve a `fetch`/client call's URL argument to an app-relative path. A
   * string literal resolves directly; a bare identifier is resolved through the
   * file-local const map (now multi-hop and concat-aware via the symbolic value
   * resolver); a template's `${id}` interpolation is substituted from the same
   * map, reproducing an unresolved interpolation verbatim so an otherwise
   * unchanged template yields the same target as before. A leading environment
   * or runtime base is stripped to keep the path joinable (its env var, when
   * known, is returned in `baseEnv`).
   */
  /**
   * `this.previewUrl()` where the class holds `previewUrl = signal<string>(…)`: the URLs its
   * `this.previewUrl.set(x)` calls store, each read as a request URL would be.
   */
  private signalValue(read: Node): ResolvedUrl | null {
    const fn = read.childForFieldName("function");
    if (fn?.type !== "member_expression" || fn.childForFieldName("object")?.type !== "this") return null;
    if ((read.childForFieldName("arguments")?.namedChildCount ?? 1) !== 0) return null;
    const name = fn.childForFieldName("property")?.text ?? "";
    if (!new RegExp(String.raw`\b${name}\s*=\s*signal\s*[<(]`).test(this.sourceText)) return null;
    const urls: string[] = [];
    for (const value of storedValues(read.tree).get(`this.${name}.set`) ?? []) {
      if (this.signalValueReadsItself(value, name)) continue;
      if (this.storedLeft === 0) break;
      this.storedLeft--;
      const url = this.resolveUrlArg(value);
      if (url) for (const u of [url.url, ...(url.alternatives ?? [])]) if (!urls.includes(u)) urls.push(u);
    }
    return urls.length > 0 ? { url: urls[0]!, ...(urls.length > 1 ? { alternatives: urls.slice(1) } : {}), confidence: "INFERRED" } : null;
  }

  /** A stored value that reads the signal again (`this.x.set(this.x() + '/y')`) is not followed. */
  private signalValueReadsItself(value: Node, name: string): boolean {
    return value.text.replace(/\s+/g, "").includes(`this.${name}(`);
  }

  /** The URL an argument stands for. Null for one that leads back to itself (`const url = new URL(url, base)`). */
  private resolveUrlArg(written: Node): ResolvedUrl | null {
    const arg = unparenthesized(written);
    if (!arg) return null;
    if (arg.type === "string") return { url: stripQuotes(arg.text), confidence: "EXTRACTED" };
    const key = `${arg.id}:${this.inlineDepth}`;
    if (this.following.has(key) || this.following.size > MOST_FOLLOWED) return null;
    if (this.following.size === 0) this.storedLeft = MOST_STORED;
    this.following.add(key);
    try {
      return this.readUrlArg(arg);
    } finally {
      this.following.delete(key);
    }
  }

  /** The arguments {@link resolveUrlArg} is reading, one from the other, each with its {@link inlineDepth}. */
  private readonly following = new Set<string>();

  /** How many more stored values of signals are read for the URL at hand. */
  private storedLeft = MOST_STORED;

  private readUrlArg(arg: Node): ResolvedUrl | null {
    // `fetch(await apiUrl("/clubs"))`: an async URL builder, read as the call it awaits.
    if (arg.type === "await_expression") {
      const call = awaitedCall(arg);
      return call ? this.resolveUrlArg(call) : null;
    }
    // `fetch(new URL('predict', base))`: the path, under the base when it is relative.
    if (arg.type === "new_expression" && arg.childForFieldName("constructor")?.text === "URL") {
      const [pathArg, baseArg] = arg.childForFieldName("arguments")?.namedChildren ?? [];
      const path = pathArg ? this.resolveUrlArg(pathArg) : null;
      if (!path) return null;
      if (!baseArg || /^(?:\/|[a-z][\w+.-]*:)/i.test(path.url)) return path;
      const base = baseArg.type === "identifier" || baseArg.type === "member_expression" ? `\${${baseArg.text}}` : null;
      return base ? { url: `${base}/${path.url.replace(/^\.\//, "")}`, confidence: "INFERRED" } : path;
    }
    // `fetch(qs ? `${path}?${qs}` : path)`: each arm; arms that differ only by a query string are one path.
    if (arg.type === "ternary_expression") return this.choiceUrl(arg);
    // `fetch(url.toString())`, `fetch(url.href)`, `fetch(url)` with `const url = new URL(path, origin)`:
    // the request is the URL's path argument — a parameter of a request factory
    // stays a `${path}` hole for the factory expansion to fill per call site.
    const built = urlObjectPath(arg);
    if (built) {
      if (built.type === "identifier" && declaredParamInScope(built.text, arg)) return { url: `\${${built.text}}`, confidence: "INFERRED" };
      return this.resolveUrlArg(built);
    }
    if (arg.type === "template_string") {
      // `` `${API}${endpoint}` `` with `endpoint` one of several paths: one URL per value.
      const multi = arg.namedChildren
        .map((p) => (p.type === "template_substitution" && p.namedChild(0)?.type === "identifier" ? p.namedChild(0)!.text : null))
        .filter((n): n is string => n !== null)
        .map((n) => ({ n, values: this.localUrls(n, arg) }))
        .filter((m) => m.values !== null);
      if (multi.length === 1) {
        const { n, values } = multi[0]!;
        const urls = [...new Set(values!.map((v) => resolveTemplateUrl(arg, (name) => (name === n ? { url: v, confidence: "INFERRED" } : this.lookupUrl(name, arg)))))];
        return { url: urls[0]!, ...(urls.length > 1 ? { alternatives: urls.slice(1), choice: true } : {}), confidence: "INFERRED" };
      }
      // A local at the head of the URL holding a builder call (`` `${url}?make=x` ``) is that call.
      const head = arg.namedChildren[0]?.type === "template_substitution" && arg.namedChildren[0].startIndex === arg.startIndex + 1 ? arg.namedChildren[0].namedChild(0) : null;
      const url = resolveTemplateUrl(arg, (name) => this.lookupUrl(name, arg) ?? (head?.type === "identifier" && head.text === name ? this.heldBuilderCall(name, arg) : null));
      // A leftover `${…}` means the template couldn't be fully resolved.
      return { url, confidence: url.includes("${") ? "INFERRED" : "EXTRACTED" };
    }
    if (arg.type === "identifier") {
      const values = this.localUrls(arg.text, arg);
      if (values) return { url: values[0]!, alternatives: values.slice(1), choice: true, confidence: "INFERRED" };
      const found = this.lookupUrl(arg.text, arg);
      if (found) return found;
      // `const url = requestUri('x', 'v3'); axios.get(url)`: the builder call,
      // as it would be read inline.
      const value = this.bindings()?.valueOf(arg.text, arg);
      const held = awaitedCall(value ?? null);
      if (held) return this.resolveUrlArg(held);
      // `const send = (url, options) => fetch(url, options)`: a request wrapper's
      // parameter stays a `${url}` hole, which the request-factory pass fills
      // from each call site (`send(`${API}/clubs`, …)`).
      if (value == null && declaredParamInScope(arg.text, arg)) return { url: `\${${arg.text}}`, confidence: "INFERRED" };
      // `axios.get(CHANGELOG_URL)` with the constant imported: a hole the project
      // pass fills from the module that exports it (core/module-values.ts).
      return value == null && (this.imports ??= importEvidence(this.sourceText)).names.has(arg.text) ? { url: `\${${arg.text}}`, confidence: "INFERRED" } : null;
    }
    // `this.baseUrl + 'series/' + seriesId` — Angular's dominant spelling
    // (a real Angular app: 398 of 417 call sites). Rendered the way a template literal is,
    // `${this.baseUrl}series/${seriesId}`, so one downstream path handles both.
    if (arg.type === "binary_expression" && arg.childForFieldName("operator")?.text === "+") {
      const url = this.concatUrl(arg);
      return url === null ? null : { url, confidence: url.includes("${") ? "INFERRED" : "EXTRACTED" };
    }
    // `this.url`, `routes.tags`: a URL held in a field or a route table. Kept as
    // a hole a project pass may still fill; only a trusted client call emits it.
    // A key of a request descriptor a local holds (`const urlData = endPoints('profile'); axios.get(urlData.url)`)
    // is that call's key, written inline: the URL-builder pass reads it off the helper.
    if (arg.type === "member_expression") {
      // `const urlData = { url: `/api/v1/clubs${search}` }; API.post(urlData.url)`: the key's value.
      const held = this.heldObjectKey(arg);
      const inline = held && this.inlineDepth < 4 ? this.resolveHeld(held) : null;
      if (inline) return inline;
      return { url: `\${${this.inlineHeldCall(arg) ?? arg.text}}`, confidence: "INFERRED" };
    }
    // An Angular signal read (`this.previewUrl()`): the value its `this.previewUrl.set(…)` calls store.
    const signalUrl = arg.type === "call_expression" ? this.signalValue(arg) : null;
    if (signalUrl) return signalUrl;
    // A URL-builder helper call: `axios.get(requestUri('teamtalk', 'v4'))`.
    // Keep the call text verbatim (whitespace-collapsed) so a project-level pass
    // can substitute the helper's template and recover the concrete URL. Emitted
    // only on a trusted HTTP receiver (see visitNode) so a non-client verb call
    // isn't mistaken for one.
    if (arg.type === "call_expression") {
      // A bare-identifier argument bound to a literal path in scope (`apiPath(club,
      // SQUAD_ENDPOINT)`) is spelled as that literal, which the helper pass substitutes.
      // `urlData.url(clubId)` with `urlData` held from a helper call: that call, inline.
      const callee = arg.childForFieldName("function");
      const heldHead = callee?.type === "member_expression" ? this.inlineHeldCall(callee) : null;
      if (heldHead) return { url: `${heldHead}${arg.text.slice(callee!.endIndex - arg.startIndex)}`.replace(/\s+/g, " ").trim(), confidence: "INFERRED" };
      let text = arg.text;
      const args = arg.childForFieldName("arguments")?.namedChildren ?? [];
      for (const a of [...args].reverse()) {
        if (a.type !== "identifier") continue;
        const bound = this.bindings()?.lookup(a.text, a);
        const at = a.startIndex - arg.startIndex;
        if (!bound || bound.confidence !== "EXTRACTED" || bound.url.includes("${") || /['"`\\]/.test(bound.url)) {
          // `const path = `/cars/${slot(kind)}/${id}`; fetch(await garageUrl(path))`: a local the
          // function sets once, to a template, is that template written in the call.
          const held = this.heldTemplate(a);
          if (held) text = `${text.slice(0, at)}${held}${text.slice(at + a.text.length)}`;
          continue;
        }
        text = `${text.slice(0, at)}'${bound.url}'${text.slice(at + a.text.length)}`;
      }
      return { url: text.replace(/\s+/g, " ").trim(), confidence: "INFERRED" };
    }
    return null;
  }

  /**
   * `a ? '/x' : b ? '/y' : '/z'`: the URLs of all arms, the last arm read as the next choice. Arms that differ only by a
   * query string are one path, the one without a query before the others.
   */
  private choiceUrl(choice: Node): ResolvedUrl | null {
    const arms: (Node | null)[] = [];
    for (let open: Node | null = choice; open; ) {
      if (open.type !== "ternary_expression") {
        arms.push(open);
        break;
      }
      const both = [open.childForFieldName("consequence"), open.childForFieldName("alternative")];
      // `` `${path}?${qs}` `` beside `path` itself: the path, its query optional.
      const bare = both.find((a) => a?.type === "identifier");
      if (bare && both.some((a) => a?.type === "template_string" && a.text.startsWith(`\`\${${bare.text}}?`))) {
        if (arms.length === 0) return this.resolveUrlArg(bare);
        arms.push(bare);
        break;
      }
      arms.push(both[0]!);
      open = unparenthesized(both[1]!);
    }
    // From the last arm on: what they come to while they are one path, then all their URLs, the last ones first.
    let one: ResolvedUrl | null = null;
    const many: string[][] = [];
    const urlsOf = (r: ResolvedUrl) => [r.url, ...(r.alternatives ?? [])];
    for (const arm of arms.reverse()) {
      const read = arm ? this.resolveUrlArg(arm) : null;
      if (!read) continue;
      if (many.length > 0) {
        many.push(urlsOf(read));
        continue;
      }
      const both: ResolvedUrl[] = one ? [read, one] : [read];
      if (new Set(both.flatMap(urlsOf).map((u) => u.split("?")[0]!)).size === 1) {
        one = { ...(both.find((r) => !r.url.includes("?")) ?? read), confidence: "INFERRED" };
      } else many.push(...both.reverse().map(urlsOf));
    }
    if (many.length === 0) return one;
    const urls = [...new Set(many.reverse().flat())];
    return { url: urls[0]!, alternatives: urls.slice(1), choice: true, confidence: "INFERRED" };
  }

  /**
   * The value `urlData.url` reads when a function's local `urlData` holds an object literal
   * stating `url`; else null. A module's table of URLs (`const routes = { clubs: `${prefix}/clubs` }`)
   * is left to the module-value pass, which follows its names into the modules that state them.
   */
  private heldObjectKey(member: Node): Node | null {
    const object = member.childForFieldName("object");
    const property = member.childForFieldName("property");
    if (object?.type !== "identifier" || !property || member.text.includes("?.")) return null;
    const value = this.bindings()?.valueOf(object.text, object);
    if (value?.type !== "object") return null;
    let scope: Node | null = value.parent;
    while (scope && !FUNCTION_SCOPES.has(scope.type)) scope = scope.parent;
    return scope ? objectPropValue(value, property.text) : null;
  }

  /**
   * The text of the template literal a local is declared with, when nothing else in its
   * function assigns it; a nested template inside a hole is flattened into the outer. Else null.
   */
  private heldTemplate(id: Node): string | null {
    const value = this.bindings()?.valueOf(id.text, id);
    if (value?.type !== "template_string") return null;
    const decl = value.parent;
    const kind = decl?.type === "variable_declarator" ? decl.parent?.childForFieldName("kind")?.text ?? decl.parent?.child(0)?.text : null;
    if (kind !== "const") return null;
    // Declared in the function that makes the call: a template from an outer scope is the module-value pass's.
    const scopeOf = (n: Node): number | null => {
      for (let p: Node | null = n.parent; p; p = p.parent) if (FUNCTION_SCOPES.has(p.type)) return p.id;
      return null;
    };
    const home = scopeOf(value);
    if (home === null || home !== scopeOf(id)) return null;
    // Two escapes spell one emoji, also from either side of a nested template: half of one is judged on the finished text.
    const text = rebuiltTemplate(value);
    return text === null ? null : wholeText(text);
  }

  /** {@link resolveUrlArg} on a value a local holds, guarded against a local built on itself. */
  private resolveHeld(value: Node): ResolvedUrl | null {
    this.inlineDepth++;
    try {
      return this.resolveUrlArg(value);
    } finally {
      this.inlineDepth--;
    }
  }

  /**
   * `urlData.url` where the local `urlData` holds a call's result
   * (`const urlData = endPoints.updateMessage(id)`): `endPoints.updateMessage(id).url`,
   * the call written in place of the local. Null for any other member read.
   */
  private inlineHeldCall(member: Node): string | null {
    const object = member.childForFieldName("object");
    const property = member.childForFieldName("property");
    if (object?.type !== "identifier" || !property || member.text.includes("?.")) return null;
    const value = this.bindings()?.valueOf(object.text, object);
    if (value?.type !== "call_expression") return null;
    return `${value.text.replace(/\s+/g, " ")}.${property.text}`;
  }

  /**
   * The URL a local holds, as the URL bindings fold it — except one built on a
   * field (`const url = `${this.url}/search?${…}``), read as the template
   * itself, so the class's base stays a hole the project pass fills (the fold
   * has no `this` and would drop it), also where the local is interpolated
   * into another URL (`` fetch(`${url}?${params}`) ``).
   */
  private lookupUrl(name: string, at: Node): ResolvedUrl | null {
    const init = this.bindings()?.valueOf(name, at);
    if ((init?.type === "template_string" || init?.type === "binary_expression") && init.text.includes("this.") && this.inlineDepth < 4) {
      this.inlineDepth++;
      try {
        const inline = this.resolveUrlArg(init);
        if (inline) return inline;
      } finally {
        this.inlineDepth--;
      }
    }
    return this.bindings()?.lookup(name, at) ?? null;
  }

  /**
   * `` fetch(`${url}?make=x`) `` with `const url = await carsUrl("/cars")` (or the call unawaited): the
   * builder call in the hole, as it would be written inline, for the URL-builder pass to read.
   * Only a local at the URL's head is read this way — a builder gives the whole URL, not a piece of one.
   */
  private heldBuilderCall(name: string, at: Node): ResolvedUrl | null {
    const call = awaitedCall(this.bindings()?.valueOf(name, at) ?? null);
    const callee = call?.childForFieldName("function");
    if (!call || !callee || !/^(?:identifier|member_expression)$/.test(callee.type)) return null;
    return { url: `\${${call.text.replace(/\s+/g, " ")}}`, confidence: "INFERRED" };
  }

  /** How many locals {@link lookupUrl} is reading through (a local built on itself stops). */
  private inlineDepth = 0;

  /**
   * The values a local URL takes when it can take several: both arms of a
   * ternary initializer (`const url = all ? `${API}/teams/all` : `${API}/teams``),
   * its initializer and each plain assignment the enclosing function makes
   * before `at` (`let url; if (id) url = A; else url = B;`), or each element of
   * the array a loop walks (`for (const url of [A, B])`). Null for one value
   * (unless a loop states it), or when the local is also built up (`url += …`),
   * which the fold reads.
   */
  private localUrls(name: string, at: Node): string[] | null {
    let fn: Node | null = at.parent;
    while (fn && !FUNCTION_SCOPES.has(fn.type)) fn = fn.parent;
    if (!fn) return null;
    // `action: "preview" | "apply"`: a parameter typed as the strings it can be.
    const typedParam = (from: Node): string[] | null => {
      for (let p: Node | null = from; p; p = p.parent) {
        if (!FUNCTION_SCOPES.has(p.type) || !declaresParam(p, name)) continue;
        const values = literalUnionParam(p, name);
        return values && values.length > 1 ? values : null;
      }
      return null;
    };
    if (declaresParam(fn, name)) return typedParam(fn);
    // Set inside the walk, which the compiler's narrowing does not see.
    let init = null as Node | null;
    let declared = false as boolean;
    const assigned: Node[] = [];
    let augmented = false as boolean;
    let looped = false as boolean;
    const scope = fn;
    walkNamedNodes(scope, (c) => {
      if (c.id === scope.id) return;
      if (c.startIndex >= at.startIndex || FUNCTION_SCOPES.has(c.type)) return SKIP;
      if (c.type === "variable_declarator" && c.childForFieldName("name")?.text === name) {
        declared = true;
        init = c.childForFieldName("value");
      } else if (c.type === "for_in_statement" && c.childForFieldName("left")?.text === name && c.endIndex > at.startIndex) {
        // `for (const url of [a, b])`, or of a local array of URLs (either arm of a ternary): each element.
        let list: Node | null = c.childForFieldName("right");
        if (list?.type === "identifier") list = this.bindings()?.valueOf(list.text, list) ?? null;
        const arrays = list?.type === "ternary_expression"
          ? [list.childForFieldName("consequence"), list.childForFieldName("alternative")]
          : [list];
        if (arrays.every((x) => x?.type === "array")) {
          declared = true;
          looped = true;
          init = null;
          for (const x of arrays) assigned.push(...x!.namedChildren);
        }
      } else if (c.type === "assignment_expression" && c.childForFieldName("left")?.text === name) {
        const right = c.childForFieldName("right");
        if (right) assigned.push(right);
      } else if (c.type === "augmented_assignment_expression" && c.childForFieldName("left")?.text === name) {
        augmented = true;
      }
    });
    if (!declared) return fn.parent ? typedParam(fn.parent) : null;
    if (augmented) return null;
    let value: Node | null = init;
    while (value && (value.type === "parenthesized_expression" || value.type === "as_expression")) value = value.namedChild(0);
    const sources = assigned.length > 0 ? [...(value ? [value] : []), ...assigned] : value?.type === "ternary_expression" ? [value] : [];
    // A placeholder initializer (`let url = ""`) is no request.
    // A member read (`Kind.Club`, `item.kind`) is kept as a hole: the project pass names an enum's value, and the rest stays a wildcard.
    const urls = [...new Set(sources.flatMap((v) => this.urlsOf(v, true)))].filter((u) => u.trim() !== "" && (!/^\$\{[^}]*\}$/.test(u) || MEMBER_HOLE.test(u)));
    return urls.length > 1 || (looped && urls.length === 1) ? urls : null;
  }

  /**
   * A `+` chain as a URL: string and template pieces as written (a template's
   * `${id}` substituted from the URL bindings in scope, as a whole-template
   * argument is), an identifier bound to a URL in scope by its value, and
   * anything else — a field, a call, a parameter — as a `${…}` hole. Null when
   * no piece is a string at all (`a + b` is arithmetic, not a URL).
   */
  private concatUrl(expr: Node): string | null {
    const pieces: Node[] = [];
    for (const open = [expr]; open.length > 0; ) {
      const n = open.pop()!;
      if (n.type === "binary_expression" && n.childForFieldName("operator")?.text === "+") {
        open.push(n.childForFieldName("right")!, n.childForFieldName("left")!);
      } else if (n.type === "parenthesized_expression" && n.namedChild(0)) {
        open.push(n.namedChild(0)!);
      } else pieces.push(n);
    }
    // A local holding a helper's result (`const route = Filters.routeFor('filter/encode/', kind)`) is
    // that call, as written inline: the URL-builder pass substitutes the helper's template.
    const heldCall = (p: Node): Node | null => {
      if (p.type !== "identifier") return null;
      const value = this.bindings()?.valueOf(p.text, p);
      return value?.type === "call_expression" ? value : null;
    };
    // A local that is a query string or nothing (`const query = season ? `?season=${season}` : ""`),
    // appended to a URL held elsewhere (`routes.base + query`): the query string, as its literal arm reads.
    const querySuffix = (p: Node, i: number): Node | null => {
      if (i === 0 || p.type !== "identifier") return null;
      const value = this.bindings()?.valueOf(p.text, p);
      if (value?.type !== "ternary_expression") return null;
      const arms = [value.childForFieldName("consequence"), value.childForFieldName("alternative")];
      const text = (n: Node | null) => (n?.type === "string" ? stripQuotes(n.text) : n?.type === "template_string" ? n.text.slice(1, -1) : null);
      const query = arms.find((n) => /^[?&]/.test(text(n) ?? ""));
      return query && arms.every((n) => n === query || text(n) === "") ? query : null;
    };
    const literal = pieces.some((p, i) => p.type === "string" || p.type === "template_string" || querySuffix(p, i));
    if (!literal && !pieces.some((p) => p.type === "call_expression" || heldCall(p))) return null;
    let out = "";
    for (const [i, p] of pieces.entries()) {
      const query = querySuffix(p, i);
      if (query) out += query.type === "string" ? stripQuotes(query.text) : resolveTemplateUrl(query, (name) => this.lookupUrl(name, query));
      else if (p.type === "string") out += stripQuotes(p.text);
      else if (p.type === "template_string") out += resolveTemplateUrl(p, (name) => this.lookupUrl(name, p));
      else if (p.type === "identifier") {
        const held = heldCall(p);
        out += this.lookupUrl(p.text, p)?.url ?? (held ? `\${${held.text.replace(/\s+/g, " ")}}` : `\${${p.text}}`);
      } else out += `\${${p.text.replace(/\s+/g, " ")}}`;
    }
    return out;
  }

  /**
   * The URL(s) a request descriptor's key holds: a literal, a template or `+`
   * chain with its holes, an identifier bound to a URL in scope (else a
   * `${name}` hole — a request factory's parameter, filled in at each call
   * site by a project pass), both arms of a ternary
   * (`url: id == null ? url : `${url}/${id}``). Empty when it is none of these.
   */
  /**
   * A descriptor whose `method` is a conditional of two verbs (`method: id ? 'PUT' : 'POST'`) and whose `url` one
   * condition on the same test picks between two values (`url: id ? `${url}/${id}` : url`, or a template opening
   * with a local so set — `` `${requestUrl}?${q}` `` with `const requestUrl = id ? … : …`): each arm's verb with
   * that arm's URL. Null for anything else; a spread in the descriptor could bring another method.
   */
  private conditionalRequests(obj: Node): { verb: string; url: string }[] | null {
    const methodValue = unwrapExpression(objectPropValue(obj, "method"));
    const urlValue = objectPropValue(obj, "url");
    if (methodValue?.type !== "ternary_expression" || !urlValue) return null;
    if (obj.namedChildren.some((c) => c.type === "spread_element")) return null;
    const verbs = [methodValue.childForFieldName("consequence"), methodValue.childForFieldName("alternative")].map((v) => literalString(v)?.toLowerCase() ?? null);
    if (!verbs.every((v): v is string => v !== null && HTTP_VERBS.has(v)) || verbs[0] === verbs[1]) return null;
    const test = methodValue.childForFieldName("condition")?.text.replace(/\s+/g, "");
    if (!test || urlCondition(urlValue)?.replace(/\s+/g, "") !== test) return null;
    const value = unwrapExpression(urlValue)!;
    const head = value.type === "ternary_expression" ? null : value.type === "identifier" ? value : value.namedChildren[0]!.namedChild(0)!;
    const conditional = head ? unwrapExpression(localInitializer(head))! : value;
    const arms = [conditional.childForFieldName("consequence"), conditional.childForFieldName("alternative")];
    // Each arm as the URL would read with that arm written in place of the local.
    const urls = arms.map((arm) => {
      const armUrl = arm ? this.urlsOf(arm)[0] : undefined;
      if (armUrl === undefined || !head || value.type === "identifier") return armUrl;
      return resolveTemplateUrl(value, (name) => (name === head.text ? { url: armUrl, confidence: "INFERRED" } : this.lookupUrl(name, value)));
    });
    if (urls.some((u) => u === undefined || !(looksLikeUrl(u) || isParamHole(u, obj))) || urls[0] === urls[1]) return null;
    return [{ verb: verbs[0]!, url: urls[0]! }, { verb: verbs[1]!, url: urls[1]! }];
  }

  private descriptorUrls(obj: Node, key: string): string[] {
    const value = objectPropValue(obj, key);
    if (value) return [...new Set(this.urlsOf(value))];
    const shorthand = obj.namedChildren.find((c) => c.type === "shorthand_property_identifier" && c.text === key);
    if (!shorthand) return [];
    return [this.lookupUrl(key, shorthand)?.url ?? "${" + key + "}"];
  }

  private urlsOf(v: Node, members = false): string[] {
    const urls: string[] = [];
    for (const open = [v]; open.length > 0; ) {
      let n: Node | null = open.pop()!;
      while (n && (n.type === "parenthesized_expression" || n.type === "as_expression" || n.type === "non_null_expression")) n = n.namedChild(0);
      if (n?.type === "ternary_expression") open.push(n.childForFieldName("alternative")!, n.childForFieldName("consequence")!);
      else if (n) urls.push(...this.urlsOfArm(n, members));
    }
    return urls;
  }

  /** {@link urlsOf} a value that is no choice. */
  private urlsOfArm(n: Node, members: boolean): string[] {
    if (members && n.type === "member_expression" && /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(n.text)) return [`\${${n.text}}`];
    if (n.type === "template_string") return [resolveTemplateUrl(n, (name) => this.lookupUrl(name, n))];
    if (n.type === "identifier") return [this.lookupUrl(n.text, n)?.url ?? `\${${n.text}}`];
    if (n.type === "binary_expression") {
      const url = this.concatUrl(n);
      return url ? [url] : [];
    }
    const lit = literalString(n);
    return lit === null ? [] : [lit];
  }

  /** Receivers this file builds from an SDK client class, by what that client talks to. */
  private clientKinds: Map<string, "sdk" | "vector"> | null = null;

  /**
   * What the client a chain starts on talks to, when the file builds it from a
   * known SDK (`const client = new OpenAI()`, `new Client(…)` from the MCP
   * SDK, `new QdrantClient(…)`, `axios.create(…)`): an API, or a vector store. Null for anything
   * else, including every database client.
   */
  private clientKind(chain: string): "sdk" | "vector" | null {
    if (!this.clientKinds) {
      this.clientKinds = new Map();
      const from = new Map<string, string>();
      for (const m of this.sourceText.matchAll(/import\s+(?:type\s+)?(?:([A-Za-z_$][\w$]*)\s*,?\s*)?(?:\{([^}]*)\})?\s*from\s*['"]([^'"]+)['"]/g)) {
        if (m[1]) from.set(m[1], m[3]!);
        for (const part of (m[2] ?? "").split(",")) {
          const local = part.trim().split(/\s+as\s+/).pop()?.trim();
          if (local) from.set(local, m[3]!);
        }
      }
      const kindOfClass = (cls: string): "sdk" | "vector" | null => {
        const pkg = from.get(cls) ?? "";
        return VECTOR_SDK_RE.test(pkg) || VECTOR_CLIENT_CLASS_RE.test(cls) ? "vector" : API_SDK_RE.test(pkg) ? "sdk" : null;
      };
      // `x = new QdrantClient(…)`, `x: QdrantClient`, and a local factory's
      // product: `function getClient(): QdrantClient` … `const q = getClient()`.
      for (const m of this.sourceText.matchAll(/(?:^|[\s,;({])(?:this\.)?([A-Za-z_$][\w$]*)\s*(?:[?!]?:\s*[\w$.<>]+\s*)?=\s*new\s+([A-Za-z_$][\w$]*)\s*\(/g)) {
        const kind = kindOfClass(m[2]!);
        if (kind) this.clientKinds.set(m[1]!, kind);
      }
      for (const m of this.sourceText.matchAll(/(?:^|[\s,;({])(?:this\.)?([A-Za-z_$][\w$]*)\s*[?!]?:\s*([A-Za-z_$][\w$]*)\b/g)) {
        const kind = kindOfClass(m[2]!);
        if (kind) this.clientKinds.set(m[1]!, kind);
      }
      // An HTTP client instance (`const client = axios.create({ baseURL })`) talks to an API, never a database.
      for (const name of this.httpInstances()) this.clientKinds.set(name, "sdk");
      const factories = new Map<string, "sdk" | "vector">();
      for (const m of this.sourceText.matchAll(/function\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*:\s*(?:Promise\s*<\s*)?([A-Za-z_$][\w$]*)/g)) {
        const kind = kindOfClass(m[2]!);
        if (kind) factories.set(m[1]!, kind);
      }
      if (factories.size > 0) {
        for (const m of this.sourceText.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:await\s+)?([A-Za-z_$][\w$]*)\s*\(/g)) {
          const kind = factories.get(m[2]!);
          if (kind) this.clientKinds.set(m[1]!, kind);
        }
      }
    }
    const parts = chain.split(".").map((p) => p.trim());
    const root = parts[0] === "this" ? parts[1] ?? "" : parts[0]!;
    return this.clientKinds.get(root) ?? null;
  }

  /** Names this file binds to an HTTP client instance: `const clubAPI = axios.create({ baseURL })`, `ky.extend(…)`. */
  private instances: Set<string> | null = null;
  /** What `isClientInstance` answered for each name of the file. */
  private readonly clientInstances = new Map<string, boolean>();
  /** Per file: the names bound to a fetch root through `??` / `||` (see `injectedFetch`). */
  private fetchHeld: Set<string> | null = null;

  /** A receiver the file builds from the DynamoDB SDK (`const client = new AWS.DynamoDB.DocumentClient()`): its `get`/`put` are table calls, never requests. */
  private isDynamoClient(name: string): boolean {
    return new RegExp(String.raw`(?:^|[\s,;({])${escapeRegex(name)}\s*(?:[?!]?:\s*[\w$.<>]+\s*)?=\s*(?:new\s+[\w$.]*DynamoDB\w*|DynamoDB(?:Document)?(?:Client)?\.from)\b`).test(this.sourceText);
  }

  private httpInstances(): Set<string> {
    if (!this.instances) {
      this.instances = new Set();
      for (const m of this.sourceText.matchAll(/(?:^|[\s,;({])(?:this\.)?([A-Za-z_$][\w$]*)\s*(?:[?!]?:\s*[\w$.<>]+\s*)?=\s*(?:axios|ky|got|wretch|ofetch)\.(?:create|extend)\s*\(/g)) {
        this.instances.add(m[1]!);
      }
    }
    return this.instances;
  }

  /**
   * A library root's name held by an instance: `export const http = axios.create(…)`
   * in this file, or `import { http } from './http'`. Its base URL applies to
   * the calls made through it; `import http from 'http'` stays the library.
   */
  private isClientInstance(name: string): boolean {
    let is = this.clientInstances.get(name);
    if (is === undefined) {
      is = (this.imports ??= importEvidence(this.sourceText)).projectNames.has(name)
        || new RegExp(String.raw`\b(?:const|let|var)\s+${name}\s*(?::[^=;\n]*)?=\s*(?!require\s*\()[\w$]`).test(this.sourceText);
      this.clientInstances.set(name, is);
    }
    return is;
  }

  /** The file binds `name` itself somewhere (`const clubAPI = …`, a parameter aside): an import of that name may be shadowed. */
  private declaredLocally(name: string): boolean {
    return new RegExp(String.raw`\b(?:const|let|var)\s+${escapeRegex(name)}\s*(?::[^=;\n]*)?=`).test(this.sourceText);
  }

  /**
   * A local that merely shares an HTTP library's name: `const got = expectedNodes(…)`
   * in a test, then `got.get("s")`. The library is only the receiver when the
   * file imports it, or builds the local from it (`got.extend(…)`, `ky.create(…)`).
   */
  private localNamedLikeLibrary(recv: string): boolean {
    if (!/^(?:got|ky)$/.test(recv)) return false;
    if ((this.imports ??= importEvidence(this.sourceText)).names.has(recv)) return false;
    const decl = new RegExp(String.raw`\b(?:const|let|var)\s+${recv}\s*=\s*([^;\n]*)`).exec(this.sourceText);
    return !!decl && !/\b(?:got|ky)\s*\.\s*(?:extend|create)\s*\(/.test(decl[1]!);
  }

  /** Receivers this file declares as a collection: `const cache = new Map()`, `private seen: Set<string>`. */
  private collectionReceivers: Set<string> | null = null;

  private isCollectionReceiver(name: string): boolean {
    if (NON_HTTP_RECEIVERS.has(name)) return true;
    if (!this.collectionReceivers) {
      this.collectionReceivers = new Set();
      const kinds = "(?:Map|Set|WeakMap|WeakSet|URLSearchParams|Headers|FormData)";
      const re = new RegExp(String.raw`(?:^|[\s,;({])(?:this\.)?([A-Za-z_$][\w$]*)\s*(?:[?!]?:\s*(?:Readonly)?${kinds}\b[^=;\n]*)?=\s*new\s+${kinds}\b|(?:^|[\s,;({])([A-Za-z_$][\w$]*)\s*[?!]?:\s*(?:Readonly)?${kinds}\s*<`, "g");
      for (const m of this.sourceText.matchAll(re)) this.collectionReceivers.add((m[1] ?? m[2])!);
    }
    return this.collectionReceivers.has(name);
  }

  /**
   * Whether a call's callee is a local, or a `this.` field, that this file binds to a fetch root
   * through `??` / `||` — an injected implementation with the global as its default
   * (`const impl = opts.impl ?? globalThis.fetch`, `this.fetchImpl = options.fetch || window.fetch`).
   */
  private injectedFetch(fn: Node | null): boolean {
    if (!fn) return false;
    let value: Node | null = null;
    if (fn.type === "identifier") {
      value = this.bindings()?.valueOf(fn.text, fn) ?? null;
      while (value?.type === "parenthesized_expression") value = value.namedChild(0);
      if (value?.type !== "binary_expression") return false;
      const op = value.childForFieldName("operator")?.text;
      return (op === "??" || op === "||") && fetchOperand(value);
    }
    if (fn.type === "member_expression" && fn.childForFieldName("object")?.type === "this") {
      const name = fn.childForFieldName("property")?.text;
      if (!name || !this.sourceText.includes("fetch")) return false;
      const holdsFetch = (rhs: string): boolean => /\?\?|\|\|/.test(rhs) && rhs.split(/\?\?|\|\|/).some((o) => FETCH_OPERAND_RE.test(o.trim()));
      if (!/^[\w$]+$/.test(name)) {
        const re = new RegExp(`(?:\\bthis\\s*\\.\\s*|^\\s*)${escapeRegex(name)}\\s*=(?!=)\\s*([^;\\n]+)`, "gm");
        for (const m of this.sourceText.matchAll(re)) if (holdsFetch(m[1]!)) return true;
        return false;
      }
      // One pass over the file names every field or local assigned from a fetch root (the right side is read in a
      // lookahead, so one assignment never hides another on the same line), instead of one scan per name asked.
      if (!this.fetchHeld) {
        this.fetchHeld = new Set();
        for (const m of this.sourceText.matchAll(/(?:\bthis\s*\.\s*|^\s*)([\w$]+)\s*=(?!=)(?=\s*([^;\n]+))/gm)) if (holdsFetch(m[2]!)) this.fetchHeld.add(m[1]!);
      }
      return this.fetchHeld.has(name);
    }
    return false;
  }

  /** Whether an object literal is an argument of a call to an HTTP client (`http.request({…})`, `axios({…})`). */
  private passedToHttpClient(obj: Node): boolean {
    if (obj.parent?.type !== "arguments") return false;
    const fn = obj.parent.parent?.childForFieldName("function") ?? null;
    if (!fn) return false;
    const leaf = calleeLeaf(fn);
    if (!leaf) return false;
    if (fn.type === "identifier") return isHttpRoot(leaf); // `request`, `http`, an imported `httpRequest` alias
    if (fn.type !== "member_expression") return false;
    const recv = directReceiver(fn) ?? memberRoot(fn);
    const clientRecv = !!recv && (HTTP_RECEIVER_RE.test(recv) || /client$/i.test(recv) || /^https?$/i.test(recv));
    return clientRecv && (HTTP_ROOTS.has(leaf.toLowerCase()) || HTTP_VERBS.has(leaf.toLowerCase()));
  }

  protected visitNode(node: Node, sources: DataSourceInfo[]): void {
    const type = node.type;
    // One-time gql-operation scan (no whole-file hook exists in the fused walk).
    if (!this.gqlScanned) this.scanGql(sources);

    // Vue Options API: `export default { props: {…}, data() { return {…} } }` /
    // `defineComponent({…})` declares what `<script setup>` declares with
    // `defineProps` and `ref`: one prop row per prop, one state row per data key.
    if (type === "object" && this.optionsApi && isOptionsComponent(node)) {
      for (const pair of node.namedChildren) {
        const key = optionKey(pair);
        if (key === "props") {
          const value = pair.type === "pair" ? pair.childForFieldName("value") : null;
          for (const name of propNamesOf(value)) sources.push(this.ds({ kind: "prop", name, target: null, line: pair.startPosition.row + 1 }));
        } else if (key === "data") {
          for (const name of dataKeysOf(pair)) sources.push(this.ds({ kind: "state", name: "data", target: name, line: pair.startPosition.row + 1 }));
        }
      }
    }

    // Vuex `...mapGetters('league', ['standings'])` / `...mapState({ club: 'club' })`:
    // the store reads a component binds, one row per key it names.
    if (type === "call_expression") {
      const helper = node.childForFieldName("function")?.text;
      if (helper === "mapGetters" || helper === "mapState") {
        for (const target of mappedStoreKeys(node)) sources.push(this.ds({ kind: "store", name: helper, target, line: node.startPosition.row + 1 }));
        return;
      }
    }

    // BullMQ: `new Worker("emails", processor)` consumes the queue it names.
    if (type === "new_expression" && node.childForFieldName("constructor")?.text === "Worker") {
      const mq = (this.mq ??= mqEvidence(this.sourceText));
      const queue = mq.bullQueues ? literalString(node.childForFieldName("arguments")?.namedChildren[0] ?? null) : null;
      if (queue) sources.push(this.ds({ kind: "queue-consume", name: "BullMQ: Worker", target: queue, line: node.startPosition.row + 1 }));
      return;
    }
    // NestJS: `@Processor("audio") class AudioConsumer { process(job) }` consumes the queue; the row sits on `process`.
    if (type === "call_expression" && node.parent?.type === "decorator" && node.childForFieldName("function")?.text === "Processor") {
      const queue = (this.mq ??= mqEvidence(this.sourceText)).bullQueues ? literalString(node.childForFieldName("arguments")?.namedChildren[0] ?? null) : null;
      if (queue) {
        const holder = node.parent.parent;
        const cls = holder?.type === "export_statement" ? holder.childForFieldName("declaration") : holder;
        const body = cls?.childForFieldName("body");
        const process = body?.namedChildren.find((m) => m.type === "method_definition" && m.childForFieldName("name")?.text === "process");
        sources.push(this.ds({ kind: "queue-consume", name: "BullMQ: Processor", target: queue, line: (process ?? node).startPosition.row + 1 }));
      }
      return;
    }

    // NestJS events: `@OnEvent("order.created") handle(…)` consumes the event; the row sits on the method.
    if (type === "call_expression" && node.parent?.type === "decorator" && node.childForFieldName("function")?.text === "OnEvent") {
      const event = (this.mq ??= mqEvidence(this.sourceText)).nestEvents ? literalString(node.childForFieldName("arguments")?.namedChildren[0] ?? null) : null;
      if (event) {
        let method = node.parent.nextNamedSibling;
        while (method?.type === "decorator") method = method.nextNamedSibling;
        sources.push(this.ds({ kind: "queue-consume", name: "NestJS: OnEvent", target: event, line: (method ?? node).startPosition.row + 1 }));
      }
      return;
    }
    // A SQL template tag sends its template to the database: postgres.js / Neon / Vercel
    // `sql`select … from cars``, slonik / drizzle / kysely `sql`…``, Prisma `prisma.$queryRaw`…``.
    // The statement names the table, as a string handed to `pool.query(…)` does.
    if (type === "call_expression" || type === "binary_expression") {
      const tagged = taggedSqlTemplate(node, () => (this.sqlTags ??= sqlTagNames(this.sourceText)));
      const rawSql = tagged ? rawSqlAccess(tagged.template) : null;
      if (rawSql) {
        this.rawSqlRows(rawSql, tagged!.tag.text, node, sources);
        return;
      }
    }

    // A page that opens a stream or loads an API document requests it: `new EventSource(url)`,
    // sse.js `new SSE(url, { payload, method })`, `Redoc.init(url, …)`, `SwaggerUIBundle({ url })`.
    const loader = loaderRequest(node);
    if (loader) {
      const resolved = this.resolveUrlArg(loader.url);
      if (resolved && !/^(?:data|blob):/i.test(resolved.url)) {
        sources.push(this.ds({
          kind: "api-call",
          name: loader.verb,
          target: resolved.url,
          ...(resolved.alternatives?.length ? { targetAlternatives: resolved.alternatives } : {}),
          ...(resolved.alternatives?.length && resolved.choice ? { targetChoice: true as const } : {}),
          line: node.startPosition.row + 1,
          column: node.startPosition.column,
        }));
        return;
      }
    }

    // DynamoDB: `docClient.get({ TableName }).promise()`, `ddb.send(new GetCommand({ TableName }))`.
    if ((type === "call_expression" || type === "new_expression") && ((this.dynamoFile ??= DYNAMO_FILE_RE.test(this.sourceText)) || this.viaProjectWrapper(node))) {
      const ddb = dynamoAccess(node, this.sourceText);
      if (ddb) {
        sources.push(this.ds({
          kind: "database",
          name: ddb.name,
          target: ddb.table ?? null,
          ...(ddb.table ? { entity: ddb.table } : {}),
          ...(ddb.env ? { envRef: ddb.env } : {}),
          line: node.startPosition.row + 1,
          access: ddb.access,
        }));
        // The row is the whole statement: the generic matchers below must not read `get`/`put` as ORM verbs.
        return;
      }
    }

    // AWS SDK v3: `new SendMessageCommand({ QueueUrl, … })`, `new PublishCommand({ TopicArn })`, `new ReceiveMessageCommand(…)`.
    if (type === "new_expression") {
      const op = AWS_SEND_COMMANDS.get(node.childForFieldName("constructor")?.text ?? "");
      const desc = node.childForFieldName("arguments")?.namedChildren[0];
      if (op && desc?.type === "object") {
        const target = queueTarget(objectPropValue(desc, op.key));
        if (target) sources.push(this.ds({ kind: op.kind, name: op.name, target, line: node.startPosition.row + 1 }));
        return;
      }
    }

    if (type === "call_expression") {
      let fn = node.childForFieldName("function");
      // `await foo<T>(args)` mis-nests as call(function: await_expression(await,
      // foo), type_arguments, arguments) — the generic forces the await to bind
      // to `foo` alone. Unwrap so the callee resolves to `foo`, not the await.
      if (fn && fn.type === "await_expression") {
        fn = fn.namedChild(fn.namedChildCount - 1) ?? fn;
      }
      // Leaf/callee name drives detection. For `apiClient.post(...)` the leaf is
      // `post`, not the object — using the full member-chain text would let any
      // substring (`Sec-Fetch-User`, `events/fetchEventTypes`) spuriously match.
      // Keep the dotted chain only for the ORM root check (`prisma.user.findMany`).
      // `const impl = opts.impl ?? globalThis.fetch; impl(url, init)`: a callee bound to a fetch
      // root through `??`/`||` is that root for this call.
      const injectedFetch = this.injectedFetch(fn);
      const fnName = injectedFetch ? "fetch" : calleeLeaf(fn);
      const ormChain = fn && fn.type === "member_expression" ? codeText(fn) : fnName;
      // A call emitted as an HTTP api-call below must not ALSO be emitted as a
      // database op: `apiClient.get("/owners")` is HTTP, but its leaf `get`
      // collides with Drizzle's `.get()` in ORM_METHODS.
      let emittedApiCall = false;

      // Convex: a client's `useQuery(api.clubs.list)` is a request to the function (routes/convex.ts),
      // and a function's `ctx.db.*` calls are its table accesses.
      if (fnName && (this.convexFile ??= namesConvex(this.sourceText))) {
        const ref = convexReference(node);
        if (ref) {
          sources.push(this.ds({ kind: "api-call", name: ref.method, target: ref.target, line: node.startPosition.row + 1, column: node.startPosition.column }));
          return;
        }
        const db = /_generated\/server|convex\/server/.test(this.sourceText) ? convexDbAccess(node) : null;
        if (db) {
          sources.push(this.ds({
            kind: "database",
            name: db.chain,
            target: db.table,
            ...(db.table ? { entity: db.table } : {}),
            line: node.startPosition.row + 1,
            access: db.access,
          }));
          return;
        }
      }

      // RTK Query: an endpoint definition in an API slice, or a component's generated hook.
      if (fnName && this.rtkCall(node, fn, fnName, sources)) return;

      // Angular's `httpResource(() => url)` (and `.text`/`.blob`/`.arrayBuffer`): a request at that URL.
      if (fnName && this.httpResourceCall(node, fn, sources)) return;

      // tRPC client: `trpc.post.byId.useQuery(…)`, `api.post.create.useMutation()`,
      // `utils.post.byId.fetch()` request the procedure's path (see routes/trpc.ts).
      if (fnName && fn?.type === "member_expression" && TRPC_CLIENT_VERBS.has(fnName) && (this.trpcClient ??= /trpc/i.test(this.sourceText))) {
        const chain = codeText(fn).replace(/\s+/g, "");
        const parts = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*){2,}$/.test(chain) ? chain.split(".") : [];
        const path = parts.slice(1, -1).filter((p, i) => !(i === 0 && p === "client"));
        // `t.procedure.query(getGarage)`, `t.protectedProcedure.mutation(…)`: the server
        // defining a procedure (routes/trpc.ts reads it), never a request.
        if (parts.some((p) => /^(?:procedure|\w+Procedure)$/.test(p))) return;
        if (parts.length && parts[0] !== "this" && path.length) {
          sources.push(this.ds({ kind: "api-call", name: TRPC_CLIENT_VERBS.get(fnName)!, target: `/trpc/${path.join(".")}`, line: node.startPosition.row + 1, column: node.startPosition.column }));
          return;
        }
      }

      if (fnName) {
        // HTTP call: fetch("/api/x"), axios.get("/api/x"), apiClient.post("/x").
        // Object-config calls (axios({url}), Kubb request({url})) are captured by
        // the request-descriptor `object` branch below.
        const isRoot = isHttpRoot(fnName);
        // jQuery's Ajax shorthands on the global itself — `$.get(url, data, cb)`,
        // `$.post(…)`, `jQuery.getJSON(…)` — are requests whatever follows the
        // URL; the trailing callback is the success handler, not a route handler.
        // `$('#x').get(0)` is a selection's DOM getter: its receiver is a call.
        const jqueryVerb = jqueryShorthandVerb(fn, fnName);
        const isVerb = HTTP_VERBS.has(fnName.toLowerCase()) || !!jqueryVerb;
        // A verb call on a known HTTP-client receiver (`axios.get`,
        // `apiClient.post`, `this.http.delete`) is itself a strong HTTP signal —
        // trust it like a named root so the URL-shape check is relaxed and a
        // helper-built URL (`axios.get(requestUri(...))`, no literal slash) is
        // still captured. Only the receiver the verb is called ON counts, and
        // only a client-shaped name: trusting the root of any chain read
        // `request.params.get('page')` in a test predicate as a GET to "page".
        const recvRoot = fn && fn.type === "member_expression" ? memberRoot(fn) : null;
        const recv = fn && fn.type === "member_expression" ? directReceiver(fn) : null;
        // `http.silently.withRetries.put(…)`: getters that configure the client keep it the client —
        // a chain of plain property reads off an HTTP-client root is trusted like the root.
        const chainText = fn ? codeText(fn).replace(/\s+/g, "") : "";
        const clientChain = !!recvRoot && CLIENT_ROOT_RE.test(recvRoot) && !this.localNamedLikeLibrary(recvRoot) && /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(chainText) &&
          !chainText.split(".").slice(1, -1).some((seg) => REQUEST_DATA_SEGMENT.test(seg));
        const trustedReceiver = !!jqueryVerb || clientChain || (!!recv && (HTTP_RECEIVER_RE.test(recv) || /client$/i.test(recv)) && !this.localNamedLikeLibrary(recv) && !this.isDynamoClient(recv));
        // A verb called on a plain binding (`clubAPI.post(…)`) that is an HTTP client instance: one this
        // file builds (`axios.create(…)`), or possibly one it imports from the project — which the
        // module it comes from says, so that row waits for the project pass (`clientUnconfirmed`).
        const plainReceiver = !!recv && recv === recvRoot && fn?.childForFieldName("object")?.type === "identifier" && HTTP_VERBS.has(fnName);
        const localInstance = plainReceiver && this.httpInstances().has(recv!);
        const importedBinding = plainReceiver && !localInstance && !trustedReceiver &&
          (this.imports ??= importEvidence(this.sourceText)).projectNames.has(recv!) && !this.declaredLocally(recv!);
        // `app.get("/x", handler)` / `router.post(...)` are inbound route
        // definitions (already captured as routes), not outbound calls — exclude.
        // So is a route decorator: NestJS `@Get('public/:id')` is a call too.
        if ((isRoot || isVerb) && fn && (!!jqueryVerb || classifyVerbCall(node) !== "route") && node.parent?.type !== "decorator") {
          const args = node.childForFieldName("arguments");
          let firstArg = args && args.childCount > 1 ? args.child(1) : null;
          // Bare HTTP verbs (`get`/`post`/...) collide with `Map.get`,
          // `searchParams.get`, etc., so require a URL-shaped argument; named
          // clients (fetch/axios/http/request) and trusted client receivers are
          // trusted without it. A name that merely CONTAINS fetch/http
          // (`createFetchHandler('system.status', '/system/status')`) is a
          // project function that may take anything first — it needs the
          // URL-shaped argument too.
          // A client name as a METHOD counts only on a receiver that is itself
          // a client or a global (`$.ajax`, `window.fetch`, `api.request`):
          // `navigator.wakeLock.request("screen")` is not an HTTP call.
          // A BARE `request(…)` / `http(…)` / `ajax(…)` is the library only when
          // the file imports it, or the call has the shape of one
          // (`request('POST', url)` — a project's own XHR wrapper): VueUse's
          // `const { request } = useWakeLock()` makes `request("screen")` a
          // wake lock, not an HTTP call. `fetch` is a global and `axios` is
          // never anything else.
          const firstLiteral = node.childForFieldName("arguments")?.namedChildren.find((a) => a.type !== "comment");
          const verbFirst = firstLiteral?.type === "string" && HTTP_VERBS.has(stripQuotes(firstLiteral.text).toLowerCase());
          const bareLibrary = fn.type === "identifier" &&
            (/^(?:fetch|axios)$/i.test(fnName) || injectedFetch || verbFirst || (this.imports ??= importEvidence(this.sourceText)).names.has(fnName));
          const exactRoot =
            HTTP_ROOTS.has(fnName.toLowerCase()) &&
            (bareLibrary || trustedReceiver || injectedFetch || (!!recv && GLOBAL_RECEIVERS.has(recv)));
          const trusted = exactRoot || trustedReceiver || localInstance;
          // `http.request('POST', url)` / `this.http.request('GET', url)`:
          // the verb comes first and the URL second.
          let callName = jqueryVerb ?? fnName;
          const positional = args?.namedChildren.filter((a) => a.type !== "comment") ?? [];
          // `needle('post', url, body)` spells it the same way.
          if (trusted && /^(?:request|needle)$/i.test(fnName) && positional.length > 1) {
            const verb = literalString(positional[0]!);
            if (verb && HTTP_VERBS.has(verb.toLowerCase())) {
              callName = verb.toLowerCase();
              firstArg = positional[1]!;
            }
          }
          // Amplify's REST client names the API first and the path second: `API.get("notes", `/notes/${id}`)`
          // requests that path of the endpoint the app configured under "notes".
          if (recv === "API" && HTTP_VERBS.has(callName.toLowerCase()) && positional.length > 1 && positional[0]!.type === "string" &&
            AMPLIFY_API_IMPORT.test(this.sourceText)) {
            firstArg = positional[1]!;
          }
          // `fetch(url, { method: "POST" })`, `oazapfts.fetchJson(url, oazapfts.json({ ...opts, method: "POST" }))`:
          // a client named for fetching carries its verb in the options.
          let methodParam = -1;
          if (!HTTP_VERBS.has(callName.toLowerCase())) {
            const verb = optionsMethod(positional[1]);
            if (verb) callName = verb;
            // The Fetch standard's default: `fetch(url)`, or an init literal that names no method
            // (and spreads nothing that could), is a GET — as are Nuxt's `$fetch` / `useFetch` and ofetch.
            else if (/^(?:fetch|\$fetch|ofetch|useFetch|useLazyFetch)$/i.test(fnName) && fn.type === "identifier" && (positional.length === 1 || statesNoMethod(positional[1]))) callName = "get";
            // A generated oazapfts SDK states every other verb (`oazapfts.json({ ...opts, method: "PUT" })`):
            // its `fetchJson(url, { ...opts })` / `fetchBlob` / `fetchText` with none is a GET.
            else if (recv === "oazapfts" && /^fetch(?:Json|Blob|Text)$/.test(fnName)) callName = "get";
            else if (/^fetch$/i.test(fnName) && fn.type === "identifier") methodParam = conditionalMethodParam(positional[1], node);
          }
          // openapi-generator's wrappers end `.then((request) => request(this.axios, this.basePath))`:
          // the first argument is the HTTP client itself, not a URL — the request
          // was already read where its creator builds `localVarPath`.
          // supertest's `request(app).get('/clubs')`: `request` wraps the app; the chained verb is the request.
          const supertest = fn.type === "identifier" && fnName === "request" && node.parent?.type === "member_expression" &&
            HTTP_VERBS.has(node.parent.childForFieldName("property")?.text.toLowerCase() ?? "");
          if (supertest) return;
          const clientArg = !!firstArg && /^(?:this\.)?(?:axios\w*|http(?:Client)?|client|instance)$/i.test(firstArg.text);
          let resolved = firstArg && !clientArg ? this.resolveUrlArg(firstArg) : null;
          // jQuery resolves a relative URL against the page: `$.post('budgets/reorder', …)`,
          // `$.get('rules/test/' + id)` request that app path. A bare word (`$.get('x')`) stays none.
          if (jqueryVerb && resolved && /^\.?\/?[\w.-]+(?:\/[\w.{}:$-]*)+$/.test(resolved.url) && !resolved.url.startsWith("/")) {
            resolved = { ...resolved, url: `/${resolved.url.replace(/^\.\//, "")}` };
          }
          // `fetch("data:image/svg+xml;base64,…")`, `fetch(blobUrl)` of a `blob:` literal: no request leaves the page.
          if (resolved && /^(?:data|blob):/i.test(resolved.url)) return;
          // A call-expression URL arg (a helper-built URL with no literal slash)
          // needs a STRICT HTTP signal — an exact client root (`fetch`/`axios`/…)
          // or a client member receiver (`axios.get`) — so a local data-fetcher
          // named `fetchX(localArg)` (matched by the fuzzy isHttpRoot) isn't read
          // as an HTTP call to a non-URL argument.
          const argIsCall = firstArg?.type === "call_expression";
          const strictHttp = exactRoot || trustedReceiver || localInstance;
          // An untrusted verb call (`cache.get(k)`, `cy.get(sel)`, a local
          // `put(…)` helper) has only its argument to go on, so the argument
          // must be a request path — not merely contain a slash — and the
          // receiver must not be a collection the file builds itself.
          // A client instance's first argument is its request path, relative to the base (`'auth/sign_in'`).
          const instancePath = (localInstance || importedBinding) && !!resolved && (looksLikeUrl(resolved.url) || RELATIVE_WORD.test(resolved.url));
          const urlEvidence = trusted
            ? !!resolved && (looksLikeUrl(resolved.url) || instancePath)
            : !!resolved && urlShaped(resolved.url) && !namesSourceSymbol(resolved.url) && !(recv && this.isCollectionReceiver(recv));
          // A jQuery shorthand is trusted for a URL held in a variable or built
          // by a helper, but a literal must still read as one: `$.get('x')` is not.
          const literalNonUrl = !!jqueryVerb && firstArg?.type === "string" && !urlEvidence;
          const emits = resolved != null && !literalNonUrl && (urlEvidence || (trusted && (!argIsCall || strictHttp)));
          // What no other evidence made a request is one only if the imported binding is a client instance.
          const unconfirmed = !emits && importedBinding && instancePath && !!resolved && !namesSourceSymbol(resolved.url);
          if (resolved && (emits || unconfirmed)) {
            sources.push(this.ds({
              kind: "api-call",
              name: callName,
              target: resolved.url,
              ...(resolved.alternatives?.length ? { targetAlternatives: resolved.alternatives } : {}),
              ...(resolved.alternatives?.length && resolved.choice ? { targetChoice: true as const } : {}),
              ...(unboundThisHole(node, resolved) ? { thisUnbound: true as const } : {}),
              line: node.startPosition.row + 1,
              column: node.startPosition.column,
              // Recovered env base (display only; `target` stays app-relative).
              ...(resolved.baseEnv ? { baseEnv: resolved.baseEnv } : {}),
              // The client instance (`apiClient.get(...)`): its base URL is
              // prepended by a project pass. Library roots (`axios`, `fetch`)
              // are not instances.
              ...(recvRoot && /^[A-Za-z_$][\w$]*$/.test(recvRoot) && !GLOBAL_RECEIVERS.has(recvRoot) &&
                  (!HTTP_ROOTS.has(recvRoot.toLowerCase()) || this.isClientInstance(recvRoot))
                ? { client: recvRoot }
                : {}),
              // Flag only AMBIGUOUS provenance — a conflicting binding — so a
              // later pass can drop it; literal/inferred targets stay unmarked to
              // avoid churning every existing api-call fixture.
              ...(resolved.confidence === "AMBIGUOUS"
                ? { targetConfidence: resolved.confidence }
                : {}),
              ...(unconfirmed ? { clientUnconfirmed: true as const } : {}),
              ...(methodParam >= 0 ? { methodParam } : {}),
              ...bodyOf(callName, positional, firstArg),
              ...readsFor(node, fnName),
              ...expectedFor(node, fnName),
            }));
            emittedApiCall = true;
          }
        }

        // Message queues — amqplib channel ops + kafkajs producer/consumer.
        // These are the broker endpoints of a screen→…→event trace.
        if (!emittedApiCall && fn && fn.type === "member_expression") {
          const recv = fn.childForFieldName("object")?.text ?? "";
          const mqArgs = node.childForFieldName("arguments")?.namedChildren ?? [];
          const line = node.startPosition.row + 1;
          const channelish = MQ_CHANNEL_RECEIVER_RE.test(recv);

          // Dapr SDK: `client.pubsub.publish("pubsub", "club-created", data)` publishes on the topic;
          // `server.pubsub.subscribe("pubsub", "club-created", handler)` consumes it.
          if ((fnName === "publish" || fnName === "subscribe") && /(?:^|\.)pubsub$/.test(recv) && (this.mq ??= mqEvidence(this.sourceText)).dapr) {
            const topic = literalString(mqArgs[1] ?? null);
            if (topic && DAPR_TOPIC_RE.test(topic)) {
              sources.push(this.ds(daprRow(fnName === "publish", fnName, topic, line)));
              return;
            }
          }

          // amqplib: ch.sendToQueue("tasks", buf) / ch.publish("ex", "key", buf)
          // / ch.consume("tasks", handler).
          if (fnName === "sendToQueue" || (fnName === "publish" && channelish)) {
            const routingKey = fnName === "publish" ? literalString(mqArgs[1] ?? null) : null;
            sources.push(this.ds({
              kind: "queue-publish",
              name: `AMQP: ${fnName}`,
              target: literalString(mqArgs[0] ?? null),
              ...(routingKey ? { entity: routingKey } : {}),
              line,
            }));
            return;
          }
          if (fnName === "consume" && channelish) {
            sources.push(this.ds({
              kind: "queue-consume",
              name: "AMQP: consume",
              target: literalString(mqArgs[0] ?? null),
              line,
            }));
            return;
          }

          // BullMQ / Bull: queue.add("job", data) publishes; Bull's queue.process(fn) consumes.
          if (fnName === "add" || fnName === "addBulk" || fnName === "process") {
            const mq = (this.mq ??= mqEvidence(this.sourceText));
            const queue = mq.bullQueues && recv ? mq.bullQueues.get(recv.replace(/^this\./, "")) : undefined;
            if (queue) {
              const job = fnName === "add" ? literalString(mqArgs[0] ?? null) : null;
              sources.push(this.ds({
                kind: fnName === "process" ? "queue-consume" : "queue-publish",
                name: `BullMQ: ${fnName}`,
                target: queue,
                ...(job ? { entity: job } : {}),
                line,
              }));
              return;
            }
          }
          // Phoenix channels: channel.push("event", …) publishes; channel.on("event", handler) consumes.
          if (fnName === "push" || fnName === "on") {
            const phx = (this.mq ??= mqEvidence(this.sourceText)).phoenixChannels;
            const leaf = recv.replace(/^this\./, "");
            const event = literalString(mqArgs[0] ?? null);
            if (phx && event && !event.startsWith("phx_") && /^[A-Za-z_$][\w$]*$/.test(leaf) && (phx.has(leaf) || PHOENIX_CHANNEL_RECEIVER_RE.test(leaf))) {
              const topic = phx.get(leaf);
              sources.push(this.ds({ kind: fnName === "push" ? "queue-publish" : "queue-consume", name: `Phoenix.Channel: ${fnName}`, target: event, ...(topic ? { topic } : {}), line }));
              return;
            }
          }
          // Socket.IO: socket.emit("event", …) publishes; socket.on("event", handler) consumes.
          if (fnName === "emit" || fnName === "on" || fnName === "once") {
            // `socket.on("a", f).on("b", g)`: each link of the chain listens on the same socket.
            const root = memberRoot(fn) ?? onChainRoot(fn) ?? (fnName === "emit" ? socketTarget(fn) : null);
            const event = literalString(mqArgs[0] ?? null);
            // A wrapper emitting the event its caller names (`clientSend(event, room) { this.server.to(room).emit(event) }`):
            // the channel is that parameter, filled at each call site by core.
            const channelParameter = !event && fnName === "emit" && mqArgs[0]?.type === "identifier" && enclosingParameters(node).has(mqArgs[0].text) ? mqArgs[0].text : null;
            if (root && channelParameter && SOCKET_RECEIVER_RE.test(root) && (this.mq ??= mqEvidence(this.sourceText)).socketIo) {
              sources.push(this.ds({ kind: "queue-publish", name: "Socket.IO: emit", target: null, channelParameter, line }));
              return;
            }
            if (root && event && SOCKET_RECEIVER_RE.test(root) && !SOCKET_IO_RESERVED.has(event) && (this.mq ??= mqEvidence(this.sourceText)).socketIo) {
              sources.push(this.ds({
                kind: fnName === "emit" ? "queue-publish" : "queue-consume",
                name: `Socket.IO: ${fnName}`,
                target: event,
                // A link of a chain is on the line of its own `.on`.
                line: (fn.childForFieldName("property")?.startPosition.row ?? line - 1) + 1,
              }));
              return;
            }
          }

          // NestJS events: `this.eventEmitter.emit("order.created", payload)`.
          const mqev = (this.mq ??= mqEvidence(this.sourceText));
          if (fnName === "emit" && mqev.nestEvents && /eventEmitter|eventBus/i.test(recv)) {
            const event = literalString(mqArgs[0] ?? null);
            if (event) {
              sources.push(this.ds({ kind: "queue-publish", name: "NestJS: emit", target: event, line }));
              return;
            }
          }
          // An in-process emitter: `bus.emit("order.created", o)` publishes, `bus.on("order.created", fn)` consumes.
          if (fnName === "emit" || fnName === "on" || fnName === "once" || fnName === "addListener") {
            // `eventBus.on("a", f).on("b", g)`: each link of the chain listens on the same emitter.
            const chained = fnName !== "emit" ? onChainRoot(fn) : null;
            const onRecv = chained && fn.childForFieldName("object")?.type === "call_expression" ? chained : recv;
            const root = memberRoot(fn) ?? onRecv;
            const event = literalString(mqArgs[0] ?? null);
            const leafRecv = onRecv.replace(/^this\./, "");
            const emitterLike = mqev.emitters.has(onRecv) || mqev.emitters.has(leafRecv) || EMITTER_NAME_RE.test(leafRecv);
            if (event && emitterLike && !NOT_A_CHANNEL_RE.test(root) && !(fnName !== "emit" && mqArgs.length < 2)) {
              // A subscription is on the line of its own `.on` (each link of a chain has its own).
              const at = fnName !== "emit" ? (fn.childForFieldName("property")?.startPosition.row ?? line - 1) + 1 : line;
              sources.push(this.ds({ kind: fnName === "emit" ? "queue-publish" : "queue-consume", name: `EventEmitter: ${fnName}`, target: event, line: at }));
              return;
            }
            // A typed manager subscribing to several events at once: `events.on({ ClubUpdate: refresh, AuthLogout: () => … })`.
            if (fnName !== "emit" && emitterLike && !NOT_A_CHANNEL_RE.test(root) && mqArgs.length === 1 && mqArgs[0]!.type === "object") {
              const keyed = mqArgs[0]!.namedChildren.filter((p) => p.type === "pair" || p.type === "shorthand_property_identifier" || p.type === "method_definition");
              for (const p of keyed) {
                const key = p.type === "shorthand_property_identifier" ? p.text : (p.childForFieldName("key") ?? p.childForFieldName("name"))?.text.replace(/^['"]|['"]$/g, "");
                if (key && /^[\w:.-]+$/.test(key)) sources.push(this.ds({ kind: "queue-consume", name: `EventEmitter: ${fnName}`, target: key, line: p.startPosition.row + 1 }));
              }
              if (keyed.length > 0) return;
            }
          }
          // Redis pub/sub: `pub.publish("orders", msg)` / `sub.subscribe("orders", …)`, in a file that imports a client.
          if (mqev.redis && (fnName === "publish" || fnName === "subscribe" || fnName === "psubscribe" || fnName === "sSubscribe")) {
            const channel = literalString(mqArgs[0] ?? null);
            if (channel) {
              sources.push(this.ds({ kind: fnName === "publish" ? "queue-publish" : "queue-consume", name: `Redis: ${fnName}`, target: channel, line }));
              return;
            }
          }
          // MQTT: `client.publish("stadium/score", msg)` / `client.subscribe("stadium/+" | [topics])`, in a file that imports a client.
          if (mqev.mqtt && (fnName === "publish" || fnName === "subscribe")) {
            const first = mqArgs[0];
            const topics = first?.type === "array" ? first.namedChildren.map((t) => this.mqttTopic(t)) : [this.mqttTopic(first ?? null)];
            if (topics.length > 0 && topics.every((t): t is MqttTopic => !!t)) {
              for (const topic of topics) sources.push({ ...this.ds({ kind: fnName === "publish" ? "queue-publish" : "queue-consume", name: `MQTT: ${fnName}`, target: topic.target, line }), ...(topic.ref ? { targetRef: topic.ref } : {}), topicSyntax: "mqtt" });
              return;
            }
          }
          // `client.on('message', (topic, msg) => …)`: the handler of every topic the same client subscribes to —
          // a consume row on each, at the handler's own line, so the calls it makes are the consumer's.
          if (mqev.mqtt && (fnName === "on" || fnName === "once") && ["message", "messageBuffer"].includes(literalString(mqArgs[0] ?? null) ?? "") && mqArgs.length >= 2 && recv) {
            const topics = this.subscribedTopics(recv);
            if (topics.length > 0) {
              const handlerNode = mqArgs[1]!;
              const handler = handlerNode.type === "identifier" ? handlerNode.text : undefined;
              const at = (fn.childForFieldName("property")?.startPosition.row ?? line - 1) + 1;
              for (const topic of topics) sources.push({ ...this.ds({ kind: "queue-consume", name: "MQTT: message", target: topic.target, line: at }), ...(topic.ref ? { targetRef: topic.ref } : {}), topicSyntax: "mqtt", ...(handler ? { handler } : {}) });
              return;
            }
          }
          // AWS SDK v2: `sqs.sendMessage({ QueueUrl })`, `sns.publish({ TopicArn })`; sqs-consumer `Consumer.create({ queueUrl })`.
          const v2 = AWS_V2_METHODS.get(fnName) ?? (fnName === "publish" && /sns/i.test(recv) ? { kind: "queue-publish" as const, key: "TopicArn", name: "SNS: publish" } : undefined);
          if (v2 && mqArgs[0]?.type === "object") {
            const target = queueTarget(objectPropValue(mqArgs[0], v2.key));
            if (target) {
              sources.push(this.ds({ kind: v2.kind, name: v2.name, target, line }));
              return;
            }
          }
          if (fnName === "create" && recv === "Consumer" && mqArgs[0]?.type === "object") {
            const target = queueTarget(objectPropValue(mqArgs[0], "queueUrl"));
            if (target) {
              sources.push(this.ds({ kind: "queue-consume", name: "SQS: consumer", target, line }));
              return;
            }
          }

          // kafkajs: producer.send({ topic, messages }) /
          // consumer.subscribe({ topic } | { topics: [...] }).
          const descriptor = mqArgs[0]?.type === "object" ? mqArgs[0]! : null;
          if (descriptor && fnName === "send" && MQ_PRODUCER_RECEIVER_RE.test(recv)) {
            const topic = literalString(objectPropValue(descriptor, "topic"));
            if (topic) {
              sources.push(this.ds({ kind: "queue-publish", name: "Kafka: send", target: topic, line }));
              return;
            }
          }
          if (descriptor && fnName === "subscribe" && MQ_CONSUMER_RECEIVER_RE.test(recv)) {
            const topics: string[] = [];
            const single = literalString(objectPropValue(descriptor, "topic"));
            if (single) topics.push(single);
            const list = objectPropValue(descriptor, "topics");
            if (list?.type === "array") {
              for (const el of list.namedChildren) {
                const t = literalString(el);
                if (t) topics.push(t);
              }
            }
            for (const topic of topics) {
              sources.push(this.ds({ kind: "queue-consume", name: "Kafka: subscribe", target: topic, line }));
            }
            if (topics.length > 0) return;
          }
        }

        // React state hooks
        if (STATE_HOOKS.has(fnName)) {
          sources.push(this.ds({
            kind: "state",
            name: fnName,
            target: null,
            line: node.startPosition.row + 1,
          }));
        }

        // React useEffect — scan callback for calls
        if (fnName === "useEffect" || fnName === "useLayoutEffect") {
          sources.push(this.ds({
            kind: "state",
            name: fnName,
            target: null,
            calls: getCallbackCalls(node),
            line: node.startPosition.row + 1,
          }));
        }

        // Context hooks
        if (CONTEXT_HOOKS.has(fnName)) {
          const args = node.childForFieldName("arguments");
          const target = args?.child(1)?.text ?? null;
          sources.push(this.ds({
            kind: "context",
            name: fnName,
            target,
            line: node.startPosition.row + 1,
          }));
        }

        // Store hooks
        if (STORE_HOOKS.has(fnName)) {
          sources.push(this.ds({
            kind: "store",
            name: fnName,
            target: null,
            line: node.startPosition.row + 1,
          }));
          // SWR's key IS the request: `useSWR('/api/user', fetcher)` hands the
          // key to a fetcher that takes it as a parameter, so the URL is only
          // ever visible here. (A react-query key is a cache label, not a URL —
          // its request is in `queryFn`, which the call graph already follows.)
          if (fnName === "useSWR" || fnName === "useSWRImmutable") {
            let key = node.childForFieldName("arguments")?.namedChildren[0] ?? null;
            if (key?.type === "array") key = key.namedChildren[0] ?? null; // useSWR(['/api/x', token], …)
            const resolved = key ? this.resolveUrlArg(key) : null;
            if (resolved && looksLikeUrl(resolved.url)) {
              sources.push(this.ds({
                kind: "api-call",
                name: "GET",
                target: resolved.url,
                line: node.startPosition.row + 1,
                column: node.startPosition.column,
                ...(resolved.baseEnv ? { baseEnv: resolved.baseEnv } : {}),
              }));
            }
          }
        }

        // Vue Composition API reactive sources
        if (VUE_COMPOSITION_SOURCES.has(fnName)) {
          sources.push(this.ds({
            kind: "state",
            name: fnName,
            target: null,
            line: node.startPosition.row + 1,
          }));
        }

        // Vue watchers — scan callback for calls
        if (VUE_WATCHERS.has(fnName)) {
          const args = node.childForFieldName("arguments");
          const target = args?.child(1)?.text ?? null;
          sources.push(this.ds({
            kind: "state",
            name: fnName,
            target,
            calls: getCallbackCalls(node),
            line: node.startPosition.row + 1,
          }));
        }

        // Vue lifecycle hooks — scan callback for calls
        if (VUE_LIFECYCLE.has(fnName)) {
          sources.push(this.ds({
            kind: "state",
            name: fnName,
            target: null,
            calls: getCallbackCalls(node),
            line: node.startPosition.row + 1,
          }));
        }

        // Vue <script setup> compiler macros
        if (VUE_MACROS.has(fnName)) {
          // `defineProps({ title, … })` declares the component's props: one row each, by name.
          const props = fnName === "defineProps" ? declaredProps(node) : [];
          for (const name of props.length > 0 ? props : [fnName]) {
            sources.push(this.ds({
              kind: "prop",
              name,
              target: null,
              line: node.startPosition.row + 1,
            }));
          }
        }

        // ORM calls — prisma.user.findMany(), userRepo.save(user), Model.findOne()
        // Record the full receiver chain (`prisma.user.findUnique`) as the name so
        // the model/table (`user`) is visible and the import-index enrichment can
        // resolve `target` from the root identifier (`prisma` → its db module).
        // Veto: a `find` whose first argument is a function is `Array.prototype.find`
        // on a PascalCase-named collection (`const Product = […]; Product.find(p => …)`),
        // not a Mongoose query (whose first arg is a filter object/id) — see isOrmCall.
        // Kysely: the table is the string the clause verb takes —
        // `this.db.selectFrom('asset')`, `.insertInto('asset_exif')`,
        // `.updateTable('user')`, `.deleteFrom('session')` (an alias
        // `'asset as a'` is cut). The chain's root is usually `this.db`, which
        // no root-name rule trusts, and the verbs are Kysely's alone — so the
        // table literal is the evidence.
        const kyselyArg = fnName && KYSELY_TABLE_VERBS.has(fnName) ? literalString(node.childForFieldName("arguments")?.namedChildren[0] ?? null) : null;
        const kyselyMatch = kyselyArg ? /^([A-Za-z_]\w*(?:\.\w+)*)(?:\s+as\s+\w+)?$/.exec(kyselyArg) : null;
        // A common table expression the query defines (`.with('today', (qb) => …).selectFrom('today')`) is no table.
        // Only read: an insert, update or delete names a table even where a CTE shares its name
        // (`.with('club', (db) => db.insertInto('club')…)`).
        const cteRead = fnName === "selectFrom" && kyselyMatch && (this.kyselyCtes ??= new Set([...this.sourceText.matchAll(/\.with(?:Recursive)?\s*\(\s*['"`](\w+)/g)].map((m) => m[1]!))).has(kyselyMatch[1]!);
        const kysely = kyselyMatch && !cteRead ? kyselyMatch : null;
        // Raw SQL to a driver: `pool.query("SELECT … FROM todos")`. The
        // statement names the table, whatever the receiver is called.
        const rawSql = !emittedApiCall && fnName && RAW_SQL_VERBS.has(fnName)
          ? rawSqlAccess(node.childForFieldName("arguments")?.namedChildren[0] ?? null)
          : null;
        // A client built from an SDK: a vector store's collection operations
        // are its data access; any other SDK (`openai.embeddings.create`, an
        // MCP `client.callTool`) is not a database, whatever its verbs.
        const sdk = !emittedApiCall && fn?.type === "member_expression" && ormChain ? this.clientKind(ormChain) : null;
        // Astro content collections: `getCollection('clubs')`, `getEntry('clubs', id)` from `astro:content` read the collection.
        if (fn?.type === "identifier" && (fnName === "getCollection" || fnName === "getEntry" || fnName === "getEntries") && this.sourceText.includes("astro:content")) {
          const collection = literalString(node.childForFieldName("arguments")?.namedChildren[0] ?? null);
          if (collection && /^[\w-]+$/.test(collection)) {
            sources.push(this.ds({ kind: "database", name: `astro.content.${fnName}`, target: collection, entity: collection, line: node.startPosition.row + 1, access: "read" }));
            return;
          }
        }
        if (sdk === "vector") {
          const op = vectorStoreAccess(fnName, node);
          if (op) {
            sources.push(this.ds({
              kind: "database",
              name: ormChain!,
              target: op.collection,
              ...(op.collection ? { entity: op.collection } : {}),
              line: node.startPosition.row + 1,
              access: op.access,
            }));
          }
          return;
        }
        if (sdk === "sdk") return;
        // Supabase: `supabase.from("posts").select(…)` — the table is the
        // argument, the access the verb chained after it.
        const supabase = !emittedApiCall && !rawSql && fnName === "from" ? supabaseTable(node, fn) : null;
        if (supabase) {
          sources.push(this.ds({
            kind: "database",
            name: `supabase.from.${supabase.verb ?? "query"}`,
            target: supabase.table,
            entity: supabase.table,
            line: node.startPosition.row + 1,
            ...(supabase.access ? { access: supabase.access } : {}),
          }));
        } else if (rawSql) {
          // A chain split over lines (`db\n  .prepare(…)`) reads as one name.
          this.rawSqlRows(rawSql, ormChain ?? fnName!, node, sources);
        } else if (!emittedApiCall && kysely) {
          const table = kysely[1]!.split(".").pop()!;
          sources.push(this.ds({
            kind: "database",
            name: ormChain ?? `kysely.${fnName}`,
            target: table,
            entity: table,
            line: node.startPosition.row + 1,
            access: fnName === "selectFrom" ? "read" : "write",
          }));
        } else if (!emittedApiCall && ormChain && fnName && DOCUMENT_WRITES.has(fnName) && /^[a-z_$][\w$]*\.\w+$/.test(ormChain) && localDocumentModel(node, ormChain.split(".")[0]!)) {
          // `const club = await Club.findById(id); … await club.save()`: the document's model is written.
          const model = localDocumentModel(node, ormChain.split(".")[0]!)!;
          sources.push(this.ds({ kind: "database", name: ormChain, target: model, entity: model, line: node.startPosition.row + 1, access: "write" }));
        } else if (
          !emittedApiCall &&
          ormChain &&
          isOrmCall(ormChain) &&
          !isHandleValueCall(ormChain, node) &&
          // `items.find(x => …)` is an array's; `signal.update(v => …)` an Angular signal's (or a store's).
          !((fnName === "find" || fnName === "update") && firstArgIsFunction(node)) &&
          // A later link of a Kysely chain (`.values(…)`, `.returningAll()`) is the clause verb's access, already read.
          !/\.(?:selectFrom|insertInto|updateTable|deleteFrom|replaceInto|mergeInto)\s*\(/.test(ormChain) &&
          this.hasOrmEvidence(ormChain)
        ) {
          const access = fnName ? ormAccessKind(fnName) : undefined;
          const table = drizzleTable(node, fnName);
          const whereFields = ormWhereFields(node, fnName);
          sources.push(this.ds({
            kind: "database",
            name: ormChain,
            target: null,
            ...(table ? { entity: table } : {}),
            ...(SCHEMA_API_HEAD.test(chainHead(ormChain)) ? { receiverIsInstance: true } : {}),
            line: node.startPosition.row + 1,
            ...(access ? { access } : {}),
            ...(whereFields ? { whereFields } : {}),
          }));
        }
      }
    }

    // HTTP request-descriptor object literal: { method: "GET", url: "/api/x" }.
    // Covers axios-config calls and code-generated clients (e.g. Kubb) where the
    // endpoint literal lives in a `url` property rather than a string argument —
    // including the URL-builder helper `{ method, url: `/api/x` }` whose value is
    // referenced indirectly at the call site.
    if (type === "object" && !this.isHttpResourceOptions(node)) {
      // `type` is jQuery's spelling of the method (`$.ajax({ type: 'POST', url })`);
      // either only counts when its value IS an HTTP verb.
      const verb = heldLiteral(node, "method") ?? literalString(objectPropValue(node, "type"));
      // …or the verb is the call the descriptor is handed to: hey-api's
      // generated `(options.client ?? client).post({ url: '/x', ...options })`.
      // The call the descriptor is handed to: written in its arguments, or a `const` holding it handed on
      // (`const ajaxOptions = { url, method }; createAjaxRequest(ajaxOptions)`).
      const handedTo = node.parent?.type === "arguments" ? node.parent.parent : objectHandedTo(node);
      const callee = handedTo ? calleeLeaf(handedTo.childForFieldName("function") ?? null) : null;
      const method = verb && HTTP_VERBS.has(verb.toLowerCase())
        ? verb.toLowerCase()
        : callee && HTTP_VERBS.has(callee.toLowerCase()) && objectPropValue(node, "url")
          ? callee.toLowerCase()
          : null;
      // `method: id ? 'PUT' : 'POST'` beside a URL one condition on the same test picks
      // (`const requestUrl = id ? `${url}/${id}` : url`): one request per arm, the verb paired with its URL.
      const paired = method ? null : this.conditionalRequests(node);
      if (paired && !hasProp(node, "handler") && !this.inRtkQuery(node)) {
        for (const arm of paired) {
          sources.push(this.ds({ kind: "api-call", name: arm.verb, target: arm.url, line: node.startPosition.row + 1, column: node.startPosition.column }));
        }
      }
      // `path` is Node's `http.request({ method, path })` — trusted only beside a
      // verb, because a router location (`router.push({ path, params })`) has one too.
      const urls = paired ? [] : this.descriptorUrls(node, "url");
      // A `path` descriptor (`{ method, path }`, `{ path, type: "delete" }`) is
      // also a route table entry, a mock or a menu item; it is a request only
      // when it is handed to an HTTP client (`http.request({ method, path })`).
      if (urls.length === 0 && method && this.passedToHttpClient(node)) urls.push(...this.descriptorUrls(node, "path"));
      const url = urls[0] ?? null;
      // A `method` sibling distinguishes a real request descriptor
      // (`{ method, url }`) from query/mutation cache keys and other metadata
      // objects that merely carry a `url` (`[{ url }] as const`). Without one,
      // a descriptor handed to a call with request-shaped company
      // (`createAjaxRequest({ url: '/calendar', data })`) is still a request —
      // a GET by jQuery's default, left unnamed so the linker matches on path.
      // A `handler` makes it the opposite: an inbound route config
      // (`fastify.route({ method, url, handler })`).
      // An RTK Query endpoint's `{ url, method }` is the endpoint's own row (rtkCall).
      if (url && !hasProp(node, "handler") && !this.inRtkQuery(node)) {
        const requestShaped =
          !method &&
          handedTo !== null &&
          (looksLikeUrl(url) || isParamHole(url, node)) &&
          // A local handed on (`createMatch(form)`) takes the callee's word for it: its keys alone may be a record's.
          ((node.parent?.type === "arguments" && REQUEST_KEYS.some((k) => hasProp(node, k))) || isJQueryAjax(handedTo.childForFieldName("function") ?? null) ||
            // Handed to a function named for a request (`request<T>({ url })`, `apiRequest({ url })`).
            REQUEST_CALLEE_RE.test(callee ?? ""));
        if (method || requestShaped) {
          // The instance the descriptor is handed to (`apiClient.get({ url })`,
          // hey-api's `(options?.client ?? client).get(…)`): its base is prepended later.
          const callFn = handedTo?.childForFieldName("function") ?? null;
          const client = callFn?.type === "member_expression" ? memberRoot(callFn) : null;
          const descriptorBody = objectPropValue(node, "data") ?? objectPropValue(node, "json") ?? objectPropValue(node, "body");
          const descriptorSchema = descriptorBody ? bodySchema(descriptorBody) : null;
          const pathValues = spreadPathValues(node, url);
          sources.push(this.ds({
            kind: "api-call",
            name: method ?? "request",
            target: url,
            line: node.startPosition.row + 1,
            column: node.startPosition.column,
            ...(descriptorSchema ? { requestBody: descriptorSchema } : {}),
            ...(pathValues ? { pathValues } : {}),
            ...(urls.length > 1 ? { targetAlternatives: urls.slice(1) } : {}),
            ...(client && !HTTP_ROOTS.has(client.toLowerCase()) && !GLOBAL_RECEIVERS.has(client) ? { client } : {}),
          }));
        }
      }
    }

    // A generated OpenAPI client's operation (see generated-clients.ts).
    if (type === "variable_declarator" && this.generatedClient) {
      const op = generatedClientCall(node);
      if (op) sources.push(op);
    }

    // process.env access
    if (type === "member_expression") {
      const obj = node.childForFieldName("object");
      if (obj?.text === "process.env" || obj?.text === "import.meta.env") {
        const prop = node.childForFieldName("property");
        sources.push(this.ds({
          kind: "env",
          name: prop?.text ?? "ENV",
          target: node.text,
          line: node.startPosition.row + 1,
        }));
      }
    }
  }
}

/**
 * String/template literal text of a value node, unwrapping TS expression
 * wrappers (`url: `/api/x` as const`, `(...)`, `...!`). Returns null when the
 * value isn't a literal (e.g. `url: getXUrl().url.toString()`).
 */
function literalString(node: Node | null): string | null {
  return sharedLiteralString(node, { holes: true, replace: true });
}

/** Value node of `obj`'s property named `key` (handles bare and quoted keys). */
/**
 * The literal HTTP verb in a request's options argument — an object, or a
 * helper call wrapping one (`json({ ...opts, method: "POST" })`) — else null.
 */
/** Verbs whose second argument is the body (`axios.post(url, data)`); `get`/`delete` take config there. */
const BODY_VERBS = new Set(["post", "put", "patch"]);

/**
 * The body a call states: the second argument of a body verb on a client
 * (`axios.post(url, data, config)`), or `body`/`data`/`json` in fetch-style
 * options (`fetch(url, { method: "POST", body: JSON.stringify(dto) })`).
 */
function bodyOf(verb: string, positional: readonly Node[], urlArg: Node | null): { requestBody?: JsonSchemaNode } {
  // Node wrappers are fresh per access: compare positions, not identity.
  const i = urlArg ? positional.findIndex((p) => p.startIndex === urlArg.startIndex) : 0;
  const after = positional[i + 1];
  if (!after) return {};
  let value: Node | null = null;
  if (BODY_VERBS.has(verb.toLowerCase()) && !isOptionsObject(after)) value = after;
  else if (after.type === "object") value = objectPropValue(after, "body") ?? objectPropValue(after, "data") ?? objectPropValue(after, "json");
  const schema = value ? bodySchema(value) : null;
  return schema ? { requestBody: schema } : {};
}

/** A fetch-style options object (`{ method, headers, body }`) rather than a body. */
function isOptionsObject(n: Node): boolean {
  return n.type === "object" && ["method", "headers", "body", "credentials", "signal"].some((k) => hasProp(n, k)) && !hasProp(n, "data");
}

/**
 * A request body's schema from what the source states: an object literal
 * (through `JSON.stringify(…)`, a local `const` initializer, `as` casts),
 * typed by its literal values; anything else yields null. A spread makes the
 * object open; a value that cannot be typed is `{}`.
 */
function bodySchema(n: Node, depth = 0): JsonSchemaNode | null {
  if (depth > 4) return {};
  let v: Node = n;
  while (v.type === "parenthesized_expression" || v.type === "as_expression" || v.type === "satisfies_expression" || v.type === "non_null_expression") {
    const inner = v.namedChild(0);
    if (!inner) return null;
    v = inner;
  }
  if (v.type === "call_expression" && v.childForFieldName("function")?.text === "JSON.stringify") {
    const inner = v.childForFieldName("arguments")?.namedChildren[0];
    return inner ? bodySchema(inner, depth + 1) : null;
  }
  if (v.type === "identifier") {
    const init = localInitializer(v);
    return init && init.type === "object" ? bodySchema(init, depth + 1) : null;
  }
  if (v.type !== "object") return null;
  const properties: Record<string, JsonSchemaNode> = {};
  let open = false;
  for (const c of v.namedChildren) {
    if (c.type === "shorthand_property_identifier") properties[c.text] = typeOfValue(localInitializer(c), depth);
    else if (c.type === "pair") {
      const k = c.childForFieldName("key");
      const key = k ? (k.type === "string" ? stripQuotes(k.text) : k.type === "property_identifier" ? k.text : null) : null;
      if (key) properties[key] = typeOfValue(c.childForFieldName("value"), depth);
      else open = true;
    } else if (c.type === "spread_element") open = true;
  }
  return { type: "object", properties, ...(open ? { additionalProperties: true } : {}) };
}

/** A literal value's schema; `{}` for what the source does not type. */
function typeOfValue(v: Node | null, depth: number): JsonSchemaNode {
  if (!v) return {};
  switch (v.type) {
    case "string":
    case "template_string":
      return { type: "string" };
    case "number":
      return /[.eE]/.test(v.text) ? { type: "number" } : { type: "integer" };
    case "true":
    case "false":
      return { type: "boolean" };
    case "null":
      return { nullable: true };
    case "array": {
      const first = v.namedChildren[0];
      return { type: "array", ...(first ? { items: typeOfValue(first, depth + 1) } : {}) };
    }
    case "object":
      return bodySchema(v, depth + 1) ?? {};
    default:
      return {};
  }
}

/** The initializer of a `const`/`let` of this name declared in an enclosing scope before `at`. */
function localInitializer(at: Node): Node | null {
  const name = at.text;
  for (let p: Node | null = at.parent; p; p = p.parent) {
    if (!FUNCTION_SCOPES.has(p.type) && p.type !== "program" && p.type !== "statement_block") continue;
    for (const stmt of p.type === "statement_block" || p.type === "program" ? p.namedChildren : p.childForFieldName("body")?.namedChildren ?? []) {
      if (stmt.startIndex >= at.startIndex) break;
      if (stmt.type !== "lexical_declaration" && stmt.type !== "variable_declaration") continue;
      for (const d of stmt.namedChildren) {
        if (d.type === "variable_declarator" && d.childForFieldName("name")?.text === name) return d.childForFieldName("value");
      }
    }
  }
  return null;
}

/**
 * The literal string an object's `key` property holds: written inline (`method: "POST"`), or held by a
 * `const` the file declares in an enclosing scope (`const verb = "POST"; { method: verb }`, `{ method }`).
 * A parameter, a `let` or a computed value is not followed.
 */
function heldLiteral(obj: Node, key: string): string | null {
  const value = objectPropValue(obj, key);
  const inline = literalString(value);
  if (inline !== null) return inline;
  const ref = value?.type === "identifier" ? value : obj.namedChildren.find((c) => c.type === "shorthand_property_identifier" && c.text === key) ?? null;
  if (!ref) return null;
  // A parameter of the same name between the use and the declaration shadows it.
  if (declaredParamInScope(ref.text, ref)) return null;
  const init = localInitializer(ref);
  const decl = init?.parent;
  if (!init || decl?.type !== "variable_declarator" || !/^const\b/.test(decl.parent?.text ?? "")) return null;
  return literalString(init);
}

function constObjectLiteral(ref: Node): Node | null {
  if (declaredParamInScope(ref.text, ref)) return null;
  const init = localInitializer(ref);
  const decl = init?.parent;
  if (init?.type !== "object" || decl?.type !== "variable_declarator" || !/^const\b/.test(decl.parent?.text ?? "")) return null;
  return init.namedChildren.some((c) => c.type === "spread_element") ? null : init;
}

function optionsMethod(arg: Node | undefined): string | null {
  let obj = arg ?? null;
  if (obj?.type === "call_expression") obj = obj.childForFieldName("arguments")?.namedChildren[0] ?? null;
  // `const opts = { method: "DELETE" }; fetch(url, opts)`: a `const` object literal of the scope, with no spread
  // that could bring another method; a parameter or a `let` is not followed.
  if (obj?.type === "identifier") obj = constObjectLiteral(obj);
  if (obj?.type !== "object") return null;
  const verb = heldLiteral(obj, "method");
  return verb && HTTP_VERBS.has(verb.toLowerCase()) ? verb.toLowerCase() : null;
}

/**
 * The test of the one conditional a URL value takes its arms from: a ternary written in place, or a local the
 * value opens with or is (`requestUrl`, `` `${requestUrl}?…` ``) whose initializer is one.
 */
function urlCondition(v: Node): string | null {
  const n = unwrapExpression(v);
  if (!n) return null;
  if (n.type === "ternary_expression") return n.childForFieldName("condition")?.text ?? null;
  const head = n.type === "identifier" ? n
    : n.type === "template_string" && n.namedChildren[0]?.type === "template_substitution" && n.namedChildren[0].startIndex === n.startIndex + 1
      ? n.namedChildren[0].namedChild(0)
      : null;
  if (head?.type !== "identifier" || declaredParamInScope(head.text, head)) return null;
  const init = unwrapExpression(localInitializer(head));
  return init?.type === "ternary_expression" ? init.childForFieldName("condition")?.text ?? null : null;
}

/**
 * The call a `const` object literal is handed to whole, in the scope that declares it
 * (`const ajaxOptions = { url, method }; createAjaxRequest(ajaxOptions)`): the first such call after the
 * declaration. Null for an object with a spread (it could bring another URL or method), a `let`, or none.
 */
function objectHandedTo(obj: Node): Node | null {
  const decl = obj.parent;
  if (decl?.type !== "variable_declarator" || decl.childForFieldName("value")?.id !== obj.id) return null;
  if (!/^const\b/.test(decl.parent?.text ?? "") || obj.namedChildren.some((c) => c.type === "spread_element")) return null;
  const name = decl.childForFieldName("name");
  if (name?.type !== "identifier") return null;
  let scope: Node | null = decl.parent;
  while (scope && !FUNCTION_SCOPES.has(scope.type) && scope.type !== "statement_block" && scope.type !== "program") scope = scope.parent;
  if (!scope) return null;
  const calls = callsHanded(obj.tree).get(name.text) ?? [];
  for (let at = firstAfter(calls, decl.endIndex); at < calls.length && calls[at]!.startIndex < scope.endIndex; at++) {
    if (!declaredParamInScope(name.text, calls[at]!)) return calls[at]!;
  }
  return null;
}

const storedByCallee = new WeakMap<Node["tree"], Map<string, Node[]>>();

/** What the `this.<name>.set(value)` calls of a file store, by the callee without its white space, in source order. */
function storedValues(tree: Node["tree"]): Map<string, Node[]> {
  let stored = storedByCallee.get(tree);
  if (!stored) {
    storedByCallee.set(tree, (stored = new Map()));
    for (const call of tree.rootNode.descendantsOfType("call_expression")) {
      const callee = call.childForFieldName("function");
      const value = call.childForFieldName("arguments")?.namedChildren[0];
      if (!value || callee?.type !== "member_expression" || callee.childForFieldName("property")?.text !== "set") continue;
      const name = callee.text.replace(/\s+/g, "");
      const known = stored.get(name);
      if (known) known.push(value);
      else stored.set(name, [value]);
    }
  }
  return stored;
}

const handedCalls = new WeakMap<Node["tree"], Map<string, Node[]>>();

/** The calls of a file by the plain names among their arguments, in source order. */
function callsHanded(tree: Node["tree"]): Map<string, Node[]> {
  let calls = handedCalls.get(tree);
  if (!calls) {
    handedCalls.set(tree, (calls = new Map()));
    for (const call of tree.rootNode.descendantsOfType("call_expression")) {
      const args = call.childForFieldName("arguments")?.namedChildren ?? [];
      for (const name of new Set(args.filter((a) => a.type === "identifier").map((a) => a.text))) {
        const known = calls.get(name);
        if (known) known.push(call);
        else calls.set(name, [call]);
      }
    }
  }
  return calls;
}

/** Where the first of these nodes stands that begins after `end`. */
function firstAfter(nodes: readonly Node[], end: number): number {
  let low = 0;
  for (let high = nodes.length; low < high; ) {
    const middle = (low + high) >> 1;
    if (nodes[middle]!.startIndex > end) high = middle;
    else low = middle + 1;
  }
  return low;
}

/**
 * The position of the enclosing function's parameter an init literal spreads its method from only when the caller
 * gave one (`{ ...(method === undefined ? {} : { method }), credentials }`), else -1. The literal states no other
 * method and no other spread; a parameter with a default is never undefined, so it does not count. A caller
 * that omits it makes the Fetch standard's request: a GET.
 */
function conditionalMethodParam(init: Node | undefined, call: Node): number {
  if (init?.type !== "object" || hasProp(init, "method")) return -1;
  const armsOf = (spread: Node): { ternary: Node; arms: Array<Node | null> } | null => {
    const ternary = unwrapExpression(spread.namedChild(0));
    if (ternary?.type !== "ternary_expression") return null;
    const arms = [ternary.childForFieldName("consequence"), ternary.childForFieldName("alternative")].map((a) => unwrapExpression(a));
    return arms.every((a) => a?.type === "object") ? { ternary, arms } : null;
  };
  let methodSpread: { ternary: Node; arms: Array<Node | null> } | null = null;
  for (const spread of init.namedChildren.filter((c) => c.type === "spread_element")) {
    const parts = armsOf(spread);
    // Any other spread must be a conditional of objects too, none of them bringing a method.
    if (!parts) return -1;
    if (parts.arms.some((a) => a !== null && hasProp(a, "method"))) {
      if (methodSpread) return -1;
      methodSpread = parts;
    }
  }
  if (!methodSpread) return -1;
  const { ternary, arms } = methodSpread;
  const empty = arms.filter((a) => a!.namedChildren.length === 0);
  const stated = arms.filter((a) => a!.namedChildren.length === 1);
  if (empty.length !== 1 || stated.length !== 1) return -1;
  const member = stated[0]!.namedChildren[0]!;
  const value = member.type === "shorthand_property_identifier" ? member : member.type === "pair" && member.childForFieldName("key")?.text === "method" ? member.childForFieldName("value") : null;
  if (value?.type !== "identifier" && value?.type !== "shorthand_property_identifier") return -1;
  if (member.type === "shorthand_property_identifier" && member.text !== "method") return -1;
  const name = value.text;
  const condition = ternary.childForFieldName("condition")?.text.replace(/\s+/g, "") ?? "";
  if (!condition.includes(name)) return -1;
  const fn = enclosingFunctionNode(call);
  const formal = fn?.childForFieldName("parameters")?.namedChildren.filter((p): p is Node => !!p && p.type !== "comment") ?? [];
  return formal.findIndex((p) => (p.childForFieldName("pattern") ?? p).text === name && p.childForFieldName("value") === null);
}

/** An init object literal with no `method` and no spread that could bring one. */
function statesNoMethod(arg: Node | undefined): boolean {
  return arg?.type === "object" && !hasProp(arg, "method") && !arg.namedChildren.some((c) => c.type === "spread_element");
}

/** Whether an object literal has this key, as a pair or a shorthand (`{ handler }`). */
function hasProp(obj: Node, key: string): boolean {
  if (objectPropValue(obj, key)) return true;
  return obj.namedChildren.some((c) => c.type === "shorthand_property_identifier" && c.text === key);
}

/** The URL a stream or API-document loader requests, and the verb (see `visitNode`). */
function loaderRequest(node: Node): { url: Node; verb: string } | null {
  const type = node.type;
  if (type !== "new_expression" && type !== "call_expression") return null;
  const args = node.childForFieldName("arguments")?.namedChildren.filter((a) => a.type !== "comment") ?? [];
  if (type === "new_expression") {
    const ctor = node.childForFieldName("constructor")?.text;
    if (!args[0]) return null;
    // A WebSocket opens with an HTTP GET upgrade request to its URL.
    if (ctor === "EventSource" || ctor === "WebSocket") return { url: args[0], verb: "get" };
    if (ctor === "SSE") {
      const opts = args[1]?.type === "object" ? args[1] : null;
      const method = opts ? literalString(objectPropValue(opts, "method")) : null;
      return { url: args[0], verb: method ? method.toLowerCase() : opts && objectPropValue(opts, "payload") ? "post" : "get" };
    }
    return null;
  }
  if (node.type !== "call_expression") return null;
  const fn = node.childForFieldName("function")?.text.replace(/\s+/g, "");
  if (fn === "Redoc.init" && args[0]) return { url: args[0], verb: "get" };
  if ((fn === "SwaggerUIBundle" || fn === "SwaggerUI") && args[0]?.type === "object") {
    const url = objectPropValue(args[0], "url");
    return url ? { url, verb: "get" } : null;
  }
  return null;
}

/**
 * hey-api's generated operation: `getClub = (options) => client.get({ url:
 * '/clubs/{id}', ...options })` — the descriptor spreads the function's own
 * parameter, whose `path` object fills the URL's `{id}` (`getClub({ path: { id } })`).
 */
function spreadPathValues(descriptor: Node, url: string): { index: number; field: string } | null {
  if (!/\{[A-Za-z_$][\w$]*\}/.test(url)) return null;
  const spread = descriptor.namedChildren.find((c) => c?.type === "spread_element")?.namedChild(0);
  if (spread?.type !== "identifier") return null;
  for (let fn = descriptor.parent; fn; fn = fn.parent) {
    if (!FUNCTION_SCOPES.has(fn.type)) continue;
    const single = fn.childForFieldName("parameter");
    if (single) return single.type === "identifier" && single.text === spread.text ? { index: 0, field: "path" } : null;
    const params = fn.childForFieldName("parameters")?.namedChildren.filter((p) => p && p.type !== "comment") ?? [];
    const at = params.findIndex((p) => (p!.childForFieldName("pattern") ?? p)!.text === spread.text);
    return at >= 0 ? { index: at, field: "path" } : null;
  }
  return null;
}

function objectPropValue(obj: Node, key: string): Node | null {
  for (const pair of obj.children) {
    if (pair.type !== "pair") continue;
    const k = pair.childForFieldName("key");
    if (!k) continue;
    const keyText = k.type === "string" ? stripQuotes(k.text) : k.text;
    if (keyText === key) return pair.childForFieldName("value");
  }
  return null;
}

/** Nodes that open a scope for `const` / `let` / `var` bindings. */
const FUNCTION_SCOPES = new Set([
  "function_declaration",
  "function_expression",
  "function",
  "arrow_function",
  "method_definition",
  "generator_function_declaration",
  "generator_function",
]);

interface UrlBinding {
  start: number;
  /** Node id of the enclosing function, or of the program for a module binding. */
  scope: number;
  value: Node;
}

/**
 * The file's `const/let/var X = <…>` bindings, resolved where they are USED.
 * Real Vue/React data layers hoist endpoints into module consts — frequently
 * `import.meta.env.VITE_X ?? '/site/cui_checkout_json'` — and Angular services
 * build `let url = this.baseUrl + '…'` in each method, so a `fetch(X)` needs
 * the binding that is in scope at the call: the nearest enclosing function's
 * own declaration before it, else an outer function's, else the module's. A
 * parameter of that name shadows everything outside it. (The file-wide map
 * this replaced kept one binding per name, so three methods each posting to
 * their own `url` all got the last method's URL.)
 *
 * Values fold through the symbolic value resolver, so a URL assembled by
 * concatenation across several bindings (`const url = base + '/api/' + v`) or
 * on an env base (`import.meta.env.VITE_API + '/api'`) resolves; a leading
 * env/runtime base is stripped to keep the path app-relative (its env var in
 * `baseEnv`). Only URL-shaped values count.
 *
 * Built lazily — the first time a URL argument is an identifier or template —
 * so the overwhelmingly common `fetch('/x')` never pays for the walk.
 */
class UrlBindings {
  private readonly byName = new Map<string, UrlBinding[]>();
  private readonly folded = new Map<number, ResolvedUrl | null>();
  private readonly scope: ReturnType<typeof buildScope>;

  constructor(private readonly root: Node) {
    this.scope = buildScope(root, { logical: true });
    const stack: Array<[Node, number]> = [[root, root.id]];
    while (stack.length > 0) {
      const [n, scope] = stack.pop()!;
      if (n.type === "variable_declarator") {
        const name = n.childForFieldName("name");
        const value = n.childForFieldName("value");
        if (name?.type === "identifier" && value) {
          const list = this.byName.get(name.text) ?? [];
          list.push({ start: n.startIndex, scope, value });
          this.byName.set(name.text, list);
        }
      }
      const inner = FUNCTION_SCOPES.has(n.type) ? n.id : scope;
      for (const c of n.children) stack.push([c, inner]);
    }
    for (const list of this.byName.values()) list.sort((a, b) => a.start - b.start);
  }

  lookup(name: string, at: Node): ResolvedUrl | null {
    const b = this.binding(name, at);
    return b ? this.fold(b) : null;
  }

  /** The initializer of the binding `name` names at `at`. */
  valueOf(name: string, at: Node): Node | null {
    return this.binding(name, at)?.value ?? null;
  }

  private binding(name: string, at: Node): UrlBinding | null {
    const list = this.byName.get(name);
    if (!list) return null;
    for (let p: Node | null = at.parent; p; p = p.parent) {
      if (!FUNCTION_SCOPES.has(p.type)) continue;
      let pick: UrlBinding | null = null;
      for (const b of list) if (b.scope === p.id && b.start < at.startIndex) pick = b;
      if (pick) return pick;
      if (declaresParam(p, name)) return null;
    }
    // Module scope: a function body runs after the module has initialized, so
    // a module binding declared below its use still counts.
    const mod = list.filter((b) => b.scope === this.root.id);
    return [...mod].reverse().find((b) => b.start < at.startIndex) ?? mod[0] ?? null;
  }

  private fold(b: UrlBinding): ResolvedUrl | null {
    if (this.folded.has(b.start)) return this.folded.get(b.start)!;
    let out: ResolvedUrl | null = null;
    const folded = foldValue(astToValueExpr(b.value, { logical: true }), this.scope, { envMode: "name" });
    if (folded.text != null) {
      const { url, baseEnv } = toAppRelativeUrl(folded.text);
      if (looksLikeUrl(url)) out = { url, confidence: folded.confidence, ...(baseEnv ? { baseEnv } : {}) };
    }
    this.folded.set(b.start, out);
    return out;
  }
}

/**
 * The path argument of the `URL` object a fetch argument stands for:
 * `url.toString()` / `url.href` / `String(url)` / `url` itself, where `url` is
 * declared in an enclosing function as `new URL(path, base)`. Null otherwise.
 */
function urlObjectPath(arg: Node): Node | null {
  let name: Node | null = null;
  if (arg.type === "identifier") name = arg;
  else if (arg.type === "member_expression" && arg.childForFieldName("property")?.text === "href") name = arg.childForFieldName("object");
  else if (arg.type === "call_expression") {
    const fn = arg.childForFieldName("function");
    if (fn?.type === "member_expression" && fn.childForFieldName("property")?.text === "toString") name = fn.childForFieldName("object");
    else if (fn?.type === "identifier" && fn.text === "String") name = arg.childForFieldName("arguments")?.namedChildren[0] ?? null;
  }
  if (name?.type !== "identifier") return null;
  for (let p: Node | null = arg.parent; p; p = p.parent) {
    if (!FUNCTION_SCOPES.has(p.type) && p.type !== "program") continue;
    const found = urlConstructions(p.tree).get(name.text)?.filter((url) => url.scope === p!.id && url.start < arg.startIndex).at(-1);
    if (found?.path) return found.path;
  }
  return null;
}

interface UrlConstruction {
  start: number;
  /** Node id of the enclosing function, or of the program. */
  scope: number;
  path: Node | null;
}

const constructedUrls = new WeakMap<Node["tree"], Map<string, UrlConstruction[]>>();

/** Each `const <name> = new URL(<path>, …)` of a file by its name, in source order. */
function urlConstructions(tree: Node["tree"]): Map<string, UrlConstruction[]> {
  let urls = constructedUrls.get(tree);
  if (!urls) {
    constructedUrls.set(tree, (urls = new Map()));
    for (const made of tree.rootNode.descendantsOfType("new_expression")) {
      const decl = made.parent;
      if (made.childForFieldName("constructor")?.text !== "URL" || decl?.type !== "variable_declarator" || decl.childForFieldName("value")?.id !== made.id) continue;
      let scope: Node | null = decl.parent;
      while (scope?.parent && !FUNCTION_SCOPES.has(scope.type)) scope = scope.parent;
      const name = decl.childForFieldName("name")?.text ?? "";
      const url = { start: decl.startIndex, scope: scope?.id ?? 0, path: made.childForFieldName("arguments")?.namedChildren[0] ?? null };
      const known = urls.get(name);
      if (known) known.push(url);
      else urls.set(name, [url]);
    }
  }
  return urls;
}

/** Whether `name` is a parameter of a function enclosing `at`. */
function declaredParamInScope(name: string, at: Node): boolean {
  for (let p: Node | null = at.parent; p; p = p.parent) {
    if (FUNCTION_SCOPES.has(p.type) && declaresParam(p, name)) return true;
  }
  return false;
}

/** `${url}`… where `url` is a parameter of a function enclosing `at` — a request factory's URL. */
function isParamHole(url: string, at: Node): boolean {
  const m = /^\$\{([A-Za-z_$][\w$]*)\}/.exec(url);
  if (!m) return false;
  for (let p: Node | null = at.parent; p; p = p.parent) {
    if (FUNCTION_SCOPES.has(p.type) && declaresParam(p, m[1]!)) return true;
  }
  return false;
}

/** Whether a function node declares a parameter of this name. */
/** The strings parameter `name` of `fnNode` is typed as (`kind: "club" | "league"`), else null. */
function literalUnionParam(fnNode: Node, name: string): string[] | null {
  const params = fnNode.childForFieldName("parameters");
  for (const p of params?.namedChildren ?? []) {
    if ((p.type !== "required_parameter" && p.type !== "optional_parameter") || p.childForFieldName("pattern")?.text !== name) continue;
    const type = p.childForFieldName("type")?.namedChild(0);
    if (type?.type !== "union_type") return null;
    const out: string[] = [];
    const isString = (t: Node): boolean => {
      const lit = t.type === "literal_type" ? t.namedChild(0) : null;
      if (lit?.type !== "string") return false;
      out.push(stripQuotes(lit.text));
      return true;
    };
    return unionMembers(type).every(isString) ? out : null;
  }
  return null;
}

function declaresParam(fnNode: Node, name: string): boolean {
  const params = fnNode.childForFieldName("parameters") ?? fnNode.childForFieldName("parameter");
  if (!params) return false;
  if (params.type === "identifier") return params.text === name;
  return new RegExp(`(^|[^\\w$])${escapeRegex(name)}([^\\w$]|$)`).test(params.text);
}

/**
 * Reconstruct a template literal as a URL, substituting `${id}` interpolations
 * found in the const map and reproducing every other part (literal fragments
 * and unresolved `${…}`) verbatim — so a template that references no known URL
 * const yields exactly its original text. A hole that is itself a template (or a
 * string) is spliced in place: `` `/api/${`clubs/${id}`}` `` → `/api/clubs/${id}`.
 */
function resolveTemplateUrl(tpl: Node, lookup: (name: string) => ResolvedUrl | null, depth = 0): string {
  let out = "";
  for (const part of tpl.children) {
    if (part.type === "`") continue;
    if (part.type === "template_substitution") {
      const inner = part.namedChild(0);
      if (depth < 4 && inner?.type === "template_string") {
        out += resolveTemplateUrl(inner, lookup, depth + 1);
      } else if (inner?.type === "string") {
        out += stripQuotes(inner.text);
      } else {
        const hit = inner && inner.type === "identifier" ? lookup(inner.text) : null;
        if (hit) {
          out += hit.url;
        } else {
          out += part.text; // reproduce `${…}` verbatim
        }
      }
    } else {
      out += part.text; // string_fragment / escape_sequence
    }
  }
  return out;
}

/**
 * Whether a call's first positional argument is a function literal. Distinguishes
 * `Array.prototype.find(predicate)` (callback) from a Mongoose `Model.find(filter)`
 * (object/id/none) when the receiver is PascalCase and could be either.
 */
/** The options an ORM query object takes besides its filter: such an object is no filter itself. */
const QUERY_OPTION_KEYS = new Set(["where", "select", "include", "data", "orderBy", "order", "skip", "take", "cursor", "distinct", "relations", "limit", "offset", "attributes", "create", "update"]);

/**
 * The fields an ORM statement filters on with a value of known origin: the
 * `where` object of its first argument (Prisma, TypeORM, Sequelize), or the
 * first argument itself where the method takes a bare filter (TypeORM's
 * `findOneBy({ slug })`, a document model's `findOne({ slug })`).
 */
function ormWhereFields(callNode: Node, fnName: string | null): DataSourceInfo["whereFields"] | undefined {
  const first = callNode.childForFieldName("arguments")?.namedChildren.find((a) => a?.type !== "comment");
  if (!first || first.type !== "object" || !fnName) return undefined;
  let filter: Node | null = null;
  for (const prop of first.namedChildren) {
    if (prop?.type !== "pair") continue;
    const key = prop.childForFieldName("key")?.text.replace(/^['"]|['"]$/g, "");
    if (key === "where") {
      const value = prop.childForFieldName("value");
      filter = value?.type === "object" ? value : null;
      if (!filter) return undefined;
      break;
    }
  }
  if (!filter) {
    const options = first.namedChildren.some((p) => p?.type === "pair" && QUERY_OPTION_KEYS.has(p.childForFieldName("key")?.text.replace(/^['"]|['"]$/g, "") ?? ""));
    if (options || !/^(?:find|findOne|findBy|findOneBy|findOneByOrFail|findOneOrFail|count|countBy|countDocuments|exists|existsBy|exist|delete|deleteOne|deleteMany|updateOne|updateMany|findOneAndUpdate|findOneAndDelete|findOneAndReplace|replaceOne)$/.test(fnName)) return undefined;
    filter = first;
  }
  return filterOrigins(filter) ?? undefined;
}

function firstArgIsFunction(callNode: Node): boolean {
  const a = callNode.childForFieldName("arguments")?.namedChild(0);
  return (
    !!a &&
    (a.type === "arrow_function" || a.type === "function_expression" || a.type === "function")
  );
}

/**
 * The receiver a method is called ON, one hop: `api.get` → "api",
 * `this.http.get` → "http". A longer chain (`request.params.get`) → null.
 */
function directReceiver(fn: Node): string | null {
  const obj = fn.childForFieldName("object");
  if (!obj) return null;
  if (obj.type === "identifier") return obj.text;
  if (obj.type === "parenthesized_expression") return defaultInstance(obj);
  if (obj.type === "member_expression" && obj.childForFieldName("object")?.type === "this") {
    return obj.childForFieldName("property")?.text ?? null;
  }
  return null;
}

/** Keys only a request descriptor carries beside its `url`. */
const REQUEST_KEYS = ["data", "body", "params", "queryParams", "headers", "dataType", "contentType", "traditional", "timeout"];
/** A project function named for sending a request, handed a `{ url }` descriptor. */
const REQUEST_CALLEE_RE = /^(?:request|\w+Request|sendRequest|httpRequest)$/;

/** Globals an HTTP root may hang off: jQuery's `$.ajax`, `window.fetch`. */
const GLOBAL_RECEIVERS = new Set(["$", "jQuery", "window", "globalThis", "self"]);

/** jQuery's Ajax shorthands → the HTTP method each sends (`getScript` loads code, `load` fills a selection). */
const JQUERY_SHORTHANDS = new Map([["get", "get"], ["post", "post"], ["getJSON", "get"]]);

/** The method of a jQuery Ajax shorthand called on the global itself (`$.post`, `jQuery.getJSON`), else null. */
function jqueryShorthandVerb(fn: Node | null, leaf: string): string | null {
  if (fn?.type !== "member_expression") return null;
  const obj = fn.childForFieldName("object");
  if (obj?.type !== "identifier" || (obj.text !== "$" && obj.text !== "jQuery")) return null;
  return JQUERY_SHORTHANDS.get(leaf) ?? null;
}

/** `$.ajax` / `jQuery.ajax`: whatever descriptor it is handed is a request (a GET when it names no `type`). */
function isJQueryAjax(fn: Node | null): boolean {
  if (fn?.type !== "member_expression" || fn.childForFieldName("property")?.text !== "ajax") return false;
  const obj = fn.childForFieldName("object");
  return obj?.type === "identifier" && (obj.text === "$" || obj.text === "jQuery");
}

/** A root that names an outbound client (never `request`, an incoming request as often as not). */
const CLIENT_ROOT_RE = /^\$?(http|axios|ky|got|api|needle)(client|service)?$/i;
/** A property of a request's data, not a client setting: `http.params.get('x')` reads a parameter. */
const REQUEST_DATA_SEGMENT = /^(?:params|query|headers|body|data|cookies|searchParams|form|files|session)$/i;

/** Root identifier of a member chain: `apiClient.post` → "apiClient", `a.b.c` → "a". */
/** The identifier a chain of `.on(…)` / `.once(…)` calls starts from (`socket.on(…).on(…)` → `socket`). */
function onChainRoot(fn: Node): string | null {
  let obj = fn.childForFieldName("object");
  while (obj?.type === "call_expression") {
    const inner = obj.childForFieldName("function");
    if (inner?.type !== "member_expression" || !/^(?:on|once|off)$/.test(inner.childForFieldName("property")?.text ?? "")) return null;
    obj = inner.childForFieldName("object");
  }
  return obj?.type === "identifier" ? obj.text : null;
}

/**
 * The socket a server-side emit is made on, past the room selectors: `this.server?.to(room).emit` → `server`,
 * `this.io.in(room).except(id).emit` → `io`.
 */
function socketTarget(fn: Node): string | null {
  let obj = fn.childForFieldName("object");
  while (obj?.type === "call_expression") {
    const inner = obj.childForFieldName("function");
    if (inner?.type !== "member_expression" || !/^(?:to|in|of|except|volatile|compress|timeout)$/.test(inner.childForFieldName("property")?.text ?? "")) return null;
    obj = inner.childForFieldName("object");
  }
  if (obj?.type === "member_expression" && obj.childForFieldName("object")?.type === "this") return obj.childForFieldName("property")?.text ?? null;
  return obj?.type === "identifier" ? obj.text : null;
}

/** The names the innermost enclosing function binds as plain parameters. */
function enclosingParameters(node: Node): Set<string> {
  let fn: Node | null = node.parent;
  while (fn && !FUNCTION_SCOPES.has(fn.type)) fn = fn.parent;
  const out = new Set<string>();
  const params = fn?.childForFieldName("parameters") ?? fn?.childForFieldName("parameter");
  for (const p of params?.type === "identifier" ? [params] : params?.namedChildren ?? []) {
    const name = p.type === "identifier" ? p : p.childForFieldName("pattern") ?? p.childForFieldName("left");
    if (name?.type === "identifier") out.add(name.text);
  }
  return out;
}

function memberRoot(fn: Node): string | null {
  let obj = fn.childForFieldName("object");
  while (obj && obj.type === "member_expression") obj = obj.childForFieldName("object");
  if (obj?.type === "parenthesized_expression") return defaultInstance(obj);
  return obj && obj.type === "identifier" ? obj.text : null;
}

/**
 * `(options?.client ?? client)` — a generated SDK's call on the caller's client
 * when one is passed, else on the module's own instance: that instance is the
 * client the call states.
 */
function defaultInstance(paren: Node): string | null {
  const inner = paren.namedChildren[0];
  if (inner?.type !== "binary_expression") return null;
  const op = inner.childForFieldName("operator")?.text;
  const right = inner.childForFieldName("right");
  return (op === "??" || op === "||") && right?.type === "identifier" ? right.text : null;
}

/** Leaf/callee name of a call's function node: `apiClient.post` → "post", `fetch` → "fetch". */
function calleeLeaf(fn: Node | null): string | null {
  if (!fn) return null;
  if (fn.type === "identifier") return fn.text;
  if (fn.type === "member_expression") {
    return fn.childForFieldName("property")?.text ?? null;
  }
  return null;
}

/** Packages whose clients call an API (LLM, payment, cloud, chat), never a database. */
const API_SDK_RE = /^(?:openai|@anthropic-ai\/|@modelcontextprotocol\/|stripe|@aws-sdk\/client-(?!dynamodb|rds|s3\b)|twilio|@slack\/|googleapis|@google\/genai|@google-cloud\/(?!firestore|spanner|bigquery|datastore)|@octokit\/|octokit|@sendgrid\/|resend|ollama|cohere-ai|@mistralai\/|groq-sdk|@huggingface\/|replicate)/;
/** Vector-store client packages and classes: their collections are data. */
const VECTOR_SDK_RE = /^(?:@qdrant\/|chromadb|weaviate-client|weaviate-ts-client|@pinecone-database\/|@zilliz\/milvus)/;
const VECTOR_CLIENT_CLASS_RE = /^(?:QdrantClient|ChromaClient|Pinecone|MilvusClient|WeaviateClient)$/;

/** Collection reads and writes of a vector-store client: `client.search("docs", …)`, `client.upsert("docs", …)`. */
const VECTOR_READS = /^(?:search|searchBatch|query|queryPoints|queryBatch|retrieve|scroll|count|recommend|discover|getCollection|get|collectionExists|facet)$/;
const VECTOR_WRITES = /^(?:upsert|delete|deletePoints|createCollection|recreateCollection|deleteCollection|updateCollection|setPayload|overwritePayload|deletePayload|clearPayload|updateVectors|deleteVectors|batchUpdate|createPayloadIndex|deletePayloadIndex|insert|add|update)$/;

function vectorStoreAccess(verb: string | null, call: Node): { collection: string | null; access: "read" | "write" } | null {
  if (!verb) return null;
  const access = VECTOR_READS.test(verb) ? "read" : VECTOR_WRITES.test(verb) ? "write" : null;
  if (!access) return null;
  const first = call.childForFieldName("arguments")?.namedChildren[0];
  let collection: string | null = null;
  if (first && (first.type === "string" || first.type === "template_string")) collection = stripQuotes(first.text);
  else if (first?.type === "object") collection = literalString(objectPropValue(first, "collection_name") ?? objectPropValue(first, "collectionName") ?? objectPropValue(first, "name"));
  if (collection && !/^[\w.-]+$/.test(collection)) collection = null;
  return { collection, access };
}

/**
 * `supabase.from("posts").select()` on a Supabase client — a receiver named
 * for it, or `createClient(…)` from `@supabase/supabase-js` in the same chain.
 * The verb chained after `from` says read or write.
 */
function supabaseTable(call: Node, fn: Node | null): { table: string; verb: string | null; access?: "read" | "write" } | null {
  if (fn?.type !== "member_expression") return null;
  const recv = fn.childForFieldName("object")?.text ?? "";
  if (!/supabase/i.test(recv)) return null;
  const arg = call.childForFieldName("arguments")?.namedChildren[0];
  if (!arg || (arg.type !== "string" && arg.type !== "template_string")) return null;
  const table = stripQuotes(arg.text);
  if (!/^[A-Za-z_][\w.]*$/.test(table)) return null;
  const next = call.parent?.type === "member_expression" ? call.parent.childForFieldName("property")?.text ?? null : null;
  const access = next === "select" ? "read" : next && /^(?:insert|update|upsert|delete)$/.test(next) ? "write" : undefined;
  return { table, verb: next, ...(access ? { access } : {}) };
}

/** `fetch`, `globalThis.fetch`, `window.fetch`, `opts.fetch`: an operand that is the fetch function itself. */
const FETCH_OPERAND_RE = /^\(?\s*(?:(?:globalThis|window|self|global)\s*\??\.\s*)?fetch\s*\)?$/;

/** Whether either side of a `??` / `||` chain is the global fetch (the default an injected implementation falls back to). */
function fetchOperand(expr: Node): boolean {
  for (const open = [expr.childForFieldName("right"), expr.childForFieldName("left")]; open.length > 0; ) {
    const n = unparenthesized(open.pop()!);
    if (!n) continue;
    if (n.type === "binary_expression" && /^(?:\?\?|\|\|)$/.test(n.childForFieldName("operator")?.text ?? "")) open.push(n.childForFieldName("right"), n.childForFieldName("left"));
    else if (FETCH_OPERAND_RE.test(n.text.trim())) return true;
  }
  return false;
}

/** A named HTTP client: fetch, axios, http(Client), request, ajax, or a fetchX/httpX helper. */
function isHttpRoot(name: string): boolean {
  const lower = name.toLowerCase();
  return HTTP_ROOTS.has(lower) || lower.includes("fetch") || lower.includes("http");
}

/**
 * Whether a string argument looks like a request URL/path. Requires a slash (or
 * http scheme) so verb calls on non-clients are excluded — `Map.get("key")`,
 * `set.delete(`approve-${id}`)`, `params.get("tag")` have no path separator.
 */
/** A bare path word a client instance resolves against its base (`session`, `resend_confirmation`, `me?x=1`). */
const RELATIVE_WORD = /^[A-Za-z0-9_.~-]+(?:[?#][^\s]*)?$/;

function looksLikeUrl(s: string): boolean {
  return s.includes("/") || /^https?:/i.test(s);
}

/**
 * The stricter test for a call whose receiver says nothing about HTTP: the
 * argument must BE a request path — rooted (`/api/x`, `./x`), absolute
 * (`https://…`, `//host/x`) or a template hole in path position
 * (`${base}/users`) — not merely contain a slash. `cy.get("[data-x=a/b]")`,
 * `cache.get("user/1")` and `request("tools/call")` are not requests.
 */
function urlShaped(s: string): boolean {
  return /^(?:\.{0,2}\/|[a-z][\w+.-]*:\/\/|\$\{[^}]+\}\/)/i.test(s);
}

/**
 * A key that names a source file or a symbol in one, not a request: a lookup
 * keyed by path (`assignments.get("/project/isolated.ts")`, `graph.get("/test.ts:run")`).
 * A server never serves its sources by those names; a page or asset path
 * (`/app.js`, `/index.php`) is still a request.
 */
function namesSourceSymbol(url: string): boolean {
  const last = url.split(/[?#]/)[0]!.split("/").pop() ?? "";
  return /\.(?:tsx?|mts|cts|py|rb|go|java|kt|cs|rs|swift|scala|c|cc|cpp|h|hpp)$/i.test(last) || /^[^:]+\.\w+:\w/.test(last);
}

/** Receivers that are never HTTP clients, whatever their verb: Cypress, URL/query helpers, caches. */
const NON_HTTP_RECEIVERS = new Set([
  "cy", "searchParams", "params", "query", "headers", "formData", "map", "cache", "store",
  "localStorage", "sessionStorage", "storage", "registry", "seen", "visited",
]);

/**
 * DOM / JS-builtin receiver segments that share method names with ORM verbs
 * (`classList.remove`, `el.style.remove`, `arr.values()`, `document.…`,
 * `localStorage.…`) but are never database access. A chain whose receiver is one
 * of these is rejected before the leaf-method check, killing the dominant
 * false-positive class on vanilla-JS / DOM-heavy frontends (a phantom
 * `classList`/`document` "entity"). Lowercased comparison.
 */
const DOM_BUILTIN_RECEIVERS = new Set([
  "classlist", "style", "dataset", "document", "documentelement", "window",
  "location", "history", "navigator", "console", "localstorage", "sessionstorage",
  "math", "json", "object", "array", "string", "number", "boolean", "date",
  "promise", "map", "set", "weakmap", "weakset", "reflect", "symbol",
  "element", "node", "event", "e", "evt",
]);

/**
 * PascalCase identifiers that are JS/global builtins, NOT ORM models — used to
 * tell a model receiver (`Product.find`) from a builtin (`Promise.all`,
 * `Array.from`, `Object.keys`) when admitting the Array-colliding `find` verb.
 */
const CAP_BUILTINS = new Set([
  "Array", "Object", "Math", "JSON", "Promise", "Map", "Set", "WeakMap", "WeakSet",
  "Date", "String", "Number", "Boolean", "Symbol", "BigInt", "Reflect", "Proxy",
  "Error", "RegExp", "Function", "Infinity", "NaN", "Image", "Audio", "Intl",
  "Buffer", "JSON",
]);

/**
 * A receiver that reads like an ORM model class: a single PascalCase identifier
 * (`Product`, `User`, `OrderItem`) that isn't a JS builtin. Mongoose/Sequelize/
 * TypeORM models are referenced this way, so a model-colliding verb (`find`) on
 * such a receiver is a DB op, while the same verb on a plain collection
 * (`users.find(u => …)`) is not.
 */
/** Receiver segment named for a data-access object (`userRepo`, `orderModel`, `entityManager`, `em`). */
const ORM_SEGMENT_RE = /(Repo|Repository|repo|repository|Model|model|Dao|DAO|dao|EntityManager|entityManager|^em)$/;

function isModelLikeRoot(seg: string): boolean {
  return /^[A-Z][A-Za-z0-9_]*$/.test(seg) && !CAP_BUILTINS.has(seg);
}

/** The written member chain of a call before its first argument list, index or type argument: `db.fn.count<number>("id").as` → `db.fn.count`. */
function chainHead(name: string): string {
  return name.split(/[([<]/, 1)[0]!.replace(/\s+/g, "");
}

/**
 * A driver handle's part that builds SQL text and sends nothing: pg-promise's formatter (`pgp.helpers.insert(rows, cs)`,
 * `db.$config.pgp.helpers.update(…)`) and the function module of Kysely (`eb.fn.count("players.id")`) and Knex (`db.fn.now()`).
 */
const SQL_BUILDER_HEAD = /(?:^|\.)(?:pgp\.helpers\.\w+|\w+\.fn\.(?:agg|any|avg|coalesce|count|countAll|jsonAgg|max|min|sum|toJson|now|uuid|uuidToBin|binToUuid))$/;

/**
 * A built-in or test-double method of what a handle's member holds — a function (`db.transaction.bind(db)`), a promise
 * (`db.ready.then(…)`), a text or list (`client.label.trim()`), a mock (`client.publish.mockRejectedValue(…)`,
 * `client.publish.mock.calls.filter(…)`): the member is a value, no table, and nothing is asked of the database.
 */
const MEMBER_VALUE_HEAD = /\.[\w$]+\.(?:bind|then|catch|finally|split|trim|startsWith|endsWith|mock[A-Z]\w*|mock\.(?:calls|results)\.\w+)$/;

/**
 * A handle's part that works on the schema, not on a table's rows: Knex's migrations and seeds (`db.migrate.latest()`,
 * `db.seed.run()`) and the schema builder of Knex and Kysely (`db.schema.hasTable("clubs")`). It reaches the
 * database, but the segment before the verb names no table.
 */
const SCHEMA_API_HEAD = /\.(?:migrate\.(?:make|latest|rollback|up|down|list|status|currentVersion|unlock|forceFreeMigrationsLock)|seed\.(?:make|run)|schema\.(?:table|raw|withSchema|(?:create|alter|drop|rename|refresh|has)(?:Materialized)?(?:Table|Column|View|Index|Schema|Type)\w*))$/;

/** A Prisma client's segment is always a model (`prisma.fn.count()` counts the model `Fn`). */
const PRISMA_CHAIN = /(?:^|\.)_?prisma\w*\./i;

/** The innermost call a member chain goes on from: `db.clubs.join("players").find({})` → the `join` call. */
function firstCallOfChain(call: Node): Node {
  let first = call;
  let receiver = call.childForFieldName("function");
  while (receiver?.type === "member_expression") {
    receiver = receiver.childForFieldName("object");
    if (receiver?.type !== "call_expression") continue;
    first = receiver;
    receiver = receiver.childForFieldName("function");
  }
  return first;
}

/**
 * True when a call on a driver handle asks nothing of the database: it builds SQL text, or it is a method of the value
 * a member holds. The first argument tells the two shared names apart: `db.names.join(", ")` joins a list and
 * `db.clubs.join("players")` a table (Massive); `eb.fn.count("id")` builds SQL and `db.fn.count({ where })` counts a
 * Prisma model `Fn`.
 */
function isHandleValueCall(chain: string, call: Node): boolean {
  const head = chainHead(chain);
  if (MEMBER_VALUE_HEAD.test(head)) return true;
  const joins = /\.[\w$]+\.join$/.test(head);
  if (!joins && !SQL_BUILDER_HEAD.test(head)) return false;
  const arg = argumentNodes(firstCallOfChain(call))[0];
  if (joins) {
    const separator = literalString(arg ?? null);
    return !arg || (separator !== null && !/^[A-Za-z_][\w.]*$/.test(separator));
  }
  if (head.endsWith(".fn.count") && (!arg || arg.type === "object")) return false;
  return !PRISMA_CHAIN.test(head);
}

/**
 * Heuristic: a call is an ORM operation when its leaf method is in ORM_METHODS
 * AND it's a member access (`x.findMany`, not bare `findMany`). The root-name
 * check (`prisma.x.findMany`) is a softer signal that also counts.
 */
function isOrmCall(name: string): boolean {
  if (!name.includes(".")) return false;
  const parts = name.split(".");
  const root = parts[0]!;
  // Express/Koa route registrations (`router.get`, `app.delete`, `router.post`)
  // share verb names with ORM methods (Drizzle `get`, Prisma `delete`) but are
  // never DB ops — exclude by receiver before the leaf-method check.
  if (SERVER_ROUTER_OBJECTS.has(root)) return false;
  // An HTTP client receiver (`axios.create`, `http.get`, `fetchClient.delete`)
  // is never an ORM — its verb/CRUD-shaped methods are HTTP, not DB.
  if (isHttpRoot(root)) return false;
  // A generated HTTP client's or a query cache's own API on a `client` (`client.interceptors.request.use`,
  // `client.setConfig`, TanStack `client.getQueryData<Board>(key)`) is no database, whatever the root is called.
  if (parts.slice(1).some((seg) => CLIENT_API_SEGMENT.test(seg.replace(/<[\s\S]*$/, "")))) return false;
  // A trusted ORM root (`db`, `prisma`, `*Repository`) makes the whole chain DB
  // access regardless of intermediate calls — `db.prepare("sql").all()`,
  // `repo.createQueryBuilder().getMany()`.
  // A ref holding the root (`client.value.authorize()`, `db.current.x()`) is whatever the ref holds.
  const trustedRoot = (ORM_ROOTS.has(root) || /Repository$/.test(root)) && parts[1] !== "value" && parts[1] !== "current";
  // Otherwise the receiver must not be a DOM/builtin object (`navbar.classList.remove`,
  // `document.querySelector(...)`) or a fluent builtin chain (`s.split(' ').map(…)`)
  // — those share verb names with ORM CRUD but are DOM/array manipulation, the
  // dominant false-positive on vanilla-JS frontends (phantom `classList` entity).
  if (!trustedRoot) {
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]!;
      if (DOM_BUILTIN_RECEIVERS.has(seg.toLowerCase())) return false;
      if (seg.includes("(")) return false; // a call in the receiver chain → builtin fluent op
    }
  }
  const leaf = parts[parts.length - 1]!;
  // `delete` is also `Map`/`Set.prototype.delete` — `next.delete(id)`,
  // `this.byId.delete(key)` on local collections are the dominant phantom DB op
  // on React frontends. It counts only with ORM evidence somewhere in the
  // receiver chain: a trusted root, an ORM root or repository/model-shaped
  // segment (`ctx.prisma.user.delete`, `this.userRepo.delete`), or a model-like
  // static receiver (`User.delete(id)`).
  if (leaf === "delete") {
    return chainHasOrmEvidence(parts) || isModelLikeRoot(parts[parts.length - 2]!);
  }
  if (ORM_METHODS.has(leaf)) return true;
  // Bare `find` collides with `Array.prototype.find`, so it's a DB op only on a
  // model-like receiver — `Product.find({})` / `Order.find(query)` (Mongoose/
  // Sequelize statics), never `users.find(u => …)`. The immediate receiver is
  // the segment before the leaf.
  if (leaf === "find" || leaf === "all" || leaf === "findBy") {
    const receiver = parts[parts.length - 2];
    if (receiver && isModelLikeRoot(receiver)) return true;
  }
  // A trusted root's events and messages are no access: `client.postMessage(…)` (a service
  // worker's window client), `db.on("error", …)`, `client.addEventListener(…)`.
  if (trustedRoot && NON_ACCESS_LEAVES.has(leaf)) return false;
  if (trustedRoot) return true;
  return false;
}

const NON_ACCESS_LEAVES = new Set(["postMessage", "addEventListener", "removeEventListener", "dispatchEvent", "on", "off", "once", "emit", "focus", "navigate", "contains"]);

/**
 * Drizzle names the table as the verb's argument — `db.insert(posts).values(…)`,
 * `db.update(schema.posts).set(…)`, `db.delete(posts).where(…)` — and the call
 * goes on as only Drizzle's does. Knex's `insert(rows)` never chains `.values`.
 */
function drizzleTable(node: Node, fnName: string | null): string | null {
  if (fnName !== "insert" && fnName !== "update" && fnName !== "delete") return null;
  const next = node.parent?.type === "member_expression" ? node.parent.childForFieldName("property")?.text : undefined;
  if (next !== "values" && next !== "set" && next !== "where" && next !== "returning") return null;
  const arg = node.childForFieldName("arguments")?.namedChildren[0];
  if (!arg || (arg.type !== "identifier" && arg.type !== "member_expression")) return null;
  return arg.text.split(".").pop()!;
}

/** Extract calls from the first callback argument of a call_expression node */
function getCallbackCalls(callNode: Node): CallInfo[] {
  const args = callNode.childForFieldName("arguments");
  if (!args) return [];
  for (const arg of args.children) {
    if (arg.type === "arrow_function" || arg.type === "function_expression" || arg.type === "function") {
      return extractCalls(arg, "typescript");
    }
  }
  return [];
}

/** The keys of a props object (`{ title: String }`) or the strings of a props array (`['title']`). */
function propNamesOf(value: Node | null | undefined): string[] {
  const names: string[] = [];
  if (value?.type === "object") {
    for (const p of value.namedChildren) {
      const key = optionKey(p);
      if (key) names.push(key);
    }
  } else if (value?.type === "array") {
    for (const s of value.namedChildren) if (s.type === "string") names.push(s.text.slice(1, -1));
  }
  return names.filter((n) => /^[\w$-]+$/.test(n));
}

/** The key of an object member: `key: v`, `'key': v`, shorthand `key`, or a method `key() {}`. */
function optionKey(member: Node): string | null {
  const key =
    member.type === "pair" || member.type === "method_definition"
      ? member.childForFieldName(member.type === "pair" ? "key" : "name")
      : member.type === "shorthand_property_identifier"
        ? member
        : null;
  if (!key || !(key.type === "property_identifier" || key.type === "string" || key.type === "shorthand_property_identifier")) return null;
  return key.text.replace(/^['"]|['"]$/g, "");
}

/**
 * The component options object: `export default {…}`, the argument of
 * `defineComponent(…)` / `Vue.extend(…)`, or the second of `Vue.component('x', …)` —
 * and only one that declares `props` or `data`, so a plain exported config is no component.
 */
function isOptionsComponent(obj: Node): boolean {
  const parent = obj.parent;
  let host = false;
  if (parent?.type === "export_statement") host = true;
  else if (parent?.type === "arguments") {
    const fn = parent.parent?.childForFieldName("function")?.text;
    host = fn === "defineComponent" || fn === "Vue.extend" || (fn === "Vue.component" && parent.namedChildren[1] === obj);
  }
  if (!host) return false;
  return obj.namedChildren.some((m) => {
    const k = optionKey(m);
    return k === "props" || k === "data";
  });
}

/** The keys `data` returns: `data() { return {…} }`, `data: () => ({…})`, `data: function () { return {…} }`. */
function dataKeysOf(member: Node): string[] {
  const fn: Node | null = member.type === "method_definition" ? member : member.type === "pair" ? member.childForFieldName("value") : null;
  if (!fn) return [];
  let body = fn.childForFieldName("body");
  if (body?.type === "parenthesized_expression") body = body.namedChildren[0] ?? null;
  let returned: Node | null = body?.type === "object" ? body : null;
  if (!returned && body?.type === "statement_block") {
    const ret = body.namedChildren.filter((c) => c.type === "return_statement").pop();
    const value = ret?.namedChildren[0] ?? null;
    returned = value?.type === "object" ? value : value?.type === "parenthesized_expression" && value.namedChildren[0]?.type === "object" ? value.namedChildren[0]! : null;
  }
  return returned ? returned.namedChildren.map(optionKey).filter((k): k is string => !!k && /^[\w$]+$/.test(k)) : [];
}

/**
 * The store keys a Vuex map helper names: `mapGetters('league', ['standings'])` →
 * `league/standings`, `mapGetters({ table: 'league/standings' })` → that string,
 * `mapState('league', { clubs: (s) => s.clubs })` → `league/clubs`, `mapGetters(['x'])` → `x`.
 */
function mappedStoreKeys(call: Node): string[] {
  const args = (call.childForFieldName("arguments")?.namedChildren ?? []).filter((a) => a.type !== "comment");
  const ns = args.length > 1 ? literalString(args[0]!) : null;
  if (args.length > 1 && ns === null) return [];
  const map = args[args.length - 1];
  const keyed = (k: string) => (ns ? `${ns}/${k}` : k);
  const out: string[] = [];
  if (map?.type === "array") {
    for (const el of map.namedChildren) {
      const k = literalString(el);
      if (k) out.push(keyed(k));
    }
  } else if (map?.type === "object") {
    for (const m of map.namedChildren) {
      const local = optionKey(m);
      if (!local) continue;
      const value = m.type === "pair" ? literalString(m.childForFieldName("value")) : null;
      out.push(keyed(value ?? local));
    }
  }
  return out;
}

/**
 * The prop names `defineProps` declares: the keys of its object argument
 * (`defineProps({ title: String })`), the strings of an array (`defineProps(['title'])`)
 * or the members of its type argument (`defineProps<{ title: string }>()`).
 */
function declaredProps(call: Node): string[] {
  const arg = call.childForFieldName("arguments")?.namedChildren.find((a) => a.type !== "comment");
  const names: string[] = [];
  if (arg?.type === "object" || arg?.type === "array") {
    names.push(...propNamesOf(arg));
  } else if (!arg) {
    const typeArgs = call.childForFieldName("type_arguments") ?? call.namedChildren.find((c) => c.type === "type_arguments");
    const literal = typeArgs?.namedChildren.find((c) => c.type === "object_type");
    for (const m of literal?.namedChildren ?? []) {
      const key = m.type === "property_signature" ? m.childForFieldName("name") : null;
      if (key) names.push(key.text.replace(/^['"]|['"]$/g, ""));
    }
  }
  return names.filter((n) => /^[\w$-]+$/.test(n));
}

/**
 * A URL hole reading `this` (`${this.club.kind}`) inside a plain `function` that is no method of a class
 * (a function expression or declaration, nested in a method or not): its `this` is whatever the caller binds,
 * never the enclosing class. Arrow functions take the `this` around them and are walked through.
 */
function unboundThisHole(node: Node, resolved: { url: string; alternatives?: string[] }): boolean {
  if (![resolved.url, ...(resolved.alternatives ?? [])].some((u) => u.includes("${this."))) return false;
  for (let n = node.parent; n; n = n.parent) {
    if (n.type === "arrow_function") continue;
    if (n.type === "method_definition" || n.type === "class_body" || n.type === "public_field_definition") return false;
    if (n.type === "function_expression" || n.type === "function_declaration" || n.type === "generator_function" || n.type === "generator_function_declaration" || n.type === "function") return true;
  }
  return false;
}
