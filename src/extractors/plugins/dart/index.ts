import { addDartElementTypes, fieldCollections } from "./element-types.js";
import { BARE_CALLBACK, FLUTTER_EVENTS, POP_WITH_VALUE, closureValueFlow, dialogResultContinuations, receiverTearOffs, wrappedCallbackAt } from "./closure-flow.js";
import { addGetterReads } from "./getter-reads.js";
import type {
  RouteInfo,
  ClassInfo,
  FunctionInfo,
  DataSourceInfo,
  ParamInfo,
} from "../../../types/analysis.js";
import type { HttpClientRegistration, InteractiveElementInfo, PropertyInfo, RouteFact, ScreenInfo, UiComponentInfo } from "../../../types/analysis.js";
import type { CallPattern, RegexLangSpec } from "../shared/regex-base.js";
import { extractSqlStringDataSources } from "../shared/sql-string-sources.js";
import { extractCallsFromBody, extractClassesWithSpec, extractParamsFromDeclaration, splitBracketedArgs } from "../shared/regex-base.js";
import { escapeRegex } from "../shared/path-utils.js";
import { applyRouteMeta, type GuardAttr } from "../../shared/route-metadata.js";
import { extractDartRequestAccess, middlewareGuard } from "./request-schema.js";
import {
  applyProviderTypes,
  dartDiCallPatterns,
  dartInitializerQualifier,
  dartInitializerType,
  extractDartDiBindings,
  extractDartLocalTypes,
  riverpodProviderTypes,
} from "./di.js";
import { addBodyLevelMembers, isDartInterface } from "./members.js";
import { singularize } from "../shared/inflection.js";
import { dartRequestBody } from "./request-body.js";
import { dioClients } from "./dio-clients.js";
import { autoRouteInitials, goRoutes, materialRoutes, screenOfTarget } from "./go-router.js";
import { extractDartImports, extractDartReExports } from "./imports.js";
import { applyDartExtensionReceivers } from "./extensions.js";
import { dartModuleBindings } from "./module-bindings.js";
import { dartFieldValues, dartUrlArg, dartVerbArg, extractDartPathArgCalls, isDartHttpReceiver } from "./request-wrappers.js";
import { balancedArgs, blankStringAwareComments, matchingBracket } from "../shared/text-scan.js";
import { dartMemberEffects } from "./member-effects.js";
import { applyEffects } from "../shared/member-effects-kit.js";
import { FUNCTION_TYPE } from "./value-flow.js";

/**
 * Dart (and therefore Flutter) regex extraction.
 *
 * Dart has no `func`/`def`/`fn` keyword, so — like C/C++ — a declaration is
 * recognised structurally: an optional leading return type / modifiers, a name,
 * a parameter list, and a body opener (`{`, `=>`, or an `async`/`sync` marker).
 * Unlike C, Flutter code is saturated with trailing-closure calls
 * (`setState(() {`, `Future.delayed(d, () {`), so the brace-terminated form
 * alone over-matches. We additionally REQUIRE a return-type / modifier token in
 * front of the name; call sites like `setState(() {` have no such prefix
 * (`setState` is the first token and is followed immediately by `(`), so they
 * are rejected. The cost is that constructors and return-typeless methods
 * (`build() {`) are not captured — an accepted trade-off for the regex path.
 */

/** Reserved words that can begin a statement and must never be read as a declaration. */
const STMT_KEYWORDS =
  "if|for|while|switch|catch|do|else|return|case|await|yield|assert|throw|rethrow|break|continue|new|super|this|in|is|as|set|get|var|final|const|late|covariant|typedef|library|part|import|export";

/**
 * A return type / modifier token immediately preceding the method name. Allows
 * a single generic clause (`Future<User>`, `List<Map<String, int>>`) and a
 * trailing `?` (nullable). Greedy `[^;{(]*` inside the generic swallows nested
 * `<…>` up to the last `>` before the name's `(`.
 */
const TYPE_TOKEN = String.raw`[A-Za-z_$][\w$]*(?:\s*<[^;{(]*>)?\??`;

/**
 * Function / method definition: `<modifiers>* <ReturnType> name(<params>) [async|sync*] (=> | {)`.
 * The return type is required (see file header); the body opener (`=>` or `{`)
 * excludes both prototypes/abstract signatures and `;`-terminated call statements.
 */
const DART_FUNCTION = new RegExp(
  String.raw`^\s*(?:@[\w.]+(?:\([^)]*\))?\s*)*` + // annotations
    String.raw`(?!(?:${STMT_KEYWORDS})\b)` + // not a statement keyword
    String.raw`(?:(?:external|static|abstract|factory)\s+)*` + // leading modifiers
    String.raw`(?:${TYPE_TOKEN}\s+)` + // REQUIRED return type
    String.raw`([A-Za-z_$][\w$]*)` + // (1) method name
    String.raw`\s*(?:<[^;{(]*>)?\s*` + // optional method type params
    String.raw`\([^)]*\)` + // parameter list (first `)` wins)
    String.raw`\s*(?:async\*?|sync\*?)?\s*(?:=>|\{)`, // async marker + body opener
);

/**
 * The same definition with its parameter list running onto the next lines
 * (`static Future<RowMetaPB> createRow({` … `}) async {`): `accept` finds the
 * list's end and the body opener after it.
 */
const DART_FUNCTION_WRAPPED = new RegExp(
  String.raw`^\s*(?:@[\w.]+(?:\([^)]*\))?\s*)*` +
    String.raw`(?!(?:${STMT_KEYWORDS})\b)` +
    String.raw`(?:(?:external|static|abstract|factory)\s+)*` +
    String.raw`(?:${TYPE_TOKEN}\s+)` +
    String.raw`([A-Za-z_$][\w$]*)` +
    String.raw`\s*(?:<[^;{(]*>)?\s*\([^)]*$`,
);

/** A method whose return type sits alone on the line above (`static Future<UserProfile>` / `getProfile() async {`). */
const DART_NAME_AFTER_TYPE_LINE = /^\s*([a-z_$][\w$]*)\s*(?:<[^;{(]*>)?\s*\(/;
const TYPE_ONLY_LINE = new RegExp(String.raw`^\s*(?:@[\w.]+(?:\([^)]*\))?\s*)*(?:(?:external|static|abstract)\s+)*${TYPE_TOKEN}\s*$`);

/**
 * After the parameter list that opens on line `i` (strings skipped, brackets
 * balanced over up to 40 lines): an `async`/`sync*` marker, then a body (`{`, `=>`),
 * or — with `initializers` — a constructor's `: …` list ending in a body or `;`.
 */
/** `async` / `async*` after the parameter list that opens on line `i`. */
function dartAsyncAfterParams(lines: readonly string[] | undefined, i: number | undefined, line: string): boolean {
  if (!lines || i === undefined) return /\basync\b/.test(line);
  const text = lines.slice(i, i + 40).join("\n");
  let depth = 0;
  for (let k = text.indexOf("("); k >= 0 && k < text.length; k++) {
    const c = text[k]!;
    if (c === "(" || c === "[" || c === "{") depth++;
    else if ((c === ")" || c === "]" || c === "}") && --depth === 0) return /^\s*async\b/.test(text.slice(k + 1));
  }
  return false;
}

function dartBodyFollows(lines: readonly string[], i: number, initializers = false): boolean {
  const text = lines.slice(i, i + 40).join("\n").replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g, "''");
  const open = text.indexOf("(");
  if (open < 0) return false;
  let depth = 0;
  for (let k = open; k < text.length; k++) {
    const c = text[k]!;
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (--depth !== 0) continue;
      const rest = text.slice(k + 1).replace(/^\s*(?:async\*?|sync\*)?\s*/, "");
      if (rest.startsWith("{") || rest.startsWith("=>")) return true;
      if (!initializers || !rest.startsWith(":")) return false;
      // The initializer list runs to the body (`{`) or ends the declaration (`;`).
      let d = 0;
      for (let j = 1; j < rest.length; j++) {
        const ch = rest[j]!;
        if (ch === "(" || ch === "[") d++;
        else if (ch === ")" || ch === "]") d--;
        else if (d === 0 && ch === "{") return true;
        else if (d === 0 && ch === ";") return true;
      }
      return false;
    }
  }
  return false;
}

/** Pull the declared return type from a definition line (null for `void`). */
function parseDartReturnType(line: string): string | null {
  const m = line.match(
    new RegExp(
      String.raw`^\s*(?:@[\w.]+(?:\([^)]*\))?\s*)*` +
        String.raw`(?:(?:external|static|abstract|factory)\s+)*` +
        String.raw`(${TYPE_TOKEN})\s+[A-Za-z_$]\w*\s*(?:<[^;{(]*>)?\s*\(`,
    ),
  );
  if (!m) return null;
  const t = m[1]!.trim();
  return !t || t === "void" || t === "Future" || t === "void?" ? null : t;
}

/**
 * Parse a Dart parameter token: `int id`, `String? name`, `this.client`,
 * `{Key? key}`, `required User u`, `@Named('mem') this._repo`. injectable's
 * `@Named('x')` / `@Named.from(Impl)` is the key the parameter is injected by.
 */
function parseDartParam(paramText: string): ParamInfo | null {
  // A group's own brackets (`{Key? key}`) go; a literal's (`this.tags = const []`) stay.
  let trimmed = paramText.trim().replace(/^[{[]/, "");
  const closer = /[}\]]$/.exec(trimmed)?.[0];
  if (closer && trimmed.split(closer).length > trimmed.split(closer === "}" ? "{" : "[").length) trimmed = trimmed.slice(0, -1);
  trimmed = trimmed.trim();
  let qualifier: string | undefined;
  let ann: RegExpMatchArray | null;
  while ((ann = trimmed.match(/^@([\w.]+)\s*(?:\(([^)]*)\))?\s*/))) {
    if (ann[1] === "Named" && ann[2] !== undefined) qualifier = ann[2].trim().replace(/^r?(['"])(.*)\1$/s, "$2");
    else if (ann[1] === "Named.from" && ann[2] !== undefined) qualifier = ann[2].trim().replace(/<.*$/s, "");
    trimmed = trimmed.slice(ann[0].length).replace(/^[{[]/, "").trim();
  }
  const param = parseDartParamText(trimmed);
  if (param && qualifier) param.qualifier = qualifier;
  return param;
}

function parseDartParamText(text: string): ParamInfo | null {
  let trimmed = text;
  if (!trimmed) return null;
  // Default value: `name = expr` / `name: expr` (named).
  let defaultValue: string | null = null;
  const eq = trimmed.match(/[:=]\s*(.+)$/);
  if (eq && !/<.*>/.test(trimmed.slice(0, trimmed.indexOf(eq[0])))) {
    defaultValue = eq[1]!.trim();
    trimmed = trimmed.slice(0, trimmed.indexOf(eq[0])).trim();
  }
  trimmed = trimmed.replace(/^(?:required|covariant|final|const)\s+/, "");
  // `this.client` / `super.key` — field-initialising formal.
  const thisM = trimmed.match(/^(?:this|super)\.([A-Za-z_$]\w*)$/);
  if (thisM) return { name: thisM[1]!, type: null, defaultValue };
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;
  if (tokens.length === 1) {
    // Bare token — a name with no type (e.g. closure params `(value)`).
    return { name: tokens[0]!.replace(/[?,]/g, ""), type: null, defaultValue };
  }
  const name = tokens[tokens.length - 1]!.replace(/[?,]/g, "");
  const type = tokens.slice(0, -1).join(" ").replace(/[?]$/, "");
  return { name, type, defaultValue };
}

/**
 * A call on what a class's static method returns (`ClubRepo.make().save()`):
 * named as the tree-sitter front end names it, so the linker types the
 * receiver by `make`'s declared return. The baseline matcher drops a call on
 * a call's result, since it cannot name the receiver.
 */
const STATIC_CHAIN_CALL: CallPattern = {
  pattern: /(?<![\w$.])([A-Z][\w$]*)\s*\.\s*([a-z_$][\w$]*)\s*\([^()]*\)\s*[!?]?\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/,
  buildName: (m) => ({ name: `${m[1]}.${m[2]}().${m[3]}`, leafName: m[3]! }),
};

/**
 * A call through a class's static field (`Garage.instance.park(`, `Garage.shared.config.load(`): named from the class
 * head, as the tree-sitter reader names it, so the linker types the field from its class. The baseline would read
 * `instance.park` alone, a name the caller does not bind.
 */
const STATIC_FIELD_CALL: CallPattern = {
  pattern: /(?<![\w$.])([A-Z][\w$]*(?:\s*\.\s*[a-z_$][\w$]*){1,2})\s*[!?]?\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/,
  buildName: (m) => ({ name: `${m[1]!.replace(/\s+/g, "")}.${m[2]}`, leafName: m[2]! }),
};

/**
 * A call of a name with a `$` in it (`make$Club()`, `repo.load$All()`): the baseline matcher's `\w` stops at the
 * `$` and would read the tail (`Club(`) as the callee.
 */
const DOLLAR_NAME_CALL: CallPattern = {
  pattern: /(?<![\w$])((?:[A-Za-z_$][\w$]*\s*\.\s*)*(?=[A-Za-z_$][\w$]*\s*\()[A-Za-z_$]*\$[\w$]*)\s*\(/,
  buildName: (m) => ({ name: m[1]!.replace(/\s+/g, ""), leafName: m[1]!.replace(/\s+/g, "").split(".").pop()! }),
};

/**
 * A call through a null assertion, `onLongPress!(club)` / `widget.onSelect!(club)`: the baseline matcher stops at the
 * `!`. The path is the callee as written, as the parser names it; `return !(x)` and `a != (b)` have no name before the `!`.
 */
const NULL_ASSERTED_CALL: CallPattern = {
  pattern: /(?<![\w$.])((?:[A-Za-z_$][\w$]*\s*\.\s*)*[A-Za-z_$][\w$]*)!\s*\(/,
  buildName: (m) => ({ name: m[1]!.replace(/\s+/g, ""), leafName: m[1]!.replace(/\s+/g, "").split(".").pop()! }),
};

// ─── Data sources (the screen → API → DB half) ──────────────────────────────

const HTTP_VERBS =
  "get|post|put|patch|delete|head|read|request|getUri|postUri|putUri|patchUri|deleteUri|download|send";

/**
 * `<recv>.<verb>(` — global so a line can hold several. The receiver is a
 * client variable — a class's static one too (`NetworkRepository.client.get(`) —,
 * `Dio()`, or a getter call returning one (`this.getDio()`).
 */
const HTTP_CALL_RE = new RegExp(
  String.raw`(?<![\w.])(?:this\.|[A-Z]\w*\.)?((?:[A-Za-z_$]\w*)|Dio\(\)|_?get[A-Z]\w*\(\))\.(${HTTP_VERBS})\s*\(`,
  "g",
);

/** `.collection('users')` (Cloud Firestore) → collection name. */
const FIRESTORE_RE = /\.collection\(\s*['"]([^'"]+)['"]\s*\)/g;

/** `supabase….from('table')` (Supabase). */
const SUPABASE_RE = /\bsupabase\w*\.from\(\s*['"]([^'"]+)['"]\s*\)/gi;

/** sqflite `db.query('users', …)` and friends; the first string arg is the table. */
const SQFLITE_RE = new RegExp(
  String.raw`\b(?:_?db|_?database|txn|batch)\.(query|insert|update|delete|rawQuery|rawInsert|rawUpdate|rawDelete|execute)\s*\(\s*(?:['"]([^'"]+)['"])?`,
  "g",
);

/** Methods whose first string arg names a table (vs raw SQL we can't attribute). */
const SQFLITE_TABLE_METHODS = new Set(["query", "insert", "update", "delete"]);

/**
 * Drift: `select(_db.userEntity)`, `update(db.remoteAlbumEntity)`, `into(_db.x)`, `delete(_db.x)` — the table getter names the table class.
 * Never a class's static (`MatchEvent.delete(widget.match)`, a Bloc event) or a cascade (`Delta()..delete(n)`).
 */
const DRIFT_STATEMENT_RE = /(?<![\w.])(?:[a-z_]\w*\.)?(select|selectOnly|update|delete|into)\(\s*(?!widget\.)(?:\w+\.)+(\w+)\s*\)/g;
/** Drift: `_db.remoteAssetEntity.delete()`, `db.managers.localAssetEntity.filter(…)`. */
const DRIFT_TABLE_CALL_RE =
  /(?<![\w.])(?:\w*[dD](?:b|atabase)|attachedDatabase|this)(?:\.managers)?\.(\w+)\.(delete|deleteWhere|deleteAll|insert|insertAll|insertOne|insertOnConflictUpdate|insertReturning|update|replace|select|selectOnly|get|getSingle|getSingleOrNull|watch|watchSingle|create|bulkCreate|bulkUpdate|bulkDelete|filter|count)\b/g;
/** Isar: `isar.assets.put(a)` / `_isar.users.where()` — the collection getter is the class, plural. */
const ISAR_CALL_RE = /(?<![\w.])_?isar\.(\w+)\.(put|putAll|putSync|get|getAll|getSync|delete|deleteAll|deleteSync|where|filter|clear|count|watch\w*)\b/g;
const DRIFT_WRITE = /^(delete|deleteWhere|deleteAll|insert\w*|into|update|replace|create|bulk\w+)$/;

const pascal = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** The string literal a call's first argument is, read from column `col` of line `i` on: single, double or triple quoted, over lines. */
function dartStringArg(lines: string[], i: number, col: number): string | null {
  const text = [lines[i]!.slice(col), ...lines.slice(i + 1, i + 40)].join("\n").trimStart();
  const quote = /^r?('''|"""|'|")/.exec(text);
  if (!quote) return null;
  const body = text.slice(quote[0].length);
  const end = body.indexOf(quote[1]!);
  return end < 0 ? null : body.slice(0, end);
}

/** A field, getter, local or parameter the file declares as an HTTP client by type: `final Dio _leagueDio;`, `http.Client client`, `Dio get api =>`. */
const TYPED_CLIENT_RE = /(?<![\w.])(?:Dio|http\.Client)\??\s+(?:get\s+)?(_*[A-Za-z]\w*)\s*(?=[;=,)]|=>|\{)/g;

/** The `@RestApi` class a line sits in (retrofit's generated clients), or null. */
function restClassOf(lines: string[], at: number): string | null {
  for (let k = at; k >= 0; k--) {
    const m = /^\s*(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/.exec(lines[k]!);
    if (!m) continue;
    for (let j = k - 1; j >= 0 && /^\s*(?:@|\/\/|$)/.test(lines[j]!); j--) if (/^\s*@RestApi\b/.test(lines[j]!)) return m[1]!;
    return null;
  }
  return null;
}

/** A verb call on the line after its receiver: `  .get('/clubs')`. */
const SPLIT_VERB_RE = new RegExp(String.raw`^(\s*)\.(${HTTP_VERBS})\s*\(`);

export function extractDartDataSources(lines: string[]): DataSourceInfo[] {
  const restApi = lines.some((l) => /^\s*@RestApi\b/.test(l));
  const out: DataSourceInfo[] = [];
  const seen = new Set<string>();
  // A client whose name says nothing (`_leagueDio`, `_gateway`) is still one when its declared type is.
  const typedClients = new Set<string>();
  for (const line of lines) {
    if (!line.includes("Dio") && !line.includes("Client")) continue;
    for (const m of line.matchAll(TYPED_CLIENT_RE)) typedClients.add(m[1]!);
  }
  const push = (d: DataSourceInfo) => {
    const key = `${d.kind}:${d.name}@${d.line}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(d);
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const trimmed = line.trimStart();
    if (!trimmed || trimmed.startsWith("//")) continue;
    const ln = i + 1;

    // Retrofit: `@GET('/clubs')` above an abstract method of a `@RestApi` class declares the request; the method's
    // signature line carries it, so the function it belongs to owns the call, and the class is its client.
    const verb = restApi && /^@(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s*\(\s*(?:'([^']*)'|"([^"]*)")/.exec(trimmed);
    if (verb) {
      const cls = restClassOf(lines, i);
      let sig = i + 1;
      while (sig < lines.length && /^\s*(?:@|$|\/\/)/.test(lines[sig]!)) sig++;
      if (cls && sig < lines.length) {
        const path = verb[2] ?? verb[3] ?? "";
        push({ kind: "api-call", name: verb[1]!, target: path.startsWith("/") || /^https?:/.test(path) ? path : `/${path}`, calls: [], line: sig + 1, column: lines[sig]!.search(/\S/), baseRef: { kind: "client", key: cls } });
      }
      continue;
    }

    // HTTP clients — http / dio / generic clients; `await http` on one line, `.get(…)` on the next.
    const split = trimmed.startsWith(".") ? SPLIT_VERB_RE.exec(line) : null;
    let prev = i - 1;
    while (split && prev >= 0 && !lines[prev]!.trim()) prev--;
    const above = split && prev >= 0 ? /(?<![\w.])(?:this\.|([A-Z]\w*)\.)?([A-Za-z_$]\w*)\s*$/.exec(lines[prev]!) : null;
    const httpCalls = [...line.matchAll(HTTP_CALL_RE)].map((m) => ({ receiver: m[1]!, verb: m[2]!, index: m.index!, text: m[0]!, owner: /^([A-Z]\w*)\.\w+\./.exec(m[0]!)?.[1] }));
    if (split && above) httpCalls.unshift({ receiver: above[2]!, owner: above[1], verb: split[2]!, index: split[1]!.length, text: split[0]!.slice(split[1]!.length) });
    for (const m of httpCalls) {
      const { receiver, verb, owner } = m;
      // `ApiService.dio.get(…)` goes through that class's member, whichever file declares it.
      const client = owner ? `${owner}.${receiver}` : dioClients(lines).clientAt(i, m.index, receiver);
      // A name that says nothing (`leagueGate`) is a client when the file builds it as one.
      if (!isDartHttpReceiver(receiver) && !typedClients.has(receiver) && (owner || !client)) continue;
      // `apiConnection.request(RequestType.GET, '/x')` is the project's own
      // wrapper, not a client: its call site is a `pathArgCalls` entry.
      const after = line.slice(m.index + m.text.length);
      const firstArg = (after.trim() ? after : lines[i + 1] ?? "").split(",")[0] ?? "";
      if (dartVerbArg(firstArg.replace(/\).*$/, ""))) continue;
      const body = /^(?:post|put|patch)$/i.test(verb) ? dartRequestBody(lines, i, m.index + m.text.length) : null;
      push({
        kind: "api-call",
        name: `${receiver}.${verb}`,
        target: dartUrlArg(lines, i, m.index + m.text.length),
        calls: [],
        line: ln,
        column: m.index,
        ...(client ? { client } : {}),
        ...(body ? { requestBody: body } : {}),
      });
    }

    // Cloud Firestore — `.collection('x')`.
    for (const m of line.includes(".collection(") ? line.matchAll(FIRESTORE_RE) : []) {
      push({ kind: "database", name: `collection(${m[1]})`, target: m[1]!, calls: [], line: ln, entity: m[1]! });
    }

    // Supabase — `supabase.from('table')`.
    for (const m of line.includes(".from(") ? line.matchAll(SUPABASE_RE) : []) {
      push({ kind: "database", name: `from(${m[1]})`, target: m[1]!, calls: [], line: ln, entity: m[1]! });
    }

    // Drift — statement builders and table getters; Isar — collection getters.
    for (const m of /select|update|delete|into/.test(line) ? line.matchAll(DRIFT_STATEMENT_RE) : []) {
      const entity = pascal(m[2]!);
      push({ kind: "database", name: `${m[1]}(${m[2]})`, target: entity, calls: [], line: ln, entity, access: m[1] === "select" || m[1] === "selectOnly" ? "read" : "write" });
    }
    for (const m of line.matchAll(DRIFT_TABLE_CALL_RE)) {
      if (/^(?:managers|transaction|batch|customStatement|customSelect|customUpdate|executor|select|update|delete|into)$/.test(m[1]!)) continue;
      const entity = pascal(m[1]!);
      push({ kind: "database", name: `db.${m[1]}.${m[2]}`, target: entity, calls: [], line: ln, entity, access: DRIFT_WRITE.test(m[2]!) ? "write" : "read" });
    }
    for (const m of line.includes("isar") ? line.matchAll(ISAR_CALL_RE) : []) {
      if (/^(?:txn|writeTxn|writeTxnSync|collection|close|clear)$/.test(m[1]!)) continue;
      const entity = pascal(singularize(m[1]!));
      push({ kind: "database", name: `isar.${m[1]}.${m[2]}`, target: entity, calls: [], line: ln, entity, access: /^(put|delete|clear)/.test(m[2]!) ? "write" : "read" });
    }

    // Raw SQL: Drift's `customSelect('SELECT … FROM logs')` and `customStatement` (often triple-quoted), sqflite's `rawQuery(…)`.
    for (const m of /custom|raw/.test(line) ? line.matchAll(/\.(customSelect|customStatement|customUpdate|customInsert|rawQuery|rawInsert|rawUpdate|rawDelete)\s*\(/g) : []) {
      const sql = dartStringArg(lines, i, m.index! + m[0].length);
      const literal = sql ? `"${sql.replace(/\$\{[^}]*\}|\$\w+/g, "{}").replace(/\s+/g, " ").replace(/\\/g, "\\\\").replace(/"/g, '\\"')}";` : null;
      for (const h of literal ? extractSqlStringDataSources([literal]) : []) push({ ...h, name: `db.${m[1]}`, line: ln });
    }

    // sqflite — `db.query('users', …)`.
    for (const m of /db|database|txn|batch/.test(line) ? line.matchAll(SQFLITE_RE) : []) {
      const method = m[1]!;
      // A raw statement named its table above.
      if (/^raw/.test(method) && out.some((d) => d.line === ln && d.name === `db.${method}`)) continue;
      const table = SQFLITE_TABLE_METHODS.has(method) ? m[2] ?? null : null;
      push({
        kind: "database",
        name: `db.${method}`,
        target: table,
        calls: [],
        line: ln,
        ...(table ? { entity: table } : {}),
      });
    }
  }
  return out;
}

// ─── Routes ──────────────────────────────────────────────────────────────

/** shelf_router receiver — `router`, `_router`, `app`, `server`, `mux`, `r`. */
const ROUTER_RECEIVER_RE = /^(?:_?router|_?app|server|_?mux|r)$/;

/** `router.get('/path', handler)` / `app..post('/x', h)` (shelf_router, dart_frog). */
const SHELF_ROUTE_RE =
  /\b([A-Za-z_$]\w*)\s*(?:\.\.|\.)\s*(get|post|put|patch|delete|head|options|all|mount)\s*\(\s*['"](\/[^'"]*)['"]\s*(?:,\s*([A-Za-z_$][\w$.]*))?/g;


/**
 * A shelf `Pipeline` — where the middleware every route behind it inherits is
 * declared:
 *
 *   final handler = const Pipeline()
 *       .addMiddleware(logRequests())
 *       .addMiddleware(authMiddleware())
 *       .addHandler(router);
 *
 * The chain may wrap lines, so it is read as one statement up to its `;`.
 * `addHandler(x)` names the router it wraps; when that identifier is the
 * receiver of route registrations in this file, only those routes inherit
 * the middleware — otherwise (`addHandler(server.router)`, `.call`) every
 * api route in the file does.
 */
interface Pipeline {
  targets: Set<string>;
  middleware: string[];
  guards: GuardAttr[];
}

function extractPipelines(lines: string[]): Pipeline[] {
  const out: Pipeline[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/\bPipeline\s*\(\s*\)/.test(lines[i] ?? "")) continue;
    // The whole statement, up to its `;`.
    let text = "";
    for (let j = i; j < Math.min(lines.length, i + 20); j++) {
      const line = (lines[j] ?? "").replace(/\/\/.*$/, "");
      text += " " + line;
      if (line.includes(";")) break;
    }
    const pipeline: Pipeline = { targets: new Set(), middleware: [], guards: [] };
    const re = /\.(addMiddleware|addHandler)\s*\(/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const call = balancedArgs(text, m.index + m[0].length - 1);
      if (!call) break;
      re.lastIndex = call.end;
      if (m[1] === "addHandler") {
        for (const id of call.args.matchAll(/[A-Za-z_$]\w*/g)) pipeline.targets.add(id[0]);
        continue;
      }
      for (const arg of splitBracketedArgs(call.args)) {
        const expr = arg.trim();
        if (!expr) continue;
        const guard = middlewareGuard(expr);
        if (guard) pipeline.guards.push(guard);
        else pipeline.middleware.push(expr.replace(/\s+/g, " "));
      }
    }
    if (pipeline.middleware.length > 0 || pipeline.guards.length > 0) out.push(pipeline);
    i += text.split("\n").length - 1;
  }
  return out;
}

function extractDartRoutes(lines: string[], facts?: RouteFact[]): RouteInfo[] {
  const routes: RouteInfo[] = [];
  /** Route → the router variable it was registered on. */
  const receiverOf = new Map<RouteInfo, string>();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const trimmed = line.trimStart();
    if (!trimmed || trimmed.startsWith("//")) continue;
    const ln = i + 1;

    // Server-side API routes (shelf_router / dart_frog).
    for (const m of line.matchAll(SHELF_ROUTE_RE)) {
      const receiver = m[1]!;
      if (!ROUTER_RECEIVER_RE.test(receiver)) continue;
      const verb = m[2]!;
      if (verb === "mount") continue; // sub-router mount, not an endpoint
      const route: RouteInfo = {
        path: m[3]!,
        httpMethod: verb.toUpperCase(),
        kind: "api",
        handler: m[4] ?? null,
        calls: [],
        middleware: [],
        line: ln,
      };
      receiverOf.set(route, receiver);
      routes.push(route);
    }

  }
  // GoRouter declarative routes → frontend screens.
  routes.push(...goRoutes(lines, facts), ...materialRoutes(lines, facts));
  autoRouteInitials(lines, facts);

  // Pipeline middleware is inherited by the routes it wraps. `params` stay
  // absent on purpose: the handler is named, and the project-level join reads
  // its signature (`<id>` ↔ `String id`) and body.
  for (const pipeline of extractPipelines(lines)) {
    const api = routes.filter((r) => r.kind === "api");
    const named = api.filter((r) => pipeline.targets.has(receiverOf.get(r) ?? ""));
    for (const route of named.length > 0 ? named : api) {
      route.middleware.push(...pipeline.middleware);
      applyRouteMeta(route, { inheritedGuards: pipeline.guards });
    }
  }
  return routes;
}

// ─── Classes (with `with`/`implements` edges) ───────────────────────────────

/** Split a comma list of (possibly generic) type names into names, an import prefix kept (`away.Club`). */
function splitTypeList(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim().replace(/<.*$/, "").trim())
    .filter((s) => /^(?:[A-Za-z_$]\w*\.)?[A-Za-z_$]\w*$/.test(s));
}

/** Core value types — never a dependency, often a model field. */
const DART_VALUE_TYPES: ReadonlySet<string> = new Set([
  "int", "double", "num", "bool", "String", "DateTime", "Duration", "Uri", "RegExp", "BigInt", "Symbol",
  "List", "Map", "Set", "Object", "dynamic",
]);

/** Join a class declaration that may wrap across lines, up to its body `{`. */
function declarationText(lines: string[], startIdx: number): string {
  let text = "";
  for (let i = startIdx; i < Math.min(startIdx + 5, lines.length); i++) {
    text += " " + (lines[i] ?? "");
    if (lines[i]?.includes("{")) break;
  }
  return text;
}

/**
 * Wrap the generic class extractor to attach mixins (`with M1, M2`) and
 * interfaces (`implements I1, I2`) as `implements` edges — Dart's mixin model
 * maps onto interface-implementation the same way Ruby's does. Providing this
 * also triggers `regex-extractor.ts`'s method de-duplication, so a class method
 * isn't double-listed as a top-level function.
 */
/**
 * A field a class declares with a function type (`final void Function() onEnter;`, `final VoidCallback? onTap;`) is a
 * callable property: `x.onEnter()` through a parameter typed by the class, in any file, runs what the project stored in
 * it (core asks `PropertyInfo.callable`; a method is no property). Only a line at the class body's own depth is read.
 */
function callableFieldProperties(lines: readonly string[], classes: readonly ClassInfo[]): void {
  const FIELD = /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:static\s+)?(?:late\s+)?(?:final\s+)?(?:const\s+)?([^=;(){},]*?(?:Function\s*(?:<[^>]*>)?\s*\([^()]*\)|\w+)\??)\s+([A-Za-z_$][\w$]*)\s*[;=]/;
  for (const cls of classes) {
    let depth = 0;
    let opened = false;
    for (let i = cls.line - 1; i < Math.min(cls.endLine, lines.length); i++) {
      const line = lines[i]!.replace(/\/\/.*$/, "");
      if (opened && depth === 1) {
        const m = FIELD.exec(line);
        const type = m?.[1]?.trim();
        if (m && type && FUNCTION_TYPE.test(type) && !/^(?:return|await|throw|yield)\b/.test(type) && !cls.properties.some((p) => p.name === m[2])) {
          cls.properties.push({ name: m[2]!, type, visibility: m[2]!.startsWith("_") ? "private" : "public", isStatic: /\bstatic\b/.test(line), isReadonly: /\bfinal\b/.test(line), callable: true });
        }
      }
      for (const ch of line) {
        if (ch === "{") { depth++; opened = true; }
        else if (ch === "}") depth--;
      }
    }
  }
}

function extractDartClasses(lines: string[], fns: FunctionInfo[]): ClassInfo[] {
  const classes = extractClassesWithSpec(lines, dartSpec);
  for (const cls of classes) {
    const decl = declarationText(lines, cls.line - 1);
    const seen = new Set<string>(cls.implements ?? []);
    const withM = decl.match(/\bwith\s+([^{]*?)(?:\s+implements\b|\s*\{|$)/);
    if (withM) {
      for (const n of splitTypeList(withM[1]!)) seen.add(n);
      // `class Coach with Trainable`: the mixin's members are the class's, after its own and before its base's.
      cls.mixins = splitTypeList(withM[1]!).map((n) => ({ name: n.replace(/<.*$/, ""), kind: "include" as const }));
    }
    const implM = decl.match(/\bimplements\s+([^{]*?)(?:\s*\{|$)/);
    if (implM) for (const n of splitTypeList(implM[1]!)) seen.add(n);
    cls.implements = [...seen];
    // An enum's value list (`venus(4.8e24);`) is shaped like a signature.
    if (/^\s*enum\b/.test(lines[cls.line - 1] ?? "")) continue;
    addBodyLevelMembers(lines, cls, dartSpec, parseDartParam);
    // `Player get captain => …`: read like a field (`roster.captain.save()` is typed through it).
    for (const line of lines.slice(cls.line, Math.max(cls.line, cls.endLine - 1))) {
      const getter = /^\s{1,4}(?:static\s+)?([A-Z][\w$]*(?:<[^()]*?>)?\??)\s+get\s+([A-Za-z_$][\w$]*)\s*(?:=>|\{|async)/.exec(line);
      if (getter && !cls.properties.some((p) => p.name === getter[2])) {
        cls.properties.push({ name: getter[2]!, type: getter[1]!.replace(/\?$/, ""), visibility: getter[2]!.startsWith("_") ? "private" : "public", isStatic: false, isReadonly: true, accessor: true });
      }
    }
    // A State's `widget` is the StatefulWidget it was created for: `widget.repo.load()` reads that class's field.
    const stateOf = /\bextends\s+(?:Consumer)?State\s*<\s*([A-Za-z_$][\w$]*)\s*>/.exec(decl)?.[1];
    if (stateOf && !cls.properties.some((p) => p.name === "widget")) {
      cls.properties.push({ name: "widget", type: stateOf, visibility: "public", isStatic: false, isReadonly: true });
    }
    const values = dartFieldValues(lines, cls);
    if (values) cls.fieldValues = values;
    if (/\bclass\b/.test(decl) && isDartInterface(decl, cls, lines)) cls.kind = "interface";
  }
  // A Riverpod read keyed by a provider declared in this file has that
  // provider's declared type too.
  if (lines.some((l) => l.includes("Provider") || l.includes("riverpod"))) {
    const providers = riverpodProviderTypes(lines);
    applyProviderTypes(fns, providers);
    for (const cls of classes) applyProviderTypes(cls.methods, providers);
  }
  return classes;
}

// ─── Flutter UI (the screen half) ───────────────────────────────────────────

/** Event-handler named arguments on Flutter widgets, with the element each usually sits on. */
const FLUTTER_EVENT_RE = new RegExp(`\\b(${FLUTTER_EVENTS})\\s*:\\s*([^,\\n]*)`, "g");

/** Widget constructors by the interactive element they render. */
const FLUTTER_ELEMENT_OF: ReadonlyArray<[RegExp, InteractiveElementInfo["element"]]> = [
  [/\b(?:Elevated|Text|Outlined|Icon|Filled|Floating(?:Action)?|Cupertino|Back|Close|Menu|Popup\w*|Dropdown\w*|Segmented)?Button(?:\.\w+)?\s*\(/, "button"],
  [/\b(?:TextField|TextFormField|CupertinoTextField|EditableText)\s*\(/, "input"],
  [/\bForm\s*\(/, "form"],
  [/\bDropdown\w*\s*\(/, "select"],
  [/\b(?:Checkbox|Switch|Radio|Slider|CupertinoSwitch)\w*\s*\(/, "input"],
  [/\b(?:InkWell|GestureDetector|ListTile|InkResponse|Card|Dismissible|RefreshIndicator)\s*\(/, "custom"],
];

/**
 * `() => _save(ctx)` → `_save`; `_save` → `_save`; `widget.onTap` → `widget.onTap`;
 * `() => Navigator.of(context).pop()` → `Navigator.of`; a block body (`() {`) → null;
 * `null` → null.
 */
function flutterHandlerName(expr: string): string | null {
  let t = expr.trim().replace(/(?<![,;)\s])[,;)\s]+$/, "");
  if (!t || t === "null") return null;
  // `enable ? onTap : null`, `busy ? null : _save`: the branch that is a handler, not the condition.
  const ternary = /^[^?:]+\?\s*([^:]+?)\s*:\s*(.+)$/.exec(t);
  if (ternary && !/=>/.test(ternary[0]!.split("?")[0]!)) {
    const [yes, no] = [ternary[1]!.trim(), ternary[2]!.trim()];
    return yes !== "null" ? flutterHandlerName(yes) : no !== "null" ? flutterHandlerName(no) : null;
  }
  const arrow = t.match(/^\(?[^()]*\)?\s*(?:async\s*)?=>\s*(.*)$/);
  if (arrow) t = arrow[1]!.trim();
  else if (/^\(?[^()]*\)?\s*(?:async\s*)?\{/.test(t)) return null;
  if (/^\{/.test(t)) return null;
  const callee = t.match(/^(?:await\s+)?([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)/);
  return callee ? callee[1]! : null;
}

/** Widget constructor the named argument on line `i` belongs to: the nearest earlier (or same) line opening one. */
function flutterElementAt(lines: string[], i: number): InteractiveElementInfo["element"] {
  for (let j = i; j >= Math.max(0, i - 12); j--) {
    const l = lines[j]!;
    for (const [re, element] of FLUTTER_ELEMENT_OF) if (re.test(l)) return element;
  }
  return "custom";
}

function extractFlutterInteractiveElements(lines: string[]): InteractiveElementInfo[] {
  const out: InteractiveElementInfo[] = [];
  const closures = new Map(flutterClosureHandlers(lines).map((c) => [`${c.line}:${c.column}`, c.name]));
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.includes("on")) continue;
    FLUTTER_EVENT_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = FLUTTER_EVENT_RE.exec(line)) !== null) {
      // A declaration (`final VoidCallback? onTap;`, `required this.onTap,`) is no handler.
      if (/\b(?:final|required|this\.|VoidCallback|Function)\b/.test(line.slice(0, m.index + 2))) continue;
      let expr = m[2]!;
      // `onTap: enable⏎ ? () async { … }⏎ : null`: a conditional written over lines — its branches.
      if (/^\s*[A-Za-z_$][\w$.!]*\s*$/.test(expr) && /^\s*\?/.test(lines[i + 1] ?? "")) {
        const yes = (lines[i + 1] ?? "").replace(/^\s*\?\s*/, "");
        const elseAt = lines.slice(i + 2, i + 40).findIndex((l) => /^\s*:\s*/.test(l));
        const no = elseAt >= 0 ? lines[i + 2 + elseAt]!.replace(/^\s*:\s*/, "") : "null";
        expr = `${expr.trim()} ? ${yes.trim() || "null"} : ${no.trim() || "null"}`;
      }
      const handler = closures.get(`${i + 1}:${m.index}`) ?? flutterHandlerName(expr);
      out.push({ element: flutterElementAt(lines, i), event: m[1]!, handler, line: i + 1 });
    }
  }
  return out;
}

/** A closure handler: `onPressed: () => unawaited(ref.read(p.notifier).start())`, `onTap: () { … }`. */
interface FlutterClosure {
  /** 1-based line of the `onX:` argument, and its column. */
  line: number;
  column: number;
  /** Pseudo-function name the element's handler names: `<onPressed@218>`. */
  name: string;
  /**
   * The callback the widget is handed, written as the whole value (`onTap: onTap`, `onTap: widget.onTap`): no closure
   * holds a call, so the function stands for running that callback (`flutterClosureFunctions` gives it the call,
   * `closureValueFlow` the `invoke`). Unset for a closure written out.
   */
  bare?: string;
  /**
   * A method of a typed receiver handed on whole (`onPressed: controller.sellCar`, `onTap: _model.clear`): the function
   * stands for running it, with the receiver's typing copied from the method around it (`receiverTearOffs`).
   */
  tearOff?: string;
  /** 0-based [start, end] line span of the closure, and the columns it starts and ends at. */
  start: number;
  startCol: number;
  end: number;
  endCol: number;
}

/**
 * The inline closures handed to widget events, as spans. A closure has no name
 * of its own, so its element named only the first call in it — `unawaited`,
 * `setState`, `ContextHelper` — and the trace stopped there. Each becomes a
 * pseudo-function `<onPressed@218>` holding the closure's calls (see
 * `flutterClosureFunctions`), the way an inline JS arrow's calls belong to it.
 * A closure that only forwards to one named function (`() => _save(ctx)`)
 * keeps that function as its handler.
 */
/** The first non-blank line at or after `from`, or `""` when none is left. */
function nextCodeLine(lines: readonly string[], from: number): string {
  for (let j = from; j < lines.length; j++) if (lines[j]!.trim()) return lines[j]!;
  return "";
}

/** A value that is only `receiver.member` of a lowercase receiver (a parameter, local or field; never a widget, a context or a type). */
const TEAR_OFF = /^((?!(?:widget|context|this|super|ctx)\.)_?[a-z]\w*\.[a-z_]\w*)!?\s*(?:,|\)|$)/;

function flutterClosureHandlers(lines: string[]): FlutterClosure[] {
  const out: FlutterClosure[] = [];
  let names: Set<string> | undefined;
  /** The callback names the file is handed, read on first use. */
  const callbacks = (): Set<string> => (names ??= dartCallbackNames(lines));
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.includes("on")) continue;
    FLUTTER_EVENT_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = FLUTTER_EVENT_RE.exec(line)) !== null) {
      if (/\b(?:final|required|this\.|VoidCallback|Function)\b/.test(line.slice(0, m.index + 2))) continue;
      const valueAt = m.index + m[0].length - m[2]!.length;
      const head = line.slice(valueAt).trimStart();
      const headAt = line.length - head.length;
      const closure = /^\([^()]*\)\s*(?:async\s*)?(=>|\{)/.exec(head);
      if (!closure) {
        // `onTap: onTap`, `onTap: widget.onTap`: the click runs the callback the widget is handed.
        const bare = BARE_CALLBACK.exec(head);
        // `onTap: onTap⏎ ? () { … }⏎ : null`: the value goes on over lines as a conditional, which the element expands.
        const continued = bare && head.length === bare[0].length && /^\s*[?:]/.test(nextCodeLine(lines, i + 1));
        if (bare && !continued && callbacks().has(bare[2]!)) {
          out.push({ line: i + 1, column: m.index, name: `<${m[1]}@${i + 1}>`, start: i, startCol: headAt, end: i, endCol: headAt + bare[1]!.length, bare: bare[1]! });
          continue;
        }
        // `onTap: enabled ? onTap : null`, `onTap: disabled ? null : onTap`: the click runs the callback inside the condition.
        const bareIsCallback = !!bare && callbacks().has(bare[2]!);
        const at = bareIsCallback ? -1 : wrappedCallbackAt(head);
        const inner = at >= 0 ? BARE_CALLBACK.exec(head.slice(at)) : null;
        // A condition that goes on over lines (`enabled ? onTap⏎ : () { … }`) is the element's own expansion.
        const wrapContinued = () => head.slice(at + inner![1]!.length).trim() === "" && /^\s*[?:]/.test(nextCodeLine(lines, i + 1));
        if (inner && !wrapContinued() && callbacks().has(inner[2]!)) {
          out.push({ line: i + 1, column: m.index, name: `<${m[1]}@${i + 1}>`, start: i, startCol: headAt + at, end: i, endCol: headAt + at + inner[1]!.length, bare: inner[1]! });
          continue;
        }
        // `onPressed: controller.sellCar`: a method of a receiver the file types, handed on whole.
        const tear = TEAR_OFF.exec(head);
        if (tear && !continued) out.push({ line: i + 1, column: m.index, name: `<${m[1]}@${i + 1}>`, start: i, startCol: headAt, end: i, endCol: headAt + tear[1]!.length, tearOff: tear[1]! });
        continue;
      }
      const span = closureEnd(lines, i, headAt);
      if (!span) continue;
      // `() => _save(ctx)` forwards to a named function: that name is the handler.
      if (closure[1] === "=>" && span.line === i) {
        const body = line.slice(headAt + closure[0].length, span.col).trim();
        // A callback the widget is handed is no function to name: the closure is the handler, and holds the call.
        const forwarded = /^(?:await\s+)?(_?[a-z]\w*)\s*\([^()]*\)$/.exec(body);
        if (forwarded && !/^(?:unawaited|setState|print)\b/.test(body) && !callbacks().has(forwarded[1]!)) continue;
      }
      out.push({ line: i + 1, column: m.index, name: `<${m[1]}@${i + 1}>`, start: i, startCol: valueAt, end: span.line, endCol: span.col });
    }
  }
  return out;
}

/**
 * The names the file declares as function-typed fields or parameters — `final void Function(Club)? onSelect;`,
 * `required this.onSave`, `VoidCallback onRefresh`: a call of one runs whatever the parent passed, never a function
 * of that name elsewhere.
 */
function dartCallbackNames(lines: string[]): Set<string> {
  const text = lines.join("\n");
  const names = new Set<string>();
  for (const m of text.matchAll(/\bthis\.([A-Za-z_$][\w$]*)/g)) names.add(m[1]!);
  for (const m of text.matchAll(/\b(?:Function\s*(?:<[^>]*>)?\s*\([^()]*\)|VoidCallback|\w*Callback|ValueChanged<[^;]*?>|ValueSetter<[^;]*?>|\w*Handler)\??\s+([A-Za-z_$][\w$]*)\b/g)) names.add(m[1]!);
  return names;
}

/** Where the closure starting at `lines[line][col]` ends: the `,`/`)` closing its argument at depth 0, or its block's `}`. */
function closureEnd(lines: string[], line: number, col: number): { line: number; col: number } | null {
  let depth = 0;
  let sawBlock = false;
  for (let l = line; l < Math.min(lines.length, line + 200); l++) {
    const text = lines[l]!;
    for (let c = l === line ? col : 0; c < text.length; c++) {
      const ch = text[c]!;
      if (ch === "/" && text[c + 1] === "/") break;
      if (ch === "'" || ch === '"') {
        const close = text.indexOf(ch, c + 1);
        c = close < 0 ? text.length : close;
        continue;
      }
      if (ch === "(" || ch === "[" || ch === "{") {
        if (ch === "{" && depth === 0 && !sawBlock) sawBlock = true;
        depth++;
      } else if (ch === ")" || ch === "]" || ch === "}") {
        depth--;
        if (depth < 0) return { line: l, col: c };
        if (depth === 0 && ch === "}" && sawBlock) return { line: l, col: c + 1 };
      } else if (ch === "," && depth === 0) return { line: l, col: c };
    }
  }
  return null;
}

/** The closure handlers as pseudo-functions, each with the calls inside its span. */
function flutterClosureFunctions(lines: string[]): FunctionInfo[] {
  if (!lines.some((l) => FLUTTER_EVENT_HINT.test(l))) return [];
  const out: FunctionInfo[] = [];
  // Every pop that hands a value back is written with `.pop`.
  const mayPop = lines.some((l) => l.includes(".pop"));
  for (const c of flutterClosureHandlers(lines)) {
    const span = lines.map((text, i) => {
      if (i < c.start || i > c.end) return "";
      const from = i === c.start ? c.startCol : 0;
      const to = i === c.end ? c.endCol : text.length;
      return " ".repeat(from) + text.slice(from, to);
    });
    const calls = c.bare || c.tearOff
      ? [{ name: (c.bare ?? c.tearOff)!, kind: "internal" as const, target: null, line: c.line, column: c.startCol, confidence: "EXTRACTED" as const }]
      : extractCallsFromBody(span, c.start, c.end + 1, dartSpec.lineCommentPrefixes, dartSpec.callPatterns, undefined, dartSpec.bareCallsAreSelf, dartSpec.keywordsCaseSensitive);
    // A closure that only pops with a value (`() => Navigator.pop(ctx, true)`) holds no call the reader keeps, yet it is the
    // click's handler: its function stays, for `dialogResultContinuations` to give it the way on.
    if (calls.length === 0 && !(mayPop && POP_WITH_VALUE.test(span.slice(c.start, c.end + 1).join("\n")))) continue;
    out.push({ name: c.name, params: [], returnType: null, isAsync: false, isExported: false, decorators: [], calls, line: c.line, endLine: c.end + 1 });
  }
  return out;
}

const FLUTTER_EVENT_HINT = /\bon(?:Pressed|Tap|LongPress|DoubleTap|Changed|Submitted|EditingComplete|Saved|Selected|FieldSubmitted|Toggle|Refresh|Dismissed)\s*:/;

/** Widget base classes whose subclasses can be screens. */
const FLUTTER_WIDGET_BASE_RE =
  /^(?:StatelessWidget|StatefulWidget|ConsumerWidget|ConsumerStatefulWidget|HookWidget|HookConsumerWidget|StatelessHookWidget|StatefulHookWidget|StatelessHookConsumerWidget|StatefulHookConsumerWidget)$/;
/** `Navigator.push(context, … (_) => SettingsPage())` / `context.push('/settings')` / `context.push(SettingsPage.routeName)` / `context.router.push(SettingsRoute())` / `showDialog(… SettingsDialog(`. */
const FLUTTER_NAV_RE = [
  /\bcontext\.(?:push|go|replace|pushReplacement|pushNamed|goNamed)\s*\(\s*(?:['"]([^'"]+)['"]|([A-Z]\w*)\.(?:routeName|routePath|route|path|name)\b)/g,
  // Flutter's own named routes: `Navigator.pushNamed(context, '/details')`, `Navigator.of(context).pushNamed(TablePage.routeName)`, GetX `Get.toNamed('/x')`.
  /\b(?:Navigator(?:\.of\(\s*\w+\s*(?:,[^)]*)?\))?|[nN]avigator|navigatorKey\.currentState!?|Get)\.(?:pushNamed|pushReplacementNamed|popAndPushNamed|pushNamedAndRemoveUntil|restorablePushNamed|toNamed|offNamed|offAllNamed)\s*(?:<[^>]*>)?\(\s*(?:\w+\s*,\s*)?(?:['"]([^'"]+)['"]|([A-Z]\w*)\.(?:routeName|routePath|route|path|name)\b)/g,
  /\b(?:Navigator(?:\.of\(\w+\))?|context\.router|router|_router|appRouter)\.(?:push|pushReplacement|pushAndRemoveUntil|navigate|replace)\w*\s*\([^;]*?\b(?:=>\s*(?:const\s+)?|\(\s*)([A-Z]\w*)(?:Route|Page|Screen)?\s*\(/g,
  /\bshow(?:Dialog|ModalBottomSheet|CupertinoDialog|GeneralDialog|Menu)\s*(?:<[^>]*>)?\s*\([^;]*?=>\s*(?:const\s+)?([A-Z]\w*)\s*\(/g,
  // auto_route: `context.pushRoute(AlbumRoute(id: x))`, `context.replaceRoute(const LoginRoute())`,
  // `ref.read(appRouterProvider).navigate(const MainRoute())`, `AutoRouter.of(context).push(…)`.
  /\b(?:context|\w*[rR]outer(?:Provider\))?|AutoRouter\.of\(\w+\))\.(?:pushRoute|replaceRoute|navigate|navigateTo|popAndPush|pushAndPopUntil|replaceAll|push|replace)\w*\s*\(\s*(?:const\s+)?(?:\[\s*(?:const\s+)?)?([A-Z]\w*Route)\s*\(/g,
];

/**
 * A function called with a context and a widget it constructs: `openPage(context, const ClubPage())`,
 * `pushPage<bool>(\n  context,\n  ClubPage(id: id),\n)` — the shape of a navigation helper's call.
 */
const FLUTTER_HANDED_RE = /(?<![\w$.])([a-z]\w*)\s*(?:<[^<>()]*>)?\(\s*[\w.!]*[cC]ontext\s*,\s*(?:const\s+)?([A-Z]\w*)(?:\.\w+)?\s*(?:<[^<>()]*>)?\(/g;

/** A navigator push: `Navigator.of(context).push(`, `Navigator.pushReplacement(`, `navigator.pushAndRemoveUntil(`. */
const NAVIGATOR_PUSH_RE = /\b[Nn]avigator(?:State)?\b[^;]*?\.push\w*\s*\(|\bNavigator\.push\w*\s*\(/;

/**
 * Functions that open the widget they are handed: a `Widget` parameter the body
 * mentions, beside a navigator push (`openPage(BuildContext context, Widget page)`
 * → `Navigator.of(context).push(_buildPageRoute(page))`).
 */
function flutterNavigationHelpers(lines: string[], functions: FunctionInfo[]): string[] {
  const out: string[] = [];
  for (const fn of functions) {
    const widgetParams = fn.params.filter((p) => p.type === "Widget" || p.type === "Widget?");
    if (widgetParams.length === 0) continue;
    const body = lines.slice(fn.line - 1, fn.endLine).join("\n");
    const open = body.indexOf("{");
    const inner = open < 0 ? body : body.slice(open);
    if (!NAVIGATOR_PUSH_RE.test(inner)) continue;
    if (widgetParams.some((p) => new RegExp(`(?<![\\w$])${p.name}(?![\\w$])`).test(inner))) out.push(fn.name);
  }
  return out;
}

/**
 * Framework widgets a dialog or sheet builder returns first (`AlertDialog`, `MultiBlocProvider(…)`
 * around the app's own dialog, a bloc it creates): never a screen of the app.
 */
const FLUTTER_FRAMEWORK_TARGET_RE =
  /^(?:(?:Cupertino)?(?:Alert|Simple|About)?Dialog|CupertinoActionSheet|CupertinoPopupSurface|DatePickerDialog|TimePickerDialog|Material|Container|Padding|SafeArea|SizedBox|Center|Align|Column|Row|Stack|Wrap|ListView|SingleChildScrollView|DraggableScrollableSheet|BottomSheet|AnimatedBuilder|StatefulBuilder|LayoutBuilder|Builder|Consumer|ProviderScope|UncontrolledProviderScope|(?:Multi)?(?:Bloc|Repository)Provider|BlocBuilder|BlocConsumer|BlocListener|\w+(?:Bloc|Cubit))$/;

/**
 * Flutter screens: a widget class that renders a `Scaffold` (or a Cupertino
 * page scaffold), is annotated `@RoutePage`, or is named `*Page` / `*Screen`.
 * A `State<X>` class belongs to the screen `X` — its body is scanned for the
 * screen's navigation. `components` stay empty: the widget tree is code, not a
 * designer file; the interactive elements carry the handlers.
 *
 * Beside the screens, the file's UI components (`FileAnalysis.uiComponents`):
 * every public widget, every screen, and every other public class whose code
 * navigates (an action a sheet lists), with the names of other files it builds
 * and where it navigates — core joins them across files.
 */
function extractFlutterScreens(lines: string[], filePath: string, classes: ClassInfo[]): ScreenInfo[] {
  return flutterUi(lines, filePath, classes).screens;
}

interface FlutterUi {
  screens: ScreenInfo[];
  components: UiComponentInfo[];
}

/** Per file (the `lines` array the extractor hands both hooks): screens and components are read in one pass. */
const flutterUiMemo = new WeakMap<string[], FlutterUi>();

/** `SettingsTile(`, `const SettingsTile(`, `SettingsTile<Car>(`, `SettingsTile.compact(`: a name the body constructs. */
const FLUTTER_BUILD_RE = /(?<![\w$.])(_*[A-Z][\w$]*)(?:\.[a-z]\w*)?\s*(?:<[^>()]*>)?\(/g;

/** The text inside the bracket at `open` and its match (string literals skipped), or null. */
function bracketedText(text: string, open: number): string | null {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if ((ch === ")" || ch === "]" || ch === "}") && --depth === 0) return text.slice(open + 1, i);
  }
  return null;
}

/** The named arguments an argument list passes at its top level: `appBar: x, title: y` → appBar, title. */
function namedArgs(args: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  const take = (segment: string) => {
    const m = /^\s*([A-Za-z_]\w*)\s*:(?!:)/.exec(segment);
    if (m) out.push(m[1]!);
  };
  for (let i = 0; i < args.length; i++) {
    const ch = args[i]!;
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    else if (ch === "," && depth === 0) {
      take(args.slice(start, i));
      start = i + 1;
    }
  }
  take(args.slice(start));
  return out;
}

/**
 * A widget's constructor parameters whose default value builds a widget
 * (`{this.appBar = const MainAppBar(), …}`): parameter → the names built, and
 * the spans of the parameter lists in `body`.
 */
function constructorDefaults(body: string, name: string): { defaults: Map<string, Set<string>>; ranges: Array<[number, number]> } {
  const defaults = new Map<string, Set<string>>();
  const ranges: Array<[number, number]> = [];
  if (!body.includes("=")) return { defaults, ranges };
  const ctorRe = new RegExp(`(?<![\\w$.])(?:const\\s+|factory\\s+)?${escapeRegex(name)}(?:\\.\\w+)?\\s*\\(`, "g");
  let c: RegExpExecArray | null;
  while ((c = ctorRe.exec(body)) !== null) {
    const open = c.index + c[0].length - 1;
    const params = bracketedText(body, open);
    if (params === null || !params.includes("=")) continue;
    ranges.push([open, open + params.length + 1]);
    for (const d of params.matchAll(/(?:\bthis\.|\bsuper\.)?\b([A-Za-z_]\w*)\s*=\s*(?:const\s+)?(_*[A-Z][\w$]*)(?:\.[a-z]\w*)?\s*(?:<[^>()]*>)?\(/g)) {
      (defaults.get(d[1]!) ?? defaults.set(d[1]!, new Set()).get(d[1]!)!).add(d[2]!);
    }
  }
  return { defaults, ranges };
}

function flutterUi(lines: string[], filePath: string, classes: ClassInfo[]): FlutterUi {
  const memo = flutterUiMemo.get(lines);
  if (memo) return memo;
  const screens: ScreenInfo[] = [];
  const components: UiComponentInfo[] = [];
  const stateOf = new Map<string, ClassInfo>(); // screen class → its State class
  for (const cls of classes) {
    // `extends State<GaragePage>` / `extends ConsumerState<GaragePage>` (Riverpod) — the class row may keep
    // the base without its type argument, or none when the header wraps (`class _GarageState⏎    extends State<GaragePage>`).
    const m = cls.extends?.match(/^(?:Consumer)?State<\s*([A-Za-z_$][\w$]*)/) ??
      (!cls.extends || /^(?:Consumer)?State$/.test(cls.extends) ? /^[^{]*?\bextends\s+(?:Consumer)?State\s*<\s*([A-Za-z_$][\w$]*)/.exec(lines.slice(cls.line - 1, cls.line + 2).join(" ")) : null);
    if (m) stateOf.set(m[1]!, cls);
  }
  const states = new Set(stateOf.values());
  const bodyOf = (cls: ClassInfo): string => lines.slice(cls.line - 1, cls.endLine).join("\n");
  // Every widget of the file, with the body its State adds: a screen navigates through the
  // widgets of its file it builds (`_AlbumCard(…)` whose `onTap` pushes a route) as well.
  const widgets = new Map<string, { cls: ClassInfo; body: string; screen: boolean }>();
  for (const cls of classes) {
    const base = cls.extends?.replace(/<.*$/, "") ?? "";
    if (!FLUTTER_WIDGET_BASE_RE.test(base)) continue;
    const own = bodyOf(cls);
    const state = stateOf.get(cls.name);
    const annotated = cls.decorators.some((d) => /^RoutePage\b/.test(d)) || /@RoutePage\b/.test(lines[Math.max(0, cls.line - 2)] ?? "");
    // Whether it is a screen is read off the widget's own body and its State's — a StatefulWidget
    // page renders its `Scaffold` from the State. A private widget is read off its own body alone:
    // a routed widget often wraps another of its file whose State renders the `Scaffold`, and that
    // one is the page's body, not a page.
    const body = own + (state ? "\n" + bodyOf(state) : "");
    const scaffold = /\b(?:Scaffold|CupertinoPageScaffold|CupertinoTabScaffold|AdaptiveScaffold)\s*(?:\.\w+\s*)?\(/.test(cls.name.startsWith("_") ? own : body);
    widgets.set(cls.name, { cls, body, screen: annotated || scaffold || /(?:Page|Screen)$/.test(cls.name) });
  }
  /** Adds where `body` navigates to `into`; returns the names it shows as a dialog or route (opened, not built in place). */
  const navigationOf = (body: string, self: string, into: Set<string>): Set<string> => {
    const opened = new Set<string>();
    for (const re of FLUTTER_NAV_RE) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(body)) !== null) {
        const raw = m[1] ?? m[2];
        if (!raw) continue;
        opened.add(raw);
        // `showDialog(… => AlertDialog(…))` opens a framework widget, no screen of the app.
        if (FLUTTER_FRAMEWORK_TARGET_RE.test(raw)) continue;
        const target = screenOfTarget(raw);
        if (target !== self) into.add(target);
      }
    }
    return opened;
  };
  // A widget's navigation and what it builds, through the file's other widgets it builds,
  // transitively — never into a screen of the file, nor into what it opens as a dialog
  // (whose own navigation is the dialog's). What its constructor builds as a parameter's
  // default (`this.appBar = const MainAppBar()`) is built only when a builder leaves that
  // parameter out: kept apart, with the named arguments each builder passes.
  const declared = new Set(classes.map((c) => c.name));
  /** `openPage(context, ClubPage(…))`: a function handed a widget this body constructs — a navigation helper, if core finds one of that name. */
  const handedOf = (body: string, into: Map<string, Set<string>>): void => {
    FLUTTER_HANDED_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = FLUTTER_HANDED_RE.exec(body)) !== null) {
      if (FLUTTER_FRAMEWORK_TARGET_RE.test(m[2]!)) continue;
      (into.get(m[1]!) ?? into.set(m[1]!, new Set()).get(m[1]!)!).add(m[2]!);
    }
  };
  const closure = (name: string, body: string) => {
    const navigatesTo = new Set<string>();
    const navigatesVia = new Map<string, Set<string>>();
    const builds = new Set<string>();
    const passes = new Map<string, Set<string>>();
    const defaults = new Map<string, Set<string>>();
    const seen = new Set([name]);
    const queue: Array<{ body: string; self: string; passed: Set<string> | null }> = [{ body, self: name, passed: null }];
    const argsAt = (text: string, m: RegExpExecArray): Set<string> => {
      const args = bracketedText(text, m.index + m[0].length - 1);
      return new Set(args ? namedArgs(args) : []);
    };
    const fold = (built: string, passed: Set<string> | null): boolean => {
      const w = widgets.get(built);
      if (!w) return false;
      if (!seen.has(built)) {
        seen.add(built);
        if (!w.screen) queue.push({ body: w.body, self: built, passed });
      }
      return true;
    };
    const add = (built: string, named: Set<string>): void => {
      if (declared.has(built) || built.startsWith("_") || /Route$/.test(built)) return;
      builds.add(built);
      const before = passes.get(built);
      passes.set(built, before ? new Set([...before].filter((n) => named.has(n))) : named);
    };
    while (queue.length > 0) {
      const next = queue.shift()!;
      const opened = navigationOf(next.body, name, navigatesTo);
      handedOf(next.body, navigatesVia);
      const ctor = constructorDefaults(next.body, next.self);
      for (const [param, names] of ctor.defaults) {
        for (const built of names) {
          // The builder's own defaults are kept apart; a folded widget's are built unless its builder passes the parameter.
          if (next.self === name) {
            if (!widgets.has(built)) (defaults.get(param) ?? defaults.set(param, new Set()).get(param)!).add(built);
          } else if (!next.passed?.has(param) && !fold(built, null)) add(built, new Set());
        }
      }
      FLUTTER_BUILD_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = FLUTTER_BUILD_RE.exec(next.body)) !== null) {
        const built = m[1]!;
        if (opened.has(built)) continue;
        if (ctor.ranges.some(([from, to]) => m!.index >= from && m!.index <= to)) continue;
        const named = argsAt(next.body, m);
        if (!fold(built, named)) add(built, named);
      }
    }
    for (const [param, names] of defaults) for (const n of names) if (builds.has(n)) names.delete(n);
    return { navigatesTo, builds, passes, defaults, navigatesVia };
  };
  for (const cls of classes) {
    const own = widgets.get(cls.name);
    if (own) {
      const { navigatesTo, builds, passes, defaults, navigatesVia } = closure(cls.name, own.body);
      if (own.screen) {
        screens.push({
          name: cls.name,
          formType: "FlutterPage",
          caption: null,
          dimensions: null,
          components: [],
          filePath,
          routePath: null,
          navigatesTo: [...navigatesTo],
        });
      }
      const defaultBuilds = [...defaults].filter(([, names]) => names.size > 0);
      // A private widget is folded into the widgets of its file that build it.
      if ((own.screen || !cls.name.startsWith("_")) && (builds.size > 0 || navigatesTo.size > 0 || defaultBuilds.length > 0 || navigatesVia.size > 0)) {
        const component: UiComponentInfo = { name: cls.name, line: cls.line, builds: [...builds].sort(), navigatesTo: [...navigatesTo].sort() };
        if (navigatesVia.size > 0) component.navigatesVia = Object.fromEntries([...navigatesVia].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([f, names]) => [f, [...names].sort()]));
        const passed = [...passes].filter(([, args]) => args.size > 0).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        if (passed.length > 0) component.passes = Object.fromEntries(passed.map(([n, args]) => [n, [...args].sort()]));
        if (defaultBuilds.length > 0) component.defaults = Object.fromEntries(defaultBuilds.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([p, names]) => [p, [...names].sort()]));
        components.push(component);
      }
      continue;
    }
    // Any other public class whose code navigates (`AssetActionBuilder` subclasses a sheet lists).
    if (cls.name.startsWith("_") || states.has(cls) || cls.kind === "interface") continue;
    const navigatesTo = new Set<string>();
    navigationOf(bodyOf(cls), cls.name, navigatesTo);
    if (navigatesTo.size > 0) components.push({ name: cls.name, line: cls.line, builds: [], navigatesTo: [...navigatesTo].sort() });
  }
  const ui = { screens, components };
  flutterUiMemo.set(lines, ui);
  return ui;
}

/** `@RestApi(baseUrl: 'https://…') abstract class ClubApi`: the class is the client, its base the literal. */
function retrofitClients(lines: string[]): HttpClientRegistration[] {
  const out: HttpClientRegistration[] = [];
  lines.forEach((l, i) => {
    if (!/^\s*@RestApi\b/.test(l)) return;
    let head = l;
    for (let k = i + 1; k < Math.min(lines.length, i + 6) && !/\bclass\s+\w+/.test(head); k++) head += " " + lines[k]!;
    const cls = /\bclass\s+([A-Za-z_$][\w$]*)/.exec(head)?.[1];
    if (!cls) return;
    const base = /\bbaseUrl\s*:\s*(?:'([^']*)'|"([^"]*)")/.exec(head.slice(0, head.indexOf("class")))?.slice(1, 3).find(Boolean);
    out.push({ client: cls, scope: "project", ...(base ? { base: { kind: "literal" as const, key: base } } : {}), line: i + 1 });
  });
  return out;
}

/**
 * pigeon's input files: `@HostApi() abstract class PitchSensorApi` (also `@FlutterApi()`, `@EventChannelApi()`) is a
 * platform channel to native code, so another file's `PitchSensorApi` field is no spec client even where that file
 * imports `package:openapi/`. Stated as a `notHttp` registration core withdraws the type by.
 */
function platformChannelApis(lines: string[]): HttpClientRegistration[] {
  if (!lines.some((l) => /@(?:HostApi|FlutterApi|EventChannelApi)\b/.test(l))) return [];
  const out: HttpClientRegistration[] = [];
  // Comments and strings (triple-quoted too) blanked, newlines kept, so an annotation in either is no annotation.
  const text = blankStringAwareComments(
    lines.join("\n").replace(/'''[\s\S]*?'''|"""[\s\S]*?"""/g, (m) => m.replace(/[^\n]/g, " ")),
    { quotes: "\"'", strings: "blank", stringsEndAtLine: true },
  );
  for (const m of text.matchAll(/^[ \t]*@(?:HostApi|FlutterApi|EventChannelApi)\b/gm)) {
    let pos = m.index + m[0].indexOf("@");
    // Walk the annotations in a row (`@ConfigurePigeon(…)` too); the first other token must be a class declaration.
    for (;;) {
      const at = /^@[\w.]+[ \t\r\n]*/.exec(text.slice(pos, pos + 200));
      if (!at) break;
      pos += at[0].length;
      if (text[pos] === "(") {
        const close = matchingBracket(text, pos, { pair: "()" });
        if (close < 0) break;
        pos = close + 1;
      }
      while (/\s/.test(text[pos] ?? "")) pos++;
    }
    const decl = /^(?:(?:abstract|interface|base|sealed|final|mixin)\s+)*class\s+([A-Za-z_$][\w$]*)/.exec(text.slice(pos, pos + 200));
    if (decl) out.push({ client: decl[1]!, scope: "project", notHttp: true, line: text.slice(0, pos).split("\n").length });
  }
  return out;
}

/** The `*Api` types an OpenAPI-generated client file names, each a proxy of itself (none without the `package:openapi/` import). */
function openapiClients(lines: string[]): HttpClientRegistration[] {
  if (!lines.some((l) => /^\s*import\s+['"]package:openapi\//.test(l))) return [];
  const out: HttpClientRegistration[] = [];
  const seen = new Set<string>();
  lines.forEach((l, i) => {
    if (/^\s*import\b/.test(l)) return;
    for (const m of l.matchAll(/(?<!@)\b([A-Z]\w*Api)\b(?=\s+[_a-z]\w*\s*[;=,)]|\s*\()/g)) {
      if (seen.has(m[1]!)) continue;
      seen.add(m[1]!);
      out.push({ client: m[1]!, scope: "project", proxyOf: m[1]!, line: i + 1 });
    }
  });
  return out;
}

/**
 * The API classes of an OpenAPI-generated Dart client (`package:openapi/api.dart`,
 * often a gitignored path dependency): `final LeaguesApi _api;` makes `_api.createLeague(…)`
 * the spec's `createLeague` operation of the `Leagues` tag. Each `*Api` type the file
 * names is registered as a proxy of itself, so the call carries that contract.
 */
function generatedApiClients(lines: string[]): HttpClientRegistration[] {
  const retrofit = retrofitClients(lines);
  return [...platformChannelApis(lines), ...(retrofit.length > 0 ? retrofit : openapiClients(lines))];
}

export const dartSpec: RegexLangSpec = {
  language: "dart",
  bareCallsAreSelf: true,
  keywordsCaseSensitive: true,
  extensions: [".dart"],
  blockStyle: "brace",
  lineCommentPrefixes: ["//", "///"],

  functionPatterns: [
    {
      pattern: DART_FUNCTION,
      isExported: (_line, name) => !name.startsWith("_"),
      isAsync: (line) => /\basync\b/.test(line),
    },
    {
      // A library's own top-level getter, at column 0: `FlagService get flagService { … }` / `get pit => Pit();`.
      pattern: new RegExp(String.raw`^(?:(?!(?:${STMT_KEYWORDS})\b)[A-Za-z_$][\w$.]*(?:<[^;=()]*>)?\??\s+)?get\s+([A-Za-z_$][\w$]*)\s*(?:=>|\{)`),
      isExported: (_line, name) => !name.startsWith("_"),
      isAsync: () => false,
    },
    {
      // A getter of a class, mixin or extension, indented: `FlagService get flags { … }` / `Club get club => Club(id);`.
      pattern: new RegExp(String.raw`^\s+(?:static\s+)?(?:(?!(?:${STMT_KEYWORDS})\b)[A-Za-z_$][\w$.]*(?:<[^;=()]*>)?\??\s+)?get\s+([A-Za-z_$][\w$]*)\s*(?:=>|\{|async\b)`),
      isExported: (_line, name) => !name.startsWith("_"),
      isAsync: (line) => /\basync\b/.test(line),
    },
    {
      // A setter, in a class or at the top level: `set best(Club v) { … }`, a function `best=` of its own beside any getter `best`.
      pattern: /^\s*(?:external\s+)?(?:static\s+)?(?:[A-Za-z_$][\w$.]*(?:<[^;=()]*>)?\??\s+)?set\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?:async\s*)?(?:=>|\{)/,
      isExported: (_line, name) => !name.startsWith("_"),
      isAsync: () => false,
      rename: (name) => `${name}=`,
    },
    {
      pattern: DART_FUNCTION_WRAPPED,
      isExported: (_line, name) => !name.startsWith("_"),
      isAsync: (line, lines, i) => dartAsyncAfterParams(lines, i, line),
      accept: (lines, i) => dartBodyFollows(lines, i, false),
    },
    {
      pattern: DART_NAME_AFTER_TYPE_LINE,
      isExported: (_line, name) => !name.startsWith("_"),
      isAsync: (line, lines, i) => dartAsyncAfterParams(lines, i, line),
      accept: (lines, i) => i > 0 && TYPE_ONLY_LINE.test(lines[i - 1]!) && !/^\s*(?:return|await)\b/.test(lines[i - 1]!) && dartBodyFollows(lines, i, false),
    },
  ],

  parseParam: parseDartParam,
  extractParams: (lines, i, name) => extractParamsFromDeclaration(lines, i, name, parseDartParam, true),
  parseReturnType: parseDartReturnType,
  extractModuleBindings: (lines) => dartModuleBindings(lines),

  /**
   * Fields: `final int id;`, `String? name;`, `late List<String> tags;`,
   * `int count = 0;`. A type is required (an untyped `var x = …` is skipped),
   * and only declarations at the class body's own brace depth count, so a
   * method local never becomes a field. Annotations sit inline
   * (`@JsonKey(name: 'x') final String name;`) or on their own line above
   * (`attributeLine`); both become decorators with the `@` dropped. A
   * non-nullable field without an initializer must be set by every
   * constructor — and by every `fromJson` — so it is `isRequired`.
   */
  propertyPatterns: [
    {
      pattern: new RegExp(
        String.raw`^\s*((?:@[\w.]+(?:\([^)]*\))?\s+)*)` + // (1) inline annotations
          String.raw`(?:(static)\s+)?((?:(?:final|const|late)\s+)*)` + // (2) static, (3) final/const/late
          String.raw`(?!(?:${STMT_KEYWORDS}|abstract|class|enum|mixin|extension|external|factory|operator|typedef|void)\b)` +
          String.raw`([A-Za-z_$][\w$.]*(?:<[^;=]*>)?\??)\s+` + // (4) type
          String.raw`([A-Za-z_$]\w*)\s*` + // (5) name
          String.raw`(?:(=)\s*.*|;)\s*$`, // (6) `=` when initialised
      ),
      build: (m, line) => {
        const type = m[4]!;
        const decorators = [...m[1]!.matchAll(/@([\w.]+(?:\([^)]*\))?)/g)].map((d) => d[1]!.replace(/\s+/g, " "));
        const prop: PropertyInfo = {
          name: m[5]!,
          type,
          visibility: m[5]!.startsWith("_") ? "private" : "public",
          isStatic: m[2] === "static" || /\bconst\b/.test(m[3]!),
          isReadonly: /\b(?:final|const)\b/.test(m[3]!),
        };
        if (decorators.length > 0) prop.decorators = decorators;
        if (m[6] !== "=" && !type.endsWith("?") && type !== "dynamic" && !prop.isStatic) prop.isRequired = true;
        if (m[6] === "=") {
          // `final UserRepo repo = getIt<UserRepo>(instanceName: 'pg');`
          const q = dartInitializerQualifier(line.slice(line.indexOf("=", line.indexOf(m[5]!) + m[5]!.length) + 1));
          if (q) prop.qualifier = q;
        }
        return prop;
      },
    },
    {
      // An untyped field whose initializer states its type — a construction
      // or a container lookup (`final _repo = getIt.get<UserRepo>();`,
      // `late final repo = PgRepo();`). Value types are left out so a model's
      // shape (`final createdAt = DateTime.now();`) is unchanged.
      pattern: /^\s*((?:@[\w.]+(?:\([^)]*\))?\s+)*)(?:(static)\s+)?((?:(?:final|const|late|var)\s+)+)([A-Za-z_$]\w*)\s*=\s*(.+?)\s*;\s*$/,
      build: (m) => {
        const init = dartInitializerType(m[5]!);
        if (!init || DART_VALUE_TYPES.has(init.type.replace(/[<?].*$/s, ""))) return null;
        const prop: PropertyInfo = {
          name: m[4]!,
          type: init.type || null,
          visibility: m[4]!.startsWith("_") ? "private" : "public",
          isStatic: m[2] === "static" || /\bconst\b/.test(m[3]!),
          isReadonly: /\b(?:final|const)\b/.test(m[3]!),
        };
        if (init.qualifier) prop.qualifier = init.qualifier;
        return prop.type || prop.qualifier ? prop : null;
      },
    },
  ],

  /** `@JsonKey(name: 'created_at')` / `@override` on the line above a declaration. */
  attributeLine: { pattern: /^\s*@([\w.]+(?:\([^)]*\))?)\s*$/ },

  extractRequestAccess: extractDartRequestAccess,

  // A name may hold `$` (`_$UserImpl`, `$Intent$NullableType` in generated code), as Dart allows.
  classPatterns: [
    {
      pattern:
        /^\s*(?:@[\w.]+\s*)*(?:abstract\s+|sealed\s+|base\s+|interface\s+|final\s+|mixin\s+)*class\s+([A-Za-z_$][\w$]*)/,
      getExtends: (line) => {
        const m = line.match(/\bextends\s+((?:[A-Za-z_$][\w$]*\.)?[A-Za-z_$][\w$]*)/);
        return m ? m[1]! : null;
      },
    },
    {
      pattern: /^\s*mixin\s+([A-Za-z_$][\w$]*)/,
      getExtends: (line) => {
        const m = line.match(/\bon\s+((?:[A-Za-z_$][\w$]*\.)?[A-Za-z_$][\w$]*)/);
        return m ? m[1]! : null;
      },
    },
    // `extension Squad<P extends Player> on P` too: a generic extension is a named one.
    { pattern: /^\s*extension\s+(?!type\b)([A-Za-z_$][\w$]*)\s*(?:<[^{]*?>\s*)?on\b/, getExtends: () => null },
    { pattern: /^\s*enum\s+([A-Za-z_$][\w$]*)/, getExtends: () => null },
  ],

  extractClasses: (lines, fns) => extractDartClasses(lines, fns),

  callPatterns: [...dartDiCallPatterns, STATIC_CHAIN_CALL, STATIC_FIELD_CALL, DOLLAR_NAME_CALL, NULL_ASSERTED_CALL],
  extractLocalTypes: extractDartLocalTypes,
  extractDiBindings: (lines) => extractDartDiBindings(lines),

  // Directives over several lines, conditional imports and `part`s need more than one line each.
  extractImports: (lines) => extractDartImports(lines),
  extractReExports: (lines) => extractDartReExports(lines),
  importPatterns: [],

  extractDataSources: (lines) => extractDartDataSources(lines),
  // Call sites of a project request wrapper (`ApiConnection().request(RequestType.GET, '/x')`).
  extractPathArgCalls: extractDartPathArgCalls,
  extractHttpClientRegistrations: (lines) => [...generatedApiClients(lines), ...dioClients(lines).registrations],
  extractHttpClientBases: (lines) => dioClients(lines).bases,
  extractHttpClientRebases: (lines) => dioClients(lines).rebases,
  extractRoutes: (lines, _classes, _file, _functions, facts) => extractDartRoutes(lines, facts),
  extractInteractiveElements: (lines) => extractFlutterInteractiveElements(lines),
  // Inline closure handlers as functions of their own (see `flutterClosureFunctions`).
  postProcessFunctions: (lines, fns) => {
    // An unnamed extension's members are its type's (extensions.ts).
    applyDartExtensionReceivers(lines, fns);
    inheritTestLocalTypes(lines, fns);
    // Writes and throws of a free function (a method's are read with its class's fields below).
    for (const fn of fns) applyEffects(fn, dartMemberEffects(lines, fn, null, false));
    // Element types of collections the body builds or is handed, and `is` narrowing.
    for (const fn of fns) addDartElementTypes(fn, lines, null);
    const closures = flutterClosureFunctions(lines);
    if (closures.length === 0) return fns;
    if (lines.some((l) => l.includes("Provider") || l.includes("riverpod"))) applyProviderTypes(closures, riverpodProviderTypes(lines));
    return [...fns, ...closures];
  },
  // The same for the members of a class, whose collection-typed fields a body iterates.
  postProcessClasses: (lines, classes) => {
    for (const cls of classes) {
      // A named extension's members are its type's (extensions.ts).
      applyDartExtensionReceivers(lines, cls.methods);
      const fields = fieldCollections(cls.properties);
      for (const m of cls.methods) addDartElementTypes(m, lines, fields);
      const declared = new Set(cls.properties.filter((p) => !p.accessor).map((p) => p.name));
      // A constructor — unnamed, named (`Club.guest(…)`, which the reader names `guest`) or a factory — initializes.
      const ctorHead = new RegExp(String.raw`^\s*(?:const\s+|factory\s+)*${escapeRegex(cls.name)}(?:\.[A-Za-z_$][\w$]*)?\s*\(`);
      const isCtor = (m: FunctionInfo) => m.name === cls.name || m.name.startsWith(`${cls.name}.`) || ctorHead.test(lines[m.line - 1] ?? "");
      for (const m of cls.methods) applyEffects(m, dartMemberEffects(lines, m, declared, isCtor(m)));
    }
    return classes;
  },
  extractValueFlow: (lines, analysis) => {
    callableFieldProperties(lines, analysis.classes);
    closureValueFlow(lines, analysis);
    receiverTearOffs(lines, analysis);
    dialogResultContinuations(lines, analysis);
    addGetterReads(lines, analysis);
  },
  extractScreens: (lines, filePath, classes) => extractFlutterScreens(lines, filePath, classes),
  extractUiComponents: (lines, filePath, classes) => flutterUi(lines, filePath, classes).components,
  extractNavigationHelpers: flutterNavigationHelpers,
};

/** The names a test closure declares itself (`final sut = build(club);`, `UserService sut = …`), typed or not: they hide an enclosing function's. */
const KEYWORD_LOCAL = /\b(?:final|var|late|const)\s+(?:[A-Za-z_$][\w$]*(?:<[^<>;=()]*>)?\??\s+)?([a-z_$][\w$]*)\s*[=;]/g;
const TYPED_LOCAL = /\b[A-Z][\w$]*(?:<[^<>;=()]*>)?\??\s+([a-z_$][\w$]*)\s*=(?!=)/g;

/**
 * A test closure sees what the functions around it declare (`late UserService sut;` in `main`, assigned in `setUp`, read in each
 * `test`): its `localTypes` take the enclosing functions' for the names it does not declare itself, the nearest enclosing first.
 * One sweep over the functions in source order with the stack of those enclosing the current one.
 */
function inheritTestLocalTypes(lines: readonly string[], fns: FunctionInfo[]): void {
  if (!fns.some((f) => f.testCase)) return;
  const order = fns.map((fn, i) => ({ fn, i })).sort((a, b) => a.fn.line - b.fn.line || b.fn.endLine - a.fn.endLine || a.i - b.i);
  const stack: FunctionInfo[] = [];
  for (const { fn } of order) {
    while (stack.length && stack[stack.length - 1]!.endLine < fn.endLine) stack.pop();
    if (fn.testCase && stack.some((o) => o.localTypes?.length)) {
      const body = lines.slice(fn.line - 1, fn.endLine).join("\n");
      const known = new Set((fn.localTypes ?? []).map((t) => t.name));
      for (const re of [KEYWORD_LOCAL, TYPED_LOCAL]) for (const m of body.matchAll(re)) known.add(m[1]!);
      const inherited: NonNullable<FunctionInfo["localTypes"]> = [];
      for (let k = stack.length - 1; k >= 0; k--) {
        for (const t of stack[k]!.localTypes ?? []) {
          if (known.has(t.name)) continue;
          known.add(t.name);
          inherited.push(t);
        }
      }
      if (inherited.length) fn.localTypes = [...(fn.localTypes ?? []), ...inherited];
    }
    stack.push(fn);
  }
}
