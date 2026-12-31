import type { DataSourceInfo } from "../../../types/analysis.js";
import { argValue, awsMessagingCall, callArgs, consumeDestination, publishDestination } from "./mq-destinations.js";
import { stringConstants } from "./routes.js";
import { terms as plusTerms } from "./module-values.js";
import { goFunctions, goRequestFactoryRows, LONGEST_ADDRESS, servedInProcess, sprintfText, stringLiteral } from "./path-arg-calls.js";
import { codeOfLine, stripGoComment } from "./syntax.js";
import { dbAccessFor, dbVerbTable } from "../shared/db-access.js";
import { extractSqlStringDataSources } from "../shared/sql-string-sources.js";
import { extractXormDataSources } from "./xorm.js";
import { goRegisteredClients } from "./http-clients.js";
import { daprRow } from "../shared/dapr-pubsub.js";


/** A destination named by a constant or variable: `Topic`, `kafka.Topic`. */
const NAME_REF_RE = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?$/;

/** A publish or a subscribe with the topic as a string or a name, or with a map of topics. */
const MQTT_CALL_RE = /\b\w+\.(Publish|Subscribe|SubscribeMultiple)\s*\(\s*(?:"([^"]+)"|([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)\s*[,)]|(map\[string\]byte\s*\{))/g;

/** Whether the call whose `(` is at `open` takes three arguments or more: a topic, a quality of service, and a callback or a message. */
function takesQos(lines: readonly string[], i: number, open: number): boolean {
  const text = [lines[i]!.slice(open), ...lines.slice(i + 1, i + 8)].map(stripGoComment).join("\n");
  // A callback may go on past these lines: what it leaves open is closed behind them.
  return callArgs([text + ")".repeat(20)], 0, 0).filter(Boolean).length >= 3;
}

/**
 * Go data sources — raw SQL (database/sql, sqlx, pgx), GORM, HTTP clients,
 * env reads and message queues. Go had NO data-source extraction at all, so
 * a handler's `db.Query("SELECT ... FROM users")` never reached the ER model
 * and every Go trace dead-ended at the handler.
 *
 * Raw SQL rides the shared SQL-in-strings scanner. Go's idiomatic multi-line
 * SQL uses backtick raw literals, which the scanner (double-quote based)
 * cannot see — {@link normalizeRawStrings} rewrites each backtick span into
 * per-line double-quoted fragments first (line numbers are preserved, inner
 * quotes escaped), which is exactly the C-style adjacent-literal shape the
 * scanner already concatenates.
 */

/** Rewrite backtick raw strings into per-line `"..."` fragments. */
export function normalizeRawStrings(text: string): string {
  let out = "";
  let i = 0;
  let inRaw = false;
  while (i < text.length) {
    const ch = text[i]!;
    if (!inRaw) {
      if (ch === "`") {
        inRaw = true;
        out += '"';
      } else {
        out += ch;
        // Skip over regular string literals so a `"`+"`"-containing string
        // can't toggle raw mode.
        if (ch === '"') {
          let j = i + 1;
          while (j < text.length && text[j] !== '"') {
            out += text[j]!;
            if (text[j] === "\\") { out += text[j + 1] ?? ""; j++; }
            j++;
          }
          out += '"';
          i = j;
        }
      }
    } else {
      if (ch === "`") {
        inRaw = false;
        out += '"';
      } else if (ch === "\n") {
        out += '"\n"';
      } else if (ch === '"') {
        out += '\\"';
      } else {
        out += ch;
      }
    }
    i++;
  }
  return out;
}

/** `db.Find(&users)` etc. — GORM verbs, gated on a DB-shaped receiver. */
const GORM_RE = /\b(\w*(?:db|DB|tx|orm|conn)\w*)\.\s*(Find|First|Take|Last|Create|Save|Update|Updates|Delete|Preload|Model)\s*\(\s*&?(\w+)/;
/** Struct-literal entity on the line: `&User{}` / `Model(&User{})`. */
/** GORM: `Preload`/`Model` only build the chain, so they stay unclassified. */
const GORM_ACCESS = dbVerbTable(
  ["Find", "First", "Take", "Last"],
  ["Create", "Save", "Update", "Updates", "Delete"],
);

/** Also package-qualified: `&entity.Password{}`. */
const STRUCT_ENTITY_RE = /&(?:[a-z_]\w*\.)?([A-Z]\w*)\s*\{/;

/** `http.Get("url")` / `http.PostForm(...)` — stdlib client helpers. */
const HTTP_HELPER_RE = /\bhttp\.(Get|Post|PostForm|Head)\s*\(\s*/;
/**
 * `http.NewRequest("GET", url, ...)` / `http.NewRequestWithContext(ctx, http.MethodGet, url, ...)`,
 * and a test's in-process request `httptest.NewRequest(http.MethodGet, "/api/v2/clubs/"+id, nil)`,
 * which the test hands to the router (`e.ServeHTTP(rec, req)`) — the route's handler runs.
 */
// `NewRequestWithContext(ctx, …)` / `(r.Context(), …)`: the context comes first.
const NEW_REQUEST_RE = /\b(http|httptest)\.NewRequest(?:WithContext\s*\(\s*[\w.]+(?:\(\s*\))?\s*,|\s*\()\s*(?:["'`](GET|POST|PUT|PATCH|DELETE|HEAD)["'`]|http\.Method(Get|Post|Put|Patch|Delete|Head))\s*,\s*/;
/** `client.Get("url")` — any *client-named receiver with an HTTP verb. */
const CLIENT_VERB_RE = /\b(\w*[Cc]lient)\.\s*(Get|Post|Put|Patch|Delete|Head)\s*\(\s*/;

/**
 * resty: `client.R().SetBody(x).Post("/clubs")`, `resty.New().R().Get(url)` — a request builder
 * chain off `.R()` ending in the verb. A constant or local named instead of a literal is read by
 * the same lookups the stdlib helpers use.
 */
const RESTY_RE = /\.R\(\)(?:\s*\.\s*\w+\((?:[^()]|\([^()]*\))*\))*\s*\.\s*(Get|Post|Put|Patch|Delete|Head)\s*\(\s*/;

/** What a client of a cache or a key-value store is called, or what holds it: `cacheClient`, `l.redis.client`. */
const STORE_CLIENT_RE = /(?:cache|redis|valkey|etcd|\bkv)\w*(?:\.\w+)?$/i;
/** An import of a cache or key-value store client, whose Get/Delete are no HTTP requests. */
const KV_CLIENT_IMPORT_RE = /"[^"]*(?:\/go-redis\/|redis\/go-redis|gomodule\/redigo|\/gomemcache\/|\/memcache"|\/bigcache|\/groupcache|\/etcd\/client|hashicorp\/consul\/api|\/ristretto|\/badger)[^"]*"/;

const ENV_RE = /\bos\.(Getenv|LookupEnv)\s*\(\s*["'`]([^"'`]+)["'`]/;

/** MQ publish/consume — generic verbs gated on a broker-shaped receiver. */
const MQ_RECEIVER_RE = /^(ch(an(nel)?)?|amqp\w*|nats\w*|nc|js|producer|writer|pub\w*|sub\w*|consumer|reader|kafka\w*|\w*broker)$/i;
const MQ_PUBLISH_RE = /\b(\w+)\.\s*(Publish|PublishWithContext|PublishMsg|WriteMessages|SendMessage)\s*\(/;
const MQ_CONSUME_RE = /\b(\w+)\.\s*(Consume|Subscribe|QueueSubscribe|ChanSubscribe|ReadMessage|FetchMessage|ReceiveMessage)\s*\(/;
const FIRST_STRING_RE = /["'`]([^"'`]+)["'`]/;
/**
 * An in-process event bus keyed by the event's type: `events.Dispatch(&TaskCreatedEvent{…})`,
 * `events.DispatchOnCommit(s, &x.TaskCreatedEvent{…})` publish the type they build;
 * `events.RegisterListener((&TaskCreatedEvent{}).Name(), &SendNotification{})` subscribes a
 * listener type, whose `Handle` method is what runs.
 */
const EVENT_DISPATCH_RE = /\b(?:events?|eventBus|bus|dispatcher)\.\s*(Dispatch|DispatchOnCommit|DispatchAsync|Emit|Fire)\s*\(/;
const EVENT_LISTEN_RE = /\b(?:events?|eventBus|bus|dispatcher)\.\s*(RegisterListener|AddListener|Listen|On)\s*\(/;
/** The event built as the call's first or second argument: `&TaskCreatedEvent{`, `s, &models.X{`. */
const EVENT_LITERAL_RE = /^\s*(?:\w+\s*,\s*)?&?(?:\w+\.)?([A-Z]\w*)\s*\{/;
/** `(&TaskCreatedEvent{}).Name()`, `models.TaskCreatedEvent{}.Name()`. */
const EVENT_NAME_ARG_RE = /^\(?\s*&?(?:\w+\.)?([A-Z]\w*)\s*\{\s*\}\s*\)?\s*\.\s*Name\s*\(\s*\)$/;
/** `&SendNotification{}`, `&x.Listener{wsEvent: "…"}`. */
const LISTENER_ARG_RE = /^&?(?:\w+\.)?([A-Z]\w*)\s*\{/;

/** An argument that is one local name. */
const NAME = /^[A-Za-z_]\w*$/;
/** A string, a comment, or one character of Go: what an expression is read in. */
const PIECE = /"(?:\\.|[^"\\\n])*"|`[^`]*`|'(?:\\.|[^'\\\n])+'|\/\/[^\n]*|\/\*[\s\S]*?\*\/|[\s\S]/g;

/**
 * The expression that starts at column `from` of line `i`, without its comments: an argument up to its comma or the
 * bracket closing the call, a value up to the end of its statement. It may go on for seven lines more; one that goes on
 * for longer is not read (empty), as its text would be cut.
 */
function expressionAt(lines: readonly string[], i: number, from: number): string {
  return expressionOf([lines[i]!.slice(from), ...lines.slice(i + 1, i + 8)].join("\n"));
}

/** The expression a text starts with (`expressionAt`). */
function expressionOf(text: string): string {
  let out = "";
  let depth = 0;
  for (const [piece] of text.matchAll(PIECE)) {
    if (/^\/[/*]/.test(piece)) continue;
    if (depth === 0) {
      if (/^[,;)}\]]$/.test(piece)) return out.trim();
      if (piece === "\n" && !/(?:^|\+)\s*$/.test(out)) return out.trim();
    }
    if (/^[({[]$/.test(piece)) depth++;
    else if (/^[)}\]]$/.test(piece)) depth--;
    out += piece;
  }
  return "";
}

/** A part of an address that is no text, as its hole: `${id}`, or `{}` when the hole could not be read back. */
const urlHole = (part: string): string => (/[{}]|\.\.\.$/.test(part) ? "{}" : `\${${part.replace(/\s+/g, " ")}}`);

/** The text an expression builds: a literal as written, of texts put together every part, one that is no literal as a hole. */
const builtText = (expr: string): string =>
  plusTerms(expr).filter(Boolean).map((part) => stringLiteral(part) ?? sprintfText(part, builtText) ?? urlHole(part)).join("");

/** Whether an address is more than holes. */
const hasText = (url: string): boolean => url.replace(/\$\{[^{}]*\}|\{\}/g, "") !== "";

/**
 * The address an expression builds: a literal as written, and of texts put together (`cs.shippingAddr+"/get-quote"`,
 * `fmt.Sprintf("%s/cars/%d", base, id)`) every part, one that is no literal as a `${…}` hole. Null when no part is text.
 */
function urlText(expr: string): string | null {
  const url = stringLiteral(expr) ?? builtText(expr);
  return hasText(url) || stringLiteral(expr) !== null ? url : null;
}

/**
 * The URL a local holds where a request on line `i` reads it, built by concatenation with a literal
 * (`"http://" + fe.ordersAddr`) or `fmt.Sprintf`: its latest `name := …` / `name = …` in the function above, with what a
 * later `name += …` or `name = name + …` adds. A name declared in a block that is closed, or set in another branch or `case`
 * than the request's, is not the one read; one bound nearer to something else (`name, err := …`, a range, a closure's
 * parameter) is unknown. A field of the method's receiver is named by the receiver's type (`${frontendServer.ordersAddr}`),
 * which the project's module values resolve wherever the program sets the field.
 */
function localUrl(lines: readonly string[], i: number, name: string): string | null {
  const given = new RegExp(String.raw`^\s*((?:var|const)\s+)?${name}(?:\s+string)?\s*(:=|\+=|=)(?!=)`);
  const bound = new RegExp(String.raw`^\s*(?:(if|for|switch|case|\}\s*else\s+if)\s+)?(?:[\w.]+\s*,\s*)*${name}\s*(?:,[\w.,\s]*)?(:?=)(?!=)`);
  const declared = new RegExp(String.raw`^\s*var\s+${name}\b`);
  const parameter = new RegExp(String.raw`\bfunc\s*\((?:[^()]*,)?\s*${name}\b`);
  const hole = `\${${name}}`;
  // What the name holds, with its own hole for what it held further up.
  let value = hole;
  let settled = false;
  // The blocks that end between a line and the request, and whether the line stands in another branch or `case` of a
  // statement the request stands in.
  let closed = 0;
  let branch = false;
  let clause = false;
  for (let k = i; k >= 0 && i - k < 80; k--) {
    const l = lines[k]!;
    const fn = /^func\b\s*(?:\(\s*([A-Za-z_]\w*)\s+\*?([A-Za-z_]\w*)\s*\))?/.exec(l);
    if (fn) {
      if (fn[1]) value = value.replaceAll(`\${${fn[1]}.`, () => `\${${fn[2]!}.`);
      break;
    }
    if (settled) continue;
    const code = codeOfLine(lines, k + 1);
    let opens = false;
    for (let c = code.length - 1; c >= 0; c--) {
      if (code[c] === "}") closed++;
      else if (code[c] === "{" && closed > 0) closed--;
      else if (code[c] === "{") opens = true;
    }
    const heads = opens || (branch && closed === 0);
    const labels = closed === 0 && !opens && /^\s*(?:case\b|default\s*:)/.test(code);
    const own = labels && !clause;
    if (opens) clause = false;
    if (opens || closed === 0) branch = opens && closed > 0;
    if (labels) clause = true;
    const apart = branch || clause;
    const visible = closed === 0 && !apart;

    if (parameter.test(code) && (opens || k === i)) {
      if (value === hole) return null;
      settled = true;
    }
    if (k === i || settled) continue;
    const m = given.exec(code);
    if (m) {
      // A plain `=` in a block that ended may have run: what it sets is one address the request can have.
      if (m[2] === "=" && !m[1] ? apart : !visible) continue;
      const text = builtText(expressionAt(lines, k, m[0].length));
      if (text === "" && m[2] === "+=") return null;
      value = value.replaceAll(hole, () => (m[2] === "+=" ? hole + text : text));
      if (value.length > LONGEST_ADDRESS) return null;
      settled = !value.includes(hole);
      continue;
    }
    const other = bound.exec(code);
    if (other ? (other[1] === "case" ? own : other[1] ? heads : other[2] === "=" ? !apart : visible) : visible && declared.test(code)) {
      if (value === hole) return null;
      settled = true;
    }
  }
  return hasText(value) ? value : null;
}

export function extractGoDataSources(lines: string[]): DataSourceInfo[] {
  // Raw SQL first (multi-line aware), then per-line pattern scans.
  const normLines = normalizeRawStrings(lines.join("\n")).split("\n");
  const sources: DataSourceInfo[] = extractSqlStringDataSources(normLines);
  let constants: Map<string, string> | undefined;
  let kvClient: boolean | undefined;
  let mqttPaho: boolean | undefined;
  const dapr = lines.some((l) => /"github\.com\/dapr\/go-sdk\b/.test(l));
  const awsMessaging = lines.some((l) => /"github\.com\/aws\/aws-sdk-go-v2\/service\/(?:sqs|sns)"/.test(l));
  const hasResty = lines.some((l) => /go-resty|resty\.New/.test(l));
  let functions: ReturnType<typeof goFunctions> | undefined;
  // Clients and URL holders the file gives a base: a request naming one carries it as its `client`.
  const baseClients = hasResty || lines.some((l) => /\bhttp\./.test(l)) ? goRegisteredClients(lines) : new Set<string>();
  const restyClient = (text: string): { client?: string } => {
    const name = /(?:\w+\.)*(\w+)\s*\.R\(\)/.exec(text)?.[1];
    return name && baseClients.has(name) ? { client: name } : {};
  };

  // The address a request names: built where it is passed, or what the local holding it was built as.
  const addressOf = (arg: string, at: number): string | null => {
    let url = NAME.test(arg) ? localUrl(lines, at, arg) : urlText(arg);
    // `clubURL + "/players"` with `clubURL := base + "/clubs/" + id`: a local it starts with has a path of its own.
    for (const seen = new Set([arg]); url !== null && seen.size < 4; ) {
      const start = /^\$\{([A-Za-z_]\w*)\}/.exec(url);
      if (!start || seen.has(start[1]!) || baseClients.has(start[1]!)) break;
      seen.add(start[1]!);
      const before = localUrl(lines, at, start[1]!);
      if (!before || !/\/./.test(before.replace(/^https?:\/\//, ""))) break;
      url = before + url.slice(start[0].length);
    }
    return url;
  };
  const constantOf = (arg: string): string | null => (NAME.test(arg) ? (constants ??= stringConstants(lines)).get(arg) ?? null : null);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*\/\//.test(line)) continue;
    const lineNo = i + 1;

    const gorm = line.match(GORM_RE);
    if (gorm) {
      const entity = line.match(STRUCT_ENTITY_RE)?.[1];
      sources.push({
        kind: "database",
        name: `GORM: ${gorm[2]}`,
        target: entity ?? gorm[3]!,
        ...(entity ? { entity } : {}),
        ...(() => {
          const a = dbAccessFor(gorm[2]!, GORM_ACCESS);
          return a ? { access: a } : {};
        })(),
        calls: [],
        line: lineNo,
      });
      continue;
    }

    // A chain split over lines (`client.R().⏎ SetBody(x).⏎ Post("/x")`) is read as one statement, its call at the verb's line.
    let restyText = line;
    let restyEnd = i;
    if (hasResty && /\.R\(\)/.test(line) && !RESTY_RE.test(line)) {
      for (let j = i + 1; j < lines.length && j - i <= 12; j++) {
        const next = lines[j]!;
        if (/^\s*\/\//.test(next)) continue;
        if (!restyText.trimEnd().endsWith(".") && !/^\s*\./.test(next)) break;
        restyText += " " + next.trim();
        restyEnd = j;
      }
    }
    const resty = hasResty ? restyText.match(RESTY_RE) : null;
    if (resty && restyEnd > i) {
      let verbIdx = restyEnd;
      while (verbIdx > i && !new RegExp(String.raw`\b${resty[1]}\s*\(`).test(lines[verbIdx]!)) verbIdx--;
      const arg = expressionOf([restyText.slice(resty.index! + resty[0].length), ...lines.slice(restyEnd + 1, restyEnd + 8)].join("\n"));
      const target = addressOf(arg, verbIdx) ?? constantOf(arg);
      const col = new RegExp(String.raw`\b${resty[1]}\s*\(`).exec(lines[verbIdx]!)?.index;
      sources.push({ kind: "api-call", name: resty[1]!.toUpperCase(), target, calls: [], line: verbIdx + 1, ...(col !== undefined ? { column: col } : {}), ...restyClient(restyText) });
      i = restyEnd;
      continue;
    }
    if (resty) {
      const end = resty.index! + resty[0].length;
      const arg = expressionAt(lines, i, end);
      const target = addressOf(arg, i) ?? constantOf(arg);
      sources.push({ kind: "api-call", name: resty[1]!.toUpperCase(), target, calls: [], line: lineNo, column: line.lastIndexOf(resty[1]!, end - 1), ...restyClient(line) });
      continue;
    }

    const helper = line.match(HTTP_HELPER_RE);
    const newReq = helper ? null : line.match(NEW_REQUEST_RE);
    let clientVerb = helper || newReq ? null : line.match(CLIENT_VERB_RE);
    // A cache or key-value client shares the verbs: `c.client.Get(key)` (memcache), `client.Get(ctx, key)`
    // (redis) — with no URL literal, a context first or a file using such a client says it is no request. One called after
    // a store (`cacheClient.Get("clubs/" + id)`) requests only what is an address with a scheme.
    if (clientVerb && STORE_CLIENT_RE.test(line.slice(0, clientVerb.index! + clientVerb[1]!.length).split(/[^\w.]/).at(-1)!) && !/^["`]https?:/.test(line.slice(clientVerb.index! + clientVerb[0].length))) clientVerb = null;
    if (clientVerb && !/^["`]/.test(line.slice(clientVerb.index! + clientVerb[0].length))) {
      const first = /^\s*([\w.]+)/.exec(line.slice(clientVerb.index! + clientVerb[0].length))?.[1] ?? "";
      kvClient ??= lines.some((l) => KV_CLIENT_IMPORT_RE.test(l));
      if (/^(?:ctx|c|context\.\w+)$/.test(first) || kvClient) clientVerb = null;
    }
    if (helper) {
      const target = addressOf(expressionAt(lines, i, helper.index! + helper[0].length), i);
      sources.push({ kind: "api-call", name: helper[1]!.toUpperCase().replace("POSTFORM", "POST"), target, calls: [], line: lineNo, column: helper.index! });
      continue;
    }
    if (newReq) {
      const inProcess = newReq[1] === "httptest";
      const arg = expressionAt(lines, i, newReq.index! + newReq[0].length);
      // `http.NewRequest("GET", url, nil)` with the URL its function's parameter: a factory each call site fills.
      // A test helper's request is a test's, and only an in-process one requests the app.
      const given = NAME.test(arg) && (functions ??= goFunctions(lines)).some((f) => (inProcess || !f.testHelper) && f.start <= i && i <= f.end && f.params.includes(arg));
      let target = given ? urlHole(arg) : addressOf(arg, i);
      // `const clubsPath = "/api/v2/clubs"`: the file's constant.
      if (target === null && inProcess) target = constantOf(arg);
      // An in-process request runs a route only when handed to the router; `"/"` names no route.
      if (inProcess && (target === null || target === "/" || !servedInProcess(lines, i, (functions ??= goFunctions(lines))))) continue;
      sources.push({ kind: "api-call", name: (newReq[2] ?? newReq[3]!).toUpperCase(), target, calls: [], line: lineNo, column: newReq.index! });
      continue;
    }
    if (clientVerb) {
      const arg = expressionAt(lines, i, clientVerb.index! + clientVerb[0].length);
      // `client.Get(clubKey)`: what is called a key is looked up in a store, whatever it is built from.
      const target = /^\w*key$/i.test(arg) ? null : addressOf(arg, i) || null;
      sources.push({ kind: "api-call", name: clientVerb[2]!.toUpperCase(), target, calls: [], line: lineNo, column: clientVerb.index! });
      continue;
    }

    // sarama: a `ProducerMessage{ Topic: … }` is what the producer sends — the publish names its topic.
    if (/\bsarama\.ProducerMessage\s*\{/.test(line)) {
      let topic: string | null = null;
      let ref: string | undefined;
      for (let k = i; k < Math.min(lines.length, i + 12) && topic === null; k++) {
        const t = /\bTopic\s*:\s*(?:"([^"]+)"|([\w.]+))/.exec(lines[k]!);
        if (t?.[1] !== undefined) topic = t[1];
        else if (t) {
          // A name: this file's constant, else another file's or package's (`kafka.Topic`) for the project pass.
          const local = (constants ??= stringConstants(lines)).get(t[2]!);
          topic = local ?? t[2]!;
          if (local === undefined) ref = t[2]!;
        }
        if (k > i && /^\s*\}/.test(lines[k]!)) break;
      }
      sources.push({ kind: "queue-publish", name: "MQ: sarama ProducerMessage", target: topic, ...(ref ? { targetRef: ref } : {}), calls: [], line: lineNo });
      continue;
    }

    // MQTT (paho): `client.Subscribe("stadium/+/score", 0, cb)` / `client.Publish("stadium/home/score", 0, false, msg)`;
    // the filter is kept as written and its syntax marked for the topic join. The client takes a quality of service and
    // more behind the topic; a hub's own `hub.Publish("score", msg)` does not.
    const pubSubCalls = [...line.matchAll(MQTT_CALL_RE)];
    const isMqtt = pubSubCalls.length > 0 && (mqttPaho ??= lines.some((l) => /["/]eclipse\/paho\.mqtt\.golang["/]|\bmqtt\.NewClient\b/.test(l)));
    const mqttCall = isMqtt ? pubSubCalls.find((call) => call[4] || takesQos(lines, i, call.index + call[0].indexOf("("))) : undefined;
    if (mqttCall) {
      const publishes = mqttCall[1] === "Publish";
      const named: Array<{ target: string | null; ref?: string }> = [];
      const add = (literal: string | undefined, name: string | undefined): void => {
        if (literal !== undefined) named.push({ target: literal });
        else if (name) {
          // This file's constant; else an exported name another file or package declares (`topics.Scores`) for the project pass.
          const local = (constants ??= stringConstants(lines)).get(name);
          if (local !== undefined) named.push({ target: local });
          else if (/^(?:[A-Za-z_]\w*\.)?[A-Z]\w*$/.test(name)) named.push({ target: null, ref: name });
        }
      };
      if (mqttCall[4]) {
        // `SubscribeMultiple(map[string]byte{"league/a": 0, TopicCards: 1}, cb)`: one filter per key, over lines.
        let text = line.slice(line.indexOf(mqttCall[4]) + mqttCall[4].length);
        for (let k = i + 1; k < Math.min(lines.length, i + 40) && !text.includes("}"); k++) text += "\n" + lines[k]!;
        for (const entry of text.slice(0, Math.max(0, text.indexOf("}"))).split(/[,\n]/)) {
          const key = /^\s*(?:"([^"]+)"|([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?))\s*:/.exec(entry);
          if (key) add(key[1], key[2]);
        }
      } else add(mqttCall[2], mqttCall[3]);
      for (const t of named) sources.push({ kind: publishes ? "queue-publish" : "queue-consume", name: `MQTT: ${publishes ? "publish" : "subscribe"}`, target: t.target, ...(t.ref ? { targetRef: t.ref } : {}), topicSyntax: "mqtt", calls: [], line: lineNo });
      if (named.length > 0) continue;
    }

    const env = line.match(ENV_RE);
    if (env) {
      sources.push({ kind: "env", name: `os.${env[1]}`, target: env[2]!, calls: [], line: lineNo });
      continue;
    }

    const dispatch = EVENT_DISPATCH_RE.exec(line);
    if (dispatch) {
      const after = [line.slice(dispatch.index + dispatch[0].length), lines[i + 1] ?? ""].join(" ");
      // `events.DispatchOnCommit(s, event)`: an event held in a variable, typed where it is declared.
      const type = EVENT_LITERAL_RE.exec(after)?.[1] ?? heldEventType(lines, i, callArgs(lines, i, dispatch.index + dispatch[0].length - 1));
      if (type) {
        sources.push({ kind: "queue-publish", name: `Event: ${dispatch[1]}`, target: type, entity: type, calls: [], line: lineNo });
        continue;
      }
    }
    const listen = EVENT_LISTEN_RE.exec(line);
    if (listen) {
      const args = callArgs(lines, i, listen.index + listen[0].length - 1);
      const type = EVENT_NAME_ARG_RE.exec(args[0] ?? "")?.[1];
      const listener = LISTENER_ARG_RE.exec(args[1] ?? "")?.[1];
      // Only a listener whose `Handle` this file declares: that method is the consumer.
      const declares = listener && new RegExp(String.raw`^func\s*\(\s*\w*\s*\*?${listener}\s*\)\s*Handle\s*\(`, "m").test(lines.join("\n"));
      if (type && declares) {
        sources.push({ kind: "queue-consume", name: `Event: ${listen[1]}`, target: type, entity: type, handler: `${listener}.Handle`, calls: [], line: lineNo });
        continue;
      }
    }

    // A destination argument that is a name the file does not define: the project pass looks it up.
    let ref: string | undefined;
    const value = (a: string | undefined): string | null => {
      const v = argValue(a, constants ??= stringConstants(lines), lines, i);
      if (v === null && a !== undefined && NAME_REF_RE.test(a.trim())) ref = a.trim();
      return v;
    };
    // Dapr go-sdk: `client.PublishEvent(ctx, "pubsub", "club-created", data)` publishes on the topic (third
    // argument); `s.AddTopicEventHandler(&common.Subscription{PubsubName: …, Topic: "club-created", Route: …}, h)` consumes it.
    if (dapr) {
      const publish = /\b\w+\.\s*(PublishEvent|PublishEventfromCustomContent)\s*\(/.exec(line);
      if (publish) {
        const topic = value(callArgs(lines, i, publish.index + publish[0].length - 1)[2]);
        if (topic) {
          sources.push(daprRow(true, publish[1]!, topic, lineNo));
          continue;
        }
      }
      const subscribe = /\bAddTopicEventHandler\s*\(/.exec(line);
      if (subscribe) {
        let topic: string | null = null;
        for (let k = i; k < Math.min(lines.length, i + 8) && topic === null; k++) {
          const t = /\bTopic\s*:\s*(?:"([^"]+)"|([A-Za-z_]\w*))/.exec(lines[k]!);
          if (t) topic = t[1] ?? value(t[2]);
        }
        if (topic) {
          sources.push(daprRow(false, "AddTopicEventHandler", topic, lineNo));
          continue;
        }
      }
    }
    // AWS SDK v2: the queue or topic the call's `sqs.`/`sns.` input struct names, whatever the client is called.
    if (awsMessaging) {
      const aws = awsMessagingCall(lines, i, value);
      if (aws) {
        sources.push({
          kind: aws.publish ? "queue-publish" : "queue-consume",
          name: `AWS: ${aws.method}`,
          target: aws.target,
          ...(aws.target === null && aws.ref ? { targetRef: aws.ref } : {}),
          calls: [],
          line: lineNo,
        });
        continue;
      }
    }
    const pub = line.match(MQ_PUBLISH_RE);
    if (pub && MQ_RECEIVER_RE.test(pub[1]!)) {
      const stated = publishDestination(pub[2]!, callArgs(lines, i, pub.index! + pub[0].length - 1), value);
      sources.push({
        kind: "queue-publish",
        name: `MQ: ${pub[2]}`,
        target: stated !== undefined ? stated : line.slice(line.indexOf(pub[2]!)).match(FIRST_STRING_RE)?.[1] ?? null,
        ...(stated === null && ref ? { targetRef: ref } : {}),
        calls: [],
        line: lineNo,
      });
      continue;
    }
    const con = line.match(MQ_CONSUME_RE);
    if (con && MQ_RECEIVER_RE.test(con[1]!)) {
      const stated = consumeDestination(con[2]!, callArgs(lines, i, con.index! + con[0].length - 1), value);
      sources.push({
        kind: "queue-consume",
        name: `MQ: ${con[2]}`,
        target: stated !== undefined ? stated : line.slice(line.indexOf(con[2]!)).match(FIRST_STRING_RE)?.[1] ?? null,
        ...(stated === null && ref ? { targetRef: ref } : {}),
        calls: [],
        line: lineNo,
      });
    }
  }

  // A request whose URL starts at a registered holder (`a.baseURL + "/clubs"`) goes through it.
  if (baseClients.size > 0) {
    for (const d of sources) {
      if (d.kind !== "api-call" || d.client) continue;
      const held = /^\$\{(?:\w+\.)*(\w+)\}/.exec(d.target ?? "")?.[1];
      if (held && baseClients.has(held)) d.client = held;
    }
  }

  // Request factories built from their parameters (`http.Request{Method: method}`): path-arg-calls.ts.
  const stated = new Set(sources.filter((d) => d.kind === "api-call").map((d) => d.line));
  for (const d of goRequestFactoryRows(lines)) if (!stated.has(d.line)) sources.push(d);

  // xorm sessions: the entity is the terminal verb's argument (xorm.ts).
  const gormLines = new Set(sources.filter((d) => d.name.startsWith("GORM:")).map((d) => d.line));
  for (const d of extractXormDataSources(lines)) if (!gormLines.has(d.line)) sources.push(d);

  return sources;
}

/**
 * The type of the event a dispatch hands on in a variable (its last argument):
 * a parameter of the enclosing function declared `event *SessionsRevokedEvent`,
 * or a local built `event := &SessionsRevokedEvent{…}` above the call.
 */
function heldEventType(lines: readonly string[], at: number, args: string[]): string | null {
  const name = args[args.length - 1]?.trim();
  if (!name || !/^[a-z_]\w*$/.test(name)) return null;
  for (let k = at; k >= 0 && at - k <= 80; k--) {
    const line = lines[k]!;
    const local = new RegExp(`\\b${name}\\s*:?=\\s*&?(?:\\w+\\.)?([A-Z]\\w*)\\s*\\{`).exec(line);
    if (local) return local[1]!;
    if (/^func\b/.test(line)) {
      const param = new RegExp(`[(,]\\s*${name}\\s+\\*?(?:\\w+\\.)?([A-Z]\\w*)\\b`).exec(line);
      // A parameter of the bus's own interface type (`e events.Event`) names no event.
      return param && !/^(?:Event|Message|Msg)$/.test(param[1]!) ? param[1]! : null;
    }
  }
  return null;
}
