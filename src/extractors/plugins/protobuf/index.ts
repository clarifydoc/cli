import type { ClassInfo, PropertyInfo, RouteInfo } from "../../../types/analysis.js";
import type { RegexLangSpec } from "../shared/regex-base.js";
import { blankStringAwareComments, preparedLines } from "../shared/text-scan.js";

/**
 * Protocol Buffers service contracts (`.proto`):
 *
 *   package acme.orders.v1;
 *   service OrderService {
 *     rpc GetOrder (GetOrderRequest) returns (Order) {   → POST /acme.orders.v1.OrderService/GetOrder
 *       option (google.api.http) = { get: "/v1/orders/{id}" };   → and GET /v1/orders/{id}
 *     }
 *   }
 *   message GetOrderRequest { string id = 1; }           → class GetOrderRequest { id: string }
 *
 * Each `rpc` is a contract row at the path gRPC requests it by — the package-
 * qualified service and the method — handled by the rpc's name, which is how
 * the generated server base is implemented in every language (`SayHello` in
 * Go and C#, `sayHello` in Java and Node), and carrying the service as its
 * `contract`. A grpc-gateway `google.api.http` binding — the option's own verb, each
 * `additional_bindings` block and a `custom` verb — is one more row at its
 * REST path, the one a browser calls. The request message is the
 * body-bound parameter, so the request-schema pass flattens it; messages are
 * classes (nested ones by their own name), not entities: they are what goes
 * over the wire, not what is stored.
 */


/** A path template holds the marks of a comment (`"/v1/{name=clubs/*}/matches"`, `"https://…"`): strings are read first. */
const prepared = preparedLines((text) => blankStringAwareComments(text, { quotes: "\"'", stringsEndAtLine: true, unclosedBlockIsText: true }));

/** The offset of the `}` closing the block whose `{` is at `open` (a `<` or `[` opener: its `>` or `]`), or -1. */
function blockEnd(text: string, open: number): number {
  const opener = text[open]!;
  const closer = opener === "<" ? ">" : opener === "[" ? "]" : "}";
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'") {
      const close = text.indexOf(c, i + 1);
      if (close < 0) return -1;
      i = close;
    } else if (c === opener) depth++;
    else if (c === closer && --depth === 0) return i;
  }
  return -1;
}

interface Block {
  kind: string;
  name: string;
  /** Offset of the block's keyword. */
  at: number;
  /** Offsets of the body, inside the braces. */
  start: number;
  end: number;
}

/** The `service`/`message`/`enum` blocks directly inside `[from, to)`. */
function blocksIn(text: string, from: number, to: number): Block[] {
  const out: Block[] = [];
  const re = /\b(service|message|enum|oneof|extend)\s+([\w.]+)\s*\{/g;
  re.lastIndex = from;
  for (let m = re.exec(text); m && m.index < to; m = re.exec(text)) {
    const open = m.index + m[0].length - 1;
    const close = blockEnd(text, open);
    if (close < 0 || close > to) break;
    out.push({ kind: m[1]!, name: m[2]!, at: m.index, start: open + 1, end: close });
    re.lastIndex = close + 1;
  }
  return out;
}

const packageOf = (text: string): string => /^[^\S\r\n\u2028\u2029]*package\s+([\w.]+)\s*;/m.exec(text)?.[1] ?? "";

/** REST path template → route path: `{name=shelves/*}` reads as `{name}`. */
const restPath = (template: string): string => template.replace(/\{([\w.]+)=[^}]*\}/g, "{$1}");

interface HttpBinding {
  method: string;
  path: string;
  hasBody: boolean;
  /** Offset of the binding's verb in the rpc body. */
  at: number;
}

/**
 * The bindings in the text of a `google.api.http` option: its own verb, each
 * `additional_bindings { … }` block, and a `custom { kind: "X" path: "/p" }`
 * verb. `base` is the offset of `inner` in the rpc body.
 */
function httpBindings(inner: string, base: number): HttpBinding[] {
  const out: HttpBinding[] = [];
  const extra: { txt: string; at: number }[] = [];
  const read = (txt: string, at: number): void => {
    const verb = /\b(get|post|put|patch|delete)\s*:\s*"([^"]+)"/.exec(txt);
    const custom = verb ? null : /\bcustom\s*:?\s*[{<]([^}>]*)[}>]/.exec(txt);
    const kind = custom ? /\bkind\s*:\s*"([^"]+)"/.exec(custom[1]!)?.[1] : undefined;
    const cpath = custom ? /\bpath\s*:\s*"([^"]+)"/.exec(custom[1]!)?.[1] : undefined;
    const method = verb ? verb[1]!.toUpperCase() : kind?.toUpperCase();
    const path = verb ? verb[2]! : cpath;
    if (!method || !path) return;
    const bodyField = /\bbody\s*:\s*"([^"]*)"/.exec(txt)?.[1];
    out.push({ method, path, hasBody: !!bodyField, at: at + (verb ?? custom!).index });
  };
  // The option's own statements: each additional_bindings block cut out, read on its own.
  let own = "";
  let at = 0;
  const re = /\badditional_bindings\s*:?\s*[{<[]/g;
  for (let m = re.exec(inner); m; m = re.exec(inner)) {
    const open = m.index + m[0].length - 1;
    const close = blockEnd(inner, open);
    if (close < 0) break;
    own += inner.slice(at, m.index) + " ".repeat(close + 1 - m.index);
    if (inner[open] === "[") {
      // `additional_bindings: [{ get: "/a" }, { get: "/b" }]`: each element is a binding of its own.
      for (let j = open + 1; j < close; j++) {
        if (inner[j] !== "{" && inner[j] !== "<") continue;
        const end = blockEnd(inner, j);
        if (end < 0 || end > close) break;
        extra.push({ txt: inner.slice(j + 1, end), at: j + 1 });
        j = end;
      }
    } else extra.push({ txt: inner.slice(open + 1, close), at: open + 1 });
    at = close + 1;
    re.lastIndex = close + 1;
  }
  own += inner.slice(at);
  read(own, base);
  for (const e of extra) read(e.txt, base + e.at);
  return out;
}

export function extractProtoRoutes(lines: string[]): RouteInfo[] {
  const { text, lineAt } = prepared(lines);
  const pkg = packageOf(text);
  const routes: RouteInfo[] = [];
  for (const svc of blocksIn(text, 0, text.length).filter((b) => b.kind === "service")) {
    const qualified = pkg ? `${pkg}.${svc.name}` : svc.name;
    const rpcRe = /\brpc\s+(\w+)\s*\(\s*(stream\s+)?([\w.]+)\s*\)\s*returns\s*\(\s*(stream\s+)?([\w.]+)\s*\)\s*([;{])/g;
    rpcRe.lastIndex = svc.start;
    for (let m = rpcRe.exec(text); m && m.index < svc.end; m = rpcRe.exec(text)) {
      const [, name, , request] = m;
      const line = lineAt(m.index);
      const contract = { type: qualified, method: name! };
      const params = [{ name: "request", type: request!, binding: "body" as const }];
      routes.push({ path: `/${qualified}/${name}`, httpMethod: "POST", kind: "api", handler: name!, contract, calls: [], middleware: [], line, params });
      if (m[6] !== "{") continue;
      const close = blockEnd(text, m.index + m[0].length - 1);
      const body = close > 0 ? text.slice(m.index + m[0].length, close) : "";
      const opt = /option\s*\(\s*google\.api\.http\s*\)\s*=\s*[{<]/.exec(body);
      if (opt) {
        const optOpen = opt.index + opt[0].length - 1;
        const optClose = blockEnd(body, optOpen);
        const bodyStart = m.index + m[0].length;
        if (optClose > 0) {
          for (const b of httpBindings(body.slice(optOpen + 1, optClose), optOpen + 1)) {
            routes.push({
              path: restPath(b.path),
              httpMethod: b.method,
              kind: "api",
              handler: name!,
              contract,
              calls: [],
              middleware: [],
              line: lineAt(bodyStart + b.at),
              ...(b.hasBody ? { params } : {}),
            });
          }
        }
      }
      if (close > 0) rpcRe.lastIndex = close + 1;
    }
  }
  return routes;
}

function fieldsOf(text: string, block: Block, nested: Block[]): PropertyInfo[] {
  // The message's own statements: nested messages and enums cut out, a oneof's fields kept.
  let body = "";
  let at = block.start;
  for (const n of nested) {
    body += text.slice(at, n.at);
    body += n.kind === "oneof" ? text.slice(n.start, n.end) : ";";
    at = n.end + 1;
  }
  body += text.slice(at, block.end);
  const out: PropertyInfo[] = [];
  for (const stmt of body.split(";")) {
    const m = /^\s*(?:(repeated|optional|required)\s+)?(map\s*<\s*[\w.]+\s*,\s*[\w.]+\s*>|[\w.]+)\s+(\w+)\s*=\s*\d+/.exec(stmt);
    if (!m || m[2] === "option" || m[2] === "reserved") continue;
    const type = m[2]!.replace(/\s+/g, "");
    out.push({
      name: m[3]!,
      type: m[1] === "repeated" ? `${type}[]` : type,
      visibility: "public",
      isStatic: false,
      isReadonly: false,
      ...(m[1] === "required" ? { isRequired: true } : {}),
    });
  }
  return out;
}

export function extractProtoMessages(lines: string[]): ClassInfo[] {
  const { text, lineAt } = prepared(lines);
  const out: ClassInfo[] = [];
  const visit = (block: Block): void => {
    const nested = blocksIn(text, block.start, block.end);
    out.push({
      name: block.name,
      extends: null,
      implements: [],
      decorators: [],
      markers: ["protobuf-message"],
      methods: [],
      properties: fieldsOf(text, block, nested),
      isExported: true,
      line: lineAt(block.start),
      endLine: lineAt(block.end),
    });
    for (const n of nested) if (n.kind === "message") visit(n);
  };
  for (const b of blocksIn(text, 0, text.length)) if (b.kind === "message") visit(b);
  return out;
}

export const protobufSpec: RegexLangSpec = {
  language: "protobuf",
  extensions: [".proto"],
  functionPatterns: [],
  classPatterns: [],
  importPatterns: [{ pattern: /^\s*import\s+(?:public\s+|weak\s+)?"([^"]+)"\s*;/, getSource: (m) => m[1]! }],
  lineCommentPrefixes: ["//"],
  extractRoutes: (lines) => extractProtoRoutes(lines),
  extractClasses: (lines) => extractProtoMessages(lines),
};
