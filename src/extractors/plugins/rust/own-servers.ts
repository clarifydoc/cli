import type { CallBaseRef, DataSourceInfo, PathArgCall } from "../../../types/analysis.js";
import { blankedText } from "../shared/brace-code.js";
import { closingAt, extractRustDataSources, renderFormat, splitRustArgs } from "./data-sources.js";
import { TEST_ATTRIBUTE } from "./inline-tests.js";
import { RUST_LEXICON } from "./lexicon.js";
import { CFG_TEST } from "./test-modules.js";
import { fnAt, readRustCode, type RustCode, type RustFn } from "./request-wrappers.js";
import { matchingBracket } from "../shared/text-scan.js";

/**
 * A test that starts its own server and requests it:
 *
 *     async fn handler() -> Json<Value> { … }
 *     let app = Router::new().route("/v1/matches", get(handler));
 *     let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
 *     let address = listener.local_addr().unwrap();
 *     tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
 *     fetch_matches(&client, &format!("http://{address}"), "token").await      ← answered by `handler`
 *
 * No route of the project answers that request, whatever its path. The call states it: `baseRef` of kind
 * `own-server` on an api-call row, `argBaseRefs` on a call handing the base to a request wrapper.
 *
 * Only what the test function states in full counts: each name on the way from the URL to the server is bound by one
 * visible `let` and never again, the listener is served once, and every handler of the router is the test's (a closure,
 * a fn of the test function or of its `#[cfg(test)]` module, neither calling into the project). A router that takes a
 * project router or handler in (`.merge(league::app())`, `get(super::list_matches)`), a service, or a server some
 * helper starts may well be the real application, and a handler or layer that waits for something the reader does not know
 * may pass the request on to it: they state nothing. A mock library's server (wiremock, httpmock, mockito) holds canned
 * answers only.
 */

/** What can stand between a server and the text of its address, none of it changing which server is meant. */
const SAME_VALUE = String.raw`(?:\?|\.await|\.(?:unwrap|port|ip|to_string|to_owned|clone|as_str|as_ref|into)\(\)|\.expect\("[^"]*"\))`;
const VALUE_RE = new RegExp(String.raw`^&?(?:mut\s)?([a-z_]\w*)((?:${SAME_VALUE}|\.(?:local_addr|uri|url|base_url|address|host_with_port|socket_address)\(\))*)$`);
const LISTENER_RE = new RegExp(String.raw`^(?:\w+::)*TcpListener::bind\([^;]*\)${SAME_VALUE}*$`);
const MOCK_SERVER_RE = new RegExp(String.raw`^(?:(wiremock|httpmock)::)?MockServer::start(?:_async)?\(\)${SAME_VALUE}*$|^(mockito::)?Server::new(?:_async)?\(\)${SAME_VALUE}*$`);
const ROUTER_HEAD_RE = /^(axum::)?(?:routing::)?Router(?:::<[^()]*?>)?::new\(\s*\)/;
const VERB_ROUTER_RE = /^(?:axum::)?(?:routing::)?(?:get|post|put|patch|delete|head|options|trace|connect|any)\s*\(/;
/** The verbs a method router chains a further handler under. */
const VERB_STEPS = new Set(["get", "post", "put", "patch", "delete", "head", "options", "trace", "connect", "any", "fallback"]);
/** Steps of a router chain that add no handler of their own. */
const NEUTRAL_STEPS = new Set(["with_state", "into_make_service", "into_make_service_with_connect_info", "clone"]);
/** Crates whose functions a canned answer may call: never the project's own code. */
const LIBRARY_CRATES = new Set(["std", "core", "alloc", "tokio", "serde_json", "axum", "http", "futures", "futures_util", "chrono", "uuid", "base64", "bytes", "hyper"]);
/** Layers that answer nothing themselves and pass a request only to the router they wrap, and the crates they come from. */
const LAYER_RE = /^((?:axum|tower_http)::(?:\w+::)*)?(Extension(?=\()|(?:TraceLayer|CorsLayer|CompressionLayer|TimeoutLayer|DefaultBodyLimit)(?=::))/;
const LAYER_CRATES = ["axum", "tower_http"];
const MIDDLEWARE_RE = /^(?:axum::)?(?:middleware::)?from_fn(_with_state)?\s*\(/;
/** What a handler may wait for without another server answering: a lock, a channel, a stream, the request's own body. */
const WAIT_METHODS = new Set(["lock", "read", "write", "send", "recv", "next", "notified", "acquire", "acquire_owned", "wait", "changed", "reserve", "collect"]);
const WAIT_FUNCTIONS = new Set(["sleep", "sleep_until", "yield_now", "to_bytes", "pending", "ready"]);
/** Handing a request on without a wait of its own: a client's calls, a redirect, futures waited for inside a macro. */
const PASSES_ON_RE = /\.\s*(?:oneshot|call|execute|request)\s*\(|\.\s*send\s*\(\s*\)|\bRedirect::|\b(?:try_)?join!|\bselect(?:_biased)?!/;
/** The words a closure can follow; after any other word a `|` is an operator. */
const WORDS_BEFORE_CLOSURE = new Set(["move", "return", "async", "static", "in", "else", "break"]);
const CLOSURE_RE = /^(?:async\s+)?(?:move\s+)?\|/;
const WORDS_BEFORE_PAREN = new Set(["if", "while", "for", "match", "return", "loop", "in", "as", "let", "fn", "move", "async", "await", "unsafe", "else", "mut", "ref"]);
/** How many names the way from a URL to its server may take, and how many fns deep a handler is read. */
const MAX_HOPS = 5;

const OWN_SERVER: CallBaseRef["kind"] = "own-server";

/** What a URL requested on a line of the file states of a server its test starts itself, null for none. The file is read for the first URL whose host is an expression. */
function ownServerRefs(lines: string[]): (url: string, line: number) => CallBaseRef | null {
  let servers: OwnServers | null | undefined;
  return (url, line) => {
    if (!baseHoles(url)) return null;
    if (servers === undefined) servers = OwnServers.of(lines);
    const key = servers?.serverOf(url, line);
    return key ? { kind: OWN_SERVER, key } : null;
  };
}

/** Marks the api-call rows of a file whose request goes to a server the calling test starts itself. */
function markOwnServerRequests(lines: string[], rows: DataSourceInfo[]): DataSourceInfo[] {
  const refOf = ownServerRefs(lines);
  for (const row of rows) {
    const ref = row.kind === "api-call" && !row.baseRef && row.target ? refOf(row.target, row.line) : null;
    if (ref) row.baseRef = ref;
  }
  return rows;
}

/** The data sources of a file, each request to a server the calling test starts itself marked. */
export function rustDataSources(lines: string[]): DataSourceInfo[] {
  return markOwnServerRequests(lines, extractRustDataSources(lines));
}

/** The same for the URL or base a call hands to a request wrapper, argument by argument. */
export function markOwnServerArguments(lines: string[], sites: PathArgCall[]): PathArgCall[] {
  const refOf = ownServerRefs(lines);
  for (const site of sites) {
    const refs = site.args.map((a) => (a !== null ? refOf(a, site.line) : null));
    if (refs.some((r) => r !== null)) site.argBaseRefs = refs;
  }
  return sites;
}

/**
 * The expressions a URL's host is built of (`http://${ip}:${port}/x` → `ip`, `port`), or the hole it opens with
 * (`${base}/x`). Null when the host is written out, or no expression is known for a part of it (`{}`).
 */
function baseHoles(url: string): string[] | null {
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(url)?.[0] ?? "";
  const holes: string[] = [];
  for (let i = scheme.length; i < url.length && !"/?#".includes(url[i]!); i++) {
    if (url[i] === "{") return null;
    if (!url.startsWith("${", i)) {
      if (!scheme) return null;
      continue;
    }
    const close = closingAt(url, i + 1);
    if (close < 0) return null;
    holes.push(url.slice(i + 2, close));
    if (!scheme) break;
    i = close;
  }
  return holes.length > 0 ? holes : null;
}

interface Binding {
  /** The value bound, as written, whitespace outside literals kept. */
  value: string;
  at: number;
  /** Where the value starts. */
  from: number;
  /** Where the block the `let` stands in ends. */
  until: number;
}

/** One bracket pair of a fn's body while it is read. */
interface Level {
  lets: Binding[];
  /** The `let` whose value is being read. */
  value: Binding | null;
  /** Whether it is the block of a match arm (`pattern => { … }`). */
  arm: boolean;
  /** Where the pattern of the next arm can start, and where the block of the last one does. */
  armFrom: number;
  block: number;
}

/** The names of one fn, read in one pass: the fns nested in it left out, their names are not its own. */
interface FnNames {
  /** Every `let` of a plain name. */
  lets: Map<string, Binding[]>;
  /** Names another binder takes (a pattern, a closure or loop variable, a match arm), and those something assigns. */
  taken: Set<string>;
  /** Where each name is used, bindings included. */
  uses: Map<string, number[]>;
}

class OwnServers {
  private readonly names = new Map<RustFn, FnNames>();
  private readonly verdicts = new Map<string, boolean>();
  private readonly byName = new Map<string, RustFn[]>();
  /** The fn each nested fn stands in. */
  private readonly parents = new Map<RustFn, RustFn>();
  private readonly children = new Map<RustFn, RustFn[]>();
  /** The inline modules, each with whether it is itself declared `#[cfg(test)]`. */
  private readonly mods: Array<{ from: number; to: number; test: boolean }>;
  /** The paths of the file's `use` declarations, and what `imported` answered from them. */
  private readonly usePaths: string[];
  private readonly imports = new Map<string, boolean>();
  /** The file with its comments blanked, literals kept. */
  private readonly text: string;

  private constructor(private readonly rc: RustCode, lines: string[]) {
    this.text = blankedText(lines, RUST_LEXICON, true);
    this.mods = [...rc.code.matchAll(/\bmod\s+\w+\s*\{/g)].map((m) => {
      const from = m.index + m[0].length - 1;
      return { from, to: matchingBracket(rc.code, from), test: attributesBefore(rc.code, m.index).some((a) => CFG_TEST.test(a)) };
    }).filter(({ to }) => to > 0);
    const open: RustFn[] = [];
    for (const f of rc.fns) {
      while (open.length > 0 && open[open.length - 1]!.to < f.at) open.pop();
      const parent = open[open.length - 1];
      if (parent) {
        this.parents.set(f, parent);
        const beside = this.children.get(parent);
        if (beside) beside.push(f);
        else this.children.set(parent, [f]);
      }
      open.push(f);
      // A method is no fn a bare name means.
      if (rc.impls.some((i) => i.from < f.at && f.at < i.to)) continue;
      const same = this.byName.get(f.name);
      if (same) same.push(f);
      else this.byName.set(f.name, [f]);
    }
    this.usePaths = [...rc.code.matchAll(/\buse\s+(?:::)?([^;]*);/g)].map((m) => m[1]!);
  }

  /** The reader of a file that can start a server of its own at all, else null. */
  static of(lines: string[]): OwnServers | null {
    const text = lines.join("\n");
    if (!/\bserve\s*\(|\bMockServer\b|\bmockito\b/.test(text) || !/\baxum\b|\bwiremock\b|\bhttpmock\b|\bmockito\b/.test(text)) return null;
    return new OwnServers(readRustCode(lines), lines);
  }

  /** The name of the test's own server the URL's host stands for, requested on `line`; null when it is not one. */
  serverOf(url: string, line: number): string | null {
    const holes = baseHoles(url);
    if (!holes) return null;
    const start = this.rc.lineStarts[line - 1];
    if (start === undefined) return null;
    const at = start + /^\s*/.exec(this.rc.text.slice(start, start + 400))![0].length;
    const fn = fnAt(this.rc, at);
    if (!fn || !this.isTest(fn)) return null;
    return this.holesAreOwn(fn, holes, at, 0) ? holes[0]! : null;
  }

  /** Whether a bare `name` is one of `crates`': imported from it by name or glob, and by nothing else, nor declared here. */
  private imported(name: string, crates: readonly string[]): boolean {
    let known = this.imports.get(name);
    if (known === undefined) {
      const binds = new RegExp(String.raw`\b${name}\b(?!\s*(?:::|as\b))`);
      const fromCrate = (path: string): boolean => crates.includes(/^\w+/.exec(path)?.[0] ?? "");
      const named = this.usePaths.filter((path) => binds.test(path));
      known = !new RegExp(String.raw`\b(?:struct|enum|type|trait|fn)\s+${name}\b`).test(this.rc.code)
        && (named.length > 0 ? named.every(fromCrate) : this.usePaths.some((path) => path.includes("*") && fromCrate(path)));
      this.imports.set(name, known);
    }
    return known;
  }

  private holesAreOwn(fn: RustFn, holes: readonly string[], at: number, hops: number): boolean {
    return holes.every((h) => this.isOwnAddress(fn, h, at, hops));
  }

  /** `address`, `listener.local_addr().unwrap().port()`, `server.uri()`, or a `format!` of them. */
  private isOwnAddress(fn: RustFn, expr: string, at: number, hops: number): boolean {
    if (hops > MAX_HOPS) return false;
    const fmt = /^&?\s*format!\s*\(\s*"([^"\\]*)"\s*,?([\s\S]*)\)$/.exec(expr.trim());
    if (fmt) {
      const url = renderFormat(fmt[1]!, splitRustArgs(fmt[2]!));
      const holes = url === null ? null : baseHoles(url);
      return holes !== null && this.holesAreOwn(fn, holes, at, hops + 1);
    }
    const m = VALUE_RE.exec(compact(expr));
    if (!m) return false;
    const bound = this.binding(fn, m[1]!, at);
    if (!bound) return false;
    if (m[2]!.includes(".local_addr()")) return this.servesOwnRouter(fn, m[1]!, bound);
    if (/\.(?:uri|url|base_url|address|host_with_port|socket_address)\(\)/.test(m[2]!)) return this.isMockServer(fn, m[1]!, bound);
    return this.isOwnAddress(fn, bound.value, bound.at, hops + 1);
  }

  /** A listener the function binds, handed to `axum::serve` once with a router of its own, and to nothing else. */
  private servesOwnRouter(fn: RustFn, listener: string, bound: Binding): boolean {
    const key = `${fn.from}:${listener}`;
    const known = this.verdicts.get(key);
    if (known !== undefined) return known;
    const read = (): boolean => {
      if (!LISTENER_RE.test(compact(bound.value))) return false;
      const { code } = this.rc;
      let open = -1;
      for (const at of this.namesOf(fn).uses.get(listener) ?? []) {
        if (at < bound.from) continue;
        const after = code.slice(at + listener.length, at + listener.length + 80);
        // Reading its address, or the name of a field (`Club { listener: other }`).
        if (/^\s*(?:\.\s*local_addr\s*\(|:(?!:))/.test(after)) continue;
        const call = /(?<![\w.:])(axum::)?serve\s*\(\s*$/.exec(code.slice(Math.max(0, at - 80), at));
        if (!call || open >= 0 || !/^\s*,/.test(after)) return false;
        if (!call[1] && !this.imported("serve", ["axum"])) return false;
        open = code.lastIndexOf("(", at);
      }
      if (open < 0) return false;
      const close = matchingBracket(code, open);
      if (close < 0) return false;
      const router = secondArgument(this.text.slice(open + 1, close));
      return router !== null && this.isOwnRouter(fn, router, open, 0);
    };
    const verdict = read();
    this.verdicts.set(key, verdict);
    return verdict;
  }

  private isMockServer(fn: RustFn, name: string, bound: Binding): boolean {
    const m = MOCK_SERVER_RE.exec(compact(bound.value));
    if (!m) return false;
    const mockito = /^(?:mockito::)?Server::/.test(m[0]);
    if (!m[1] && !m[2] && !(mockito ? this.imported("Server", ["mockito"]) : this.imported("MockServer", ["wiremock", "httpmock"]))) return false;
    // A server that passes requests on answers with whatever stands behind it.
    const { code } = this.rc;
    return !(this.namesOf(fn).uses.get(name) ?? []).some((at) =>
      at > bound.at && /^\s*\.\s*(?:forward_to|proxy|record)/.test(code.slice(at + name.length, at + name.length + 80)));
  }

  /** `Router::new().route(…)…`, written in place or held by a local, every handler of it the test's own. */
  private isOwnRouter(fn: RustFn, expr: string, at: number, hops: number): boolean {
    if (hops > MAX_HOPS) return false;
    const src = expr.trim();
    const steps = /^[a-z_]\w*/.exec(src);
    const head = ROUTER_HEAD_RE.exec(src);
    if (!head && !steps) return false;
    if (head && !head[1] && !this.imported("Router", ["axum"])) return false;
    let own = false;
    if (!head) {
      const bound = this.binding(fn, steps![0], at);
      if (!bound || !this.isOwnRouter(fn, bound.value, bound.at, hops + 1)) return false;
      own = true;
    }
    const chain = chainSteps(src.slice((head ?? steps)![0].length));
    if (!chain) return false;
    for (const { name, args } of chain) {
      const second = secondArgument(args);
      if (NEUTRAL_STEPS.has(name)) continue;
      const adds =
        name === "route" ? second !== null && this.isOwnVerbRouter(fn, second, at)
        : name === "fallback" || name === "method_not_allowed_fallback" ? this.isOwnHandler(fn, args, at)
        : name === "layer" || name === "route_layer" ? this.isOwnLayer(fn, args, at)
        : name === "merge" ? this.isOwnRouter(fn, args, at, hops + 1)
        : name === "nest" ? second !== null && this.isOwnRouter(fn, second, at, hops + 1)
        : false;
      if (!adds) return false;
      if (!name.endsWith("layer")) own = true;
    }
    return own;
  }

  /** `get(handler).post(|| async { … })`. */
  private isOwnVerbRouter(fn: RustFn, expr: string, at: number): boolean {
    const src = expr.trim();
    const head = VERB_ROUTER_RE.exec(src);
    if (!head) return false;
    const chain = chainSteps(`.${/(\w+)\s*\($/.exec(head[0])![1]}${src.slice(head[0].length - 1)}`);
    return !!chain && chain.every(({ name, args }) =>
      NEUTRAL_STEPS.has(name) || (VERB_STEPS.has(name) && this.isOwnHandler(fn, args, at)) || (name.endsWith("layer") && this.isOwnLayer(fn, args, at)));
  }

  /** A layer that hands requests only to the router it wraps: one of a library's, or middleware the test writes. */
  private isOwnLayer(fn: RustFn, expr: string, at: number): boolean {
    const src = expr.trim();
    const middleware = MIDDLEWARE_RE.exec(src);
    if (middleware) {
      const args = src.slice(middleware[0].length, closingAt(src, middleware[0].length - 1));
      const handler = middleware[1] ? secondArgument(args) : args;
      return handler !== null && this.isOwnHandler(fn, handler, at);
    }
    const known = LAYER_RE.exec(src);
    return !!known && (!!known[1] || this.imported(known[2]!, LAYER_CRATES));
  }

  /** An async closure, or the name of one the function binds, or of an async fn the test declares, the answer its own. */
  private isOwnHandler(fn: RustFn, expr: string, at: number): boolean {
    const src = expr.trim().replace(/,$/, "");
    if (CLOSURE_RE.test(src)) return this.isCannedClosure(fn, src);
    if (!/^[a-z_]\w*$/.test(src)) return false;
    // A local hides a fn of its name.
    const { lets, taken } = this.namesOf(fn);
    if (lets.has(src) || taken.has(src)) {
      const bound = this.binding(fn, src, at);
      return !!bound && CLOSURE_RE.test(bound.value) && this.isCannedClosure(fn, bound.value);
    }
    const declared = this.testFn(fn, src);
    return !!declared && this.isAsync(declared) && this.isCannedFn(declared);
  }

  /** One without `async` returns a future it got elsewhere (`|request| league.forward(request)`). */
  private isCannedClosure(fn: RustFn, text: string): boolean {
    const code = blankedText(text.split("\n"), RUST_LEXICON);
    return /\basync\b/.test(code) && this.isCanned(fn, code);
  }

  private isAsync(fn: RustFn): boolean {
    return /\basync\s+(?:unsafe\s+)?$/.test(this.rc.code.slice(Math.max(0, fn.at - 40), fn.at));
  }

  private isCannedFn(declared: RustFn, depth = 0): boolean {
    if (depth > MAX_HOPS) return false;
    const key = `fn:${declared.from}`;
    let verdict = this.verdicts.get(key);
    if (verdict === undefined) {
      this.verdicts.set(key, false); // one that calls itself
      this.verdicts.set(key, (verdict = this.isCanned(declared, this.rc.code.slice(declared.from, declared.to + 1), depth)));
    }
    return verdict;
  }

  /** Whether a handler's code calls only libraries, macros, constructors and the test's own functions, and waits for no one else's answer. */
  private isCanned(fn: RustFn, code: string, depth = 0): boolean {
    if (PASSES_ON_RE.test(code) || !this.waitsForItself(fn, code)) return false;
    for (const m of code.matchAll(/(?<![\w.:!])((?:\w+::)*)([a-z_]\w*)\s*(?:::<[^()]*?>)?\(/g)) {
      const [head] = m[1]!.split("::");
      if (!head) {
        // A closure the handler binds itself (`let event = |id| …`) is its own.
        if (WORDS_BEFORE_PAREN.has(m[2]!) || new RegExp(String.raw`\blet\s+(?:mut\s+)?${m[2]}\s*=\s*(?:move\s+)?\|`).test(code)) continue;
        const own = this.testFn(fn, m[2]!);
        if (!own || !this.isCannedFn(own, depth + 1)) return false;
      } else if (/^[a-z_]/.test(head) && !LIBRARY_CRATES.has(head) && !/::[A-Z]\w*::$/.test(m[1]!)) return false;
    }
    return true;
  }

  /**
   * Whether every `.await` of a handler waits for something that cannot be another server's answer: a lock or channel, a
   * library's timer, the rest of its own router (`next.run(request)`), an async block or fn read here itself.
   */
  private waitsForItself(fn: RustFn, code: string): boolean {
    const opens: number[] = [];
    let group = { open: 0, close: -1 };
    for (const m of code.matchAll(/[([{]|[)\]}]|\.\s*await\b/g)) {
      if ("([{".includes(m[0])) opens.push(m.index);
      else if (m[0].length === 1) group = { open: opens.pop() ?? 0, close: m.index };
      else {
        // The group must end right before the `.await`: `answer.await` waits for a value nobody read.
        if (group.close < 0 || code.slice(group.close + 1, m.index).trim() !== "") return false;
        if (code[group.open] === "{") {
          const word = pathBefore(code, group.open);
          if ((word.text === "move" ? pathBefore(code, word.at).text : word.text) !== "async") return false;
          continue;
        }
        if (code[group.open] !== "(") return false;
        const callee = pathBefore(code, group.open);
        const segments = callee.text.split("::");
        const name = segments[segments.length - 1]!;
        let dot = callee.at;
        while (dot > 0 && /\s/.test(code[dot - 1]!)) dot--;
        const known =
          code[dot - 1] === "." ? WAIT_METHODS.has(name) || (name === "run" && pathBefore(code, dot - 1).text === "next")
          : segments.length === 1 ? ((own) => !!own && this.isAsync(own))(this.testFn(fn, name))
          : name === "from_request" || name === "from_request_parts" || (WAIT_FUNCTIONS.has(name) && LIBRARY_CRATES.has(segments[0]!));
        if (!known) return false;
      }
    }
    return true;
  }

  /** The fn a bare name means inside `fn`: one declared in it or in a fn around it, else one of its test module. */
  private testFn(fn: RustFn, name: string): RustFn | undefined {
    const named = this.byName.get(name);
    if (!named) return undefined;
    for (let scope: RustFn | undefined = fn; scope; scope = this.parents.get(scope)) {
      const nested = named.filter((f) => this.parents.get(f) === scope);
      if (nested.length > 0) return nested.length === 1 ? nested[0] : undefined;
    }
    if (!this.inTestModule(fn)) return undefined;
    const home = this.modAt(fn.at);
    const beside = named.filter((f) => !this.parents.has(f) && this.modAt(f.at) === home);
    return beside.length === 1 ? beside[0] : undefined;
  }

  /** The innermost inline module holding `at`. */
  private modAt(at: number): number {
    let best = -1;
    for (const { from, to } of this.mods) if (from < at && at < to && from > best) best = from;
    return best;
  }

  private inTestModule(fn: RustFn): boolean {
    return this.mods.some((m) => m.test && m.from < fn.at && fn.at < m.to);
  }

  /** A test case by its attribute, or any fn of a `#[cfg(test)]` module. */
  private isTest(fn: RustFn): boolean {
    return this.inTestModule(fn) || attributesBefore(this.rc.code, fn.at).some((a) => TEST_ATTRIBUTE.test(a));
  }

  /**
   * The one `let` that gives a name its value in `fn`, seen from `at`. Null when another binder of the function takes the
   * name too or something assigns it: which value a use reads is then not stated here.
   */
  private binding(fn: RustFn, name: string, at: number): Binding | null {
    const { lets, taken } = this.namesOf(fn);
    const bound = lets.get(name);
    if (bound?.length !== 1 || taken.has(name)) return null;
    return bound[0]!.at < at && at < bound[0]!.until ? bound[0]! : null;
  }

  private namesOf(fn: RustFn): FnNames {
    let names = this.names.get(fn);
    if (!names) this.names.set(fn, (names = this.readNames(fn)));
    return names;
  }

  private readNames(fn: RustFn): FnNames {
    const { code } = this.rc;
    const parts: string[] = [];
    let from = fn.from;
    for (const f of this.children.get(fn) ?? []) {
      parts.push(code.slice(from, f.at), " ".repeat(f.to + 1 - f.at));
      from = f.to + 1;
    }
    const body = parts.join("") + code.slice(from, fn.to);

    const uses = new Map<string, number[]>();
    for (const m of body.matchAll(/(?<![\w.])[a-z_]\w*/g)) {
      const at = uses.get(m[0]);
      if (at) at.push(fn.from + m.index);
      else uses.set(m[0], [fn.from + m.index]);
    }

    const taken = new Set<string>();
    // Every lower-case word of a pattern, its field, module and type names included: one too many only states less.
    const take = (pattern: string): void => {
      for (const m of pattern.matchAll(/\b[a-z_]\w*/g)) taken.add(m[0]);
    };
    const lets = new Map<string, Binding[]>();
    /** The `let`s of plain names, by where they start and where their value does. */
    const plain = new Map<number, Binding>();
    const heads = new Set<number>();
    for (const m of body.matchAll(/\blet\s+(?:mut\s+)?([a-z_]\w*)\s*(?::(?!:)[^=;]*)?=(?!=)/g)) {
      // `if let base = …`, `while let …`: a pattern of its own block.
      if (/\b(?:if|while)\s+$/.test(body.slice(Math.max(0, m.index - 12), m.index))) continue;
      const bound: Binding = { value: "", at: fn.from + m.index, from: fn.from + m.index + m[0].length, until: fn.to };
      plain.set(m.index, bound);
      heads.add(m.index + m[0].length - 1);
      const same = lets.get(m[1]!);
      if (same) same.push(bound);
      else lets.set(m[1]!, [bound]);
    }
    for (const m of body.matchAll(/(?<![\w.])([a-z_]\w*)\s*(?:[-+*/%&|^]|<<|>>)?=(?![=>])/g)) {
      if (!heads.has(m.index + m[0].length - 1)) taken.add(m[1]!);
    }
    for (const p of body.matchAll(/\blet\s+((?:\.\.=|[^=;])*)=(?!=)|\bfor\s+([^;=]{1,400}?)\s+in\b/g)) {
      if (!plain.has(p.index)) take(p[1] ?? p[2] ?? "");
    }

    // Where the value of each `let` ends (its `;`) and the block it stands in; the patterns of match arms and closures.
    const level = (arm = false, from = 0): Level => ({ lets: [], value: null, arm, armFrom: from, block: -1 });
    const open: Level[] = [level()];
    let closurePipe = -1;
    for (let i = 0; i < body.length; i++) {
      const top = open[open.length - 1]!;
      const c = body[i];
      const bound = c === "l" ? plain.get(i) : undefined;
      if (bound) {
        top.lets.push(bound);
        top.value = bound;
      } else if (c === "(" || c === "[" || c === "{") open.push(level(top.block === i, i + 1));
      else if (c === ")" || c === "]" || c === "}") {
        if (open.length > 1) open.pop();
        for (const b of top.lets) b.until = fn.from + i;
        // `pattern => { … }` needs no comma before the next arm.
        if (top.arm) open[open.length - 1]!.armFrom = i + 1;
      } else if (c === "," || c === ";") {
        top.armFrom = i + 1;
        if (c === ";" && top.value) {
          top.value.value = this.text.slice(top.value.from, fn.from + i).trim();
          top.value = null;
        }
      } else if (c === "=" && body[i + 1] === ">") {
        take(body.slice(top.armFrom, i));
        top.armFrom = i + 2;
        top.block = i + 2 + /^\s*/.exec(body.slice(i + 2, i + 200))![0].length;
      } else if (c === "|" && i !== closurePipe) {
        if (body[i + 1] === "|") i++;
        else if (opensClosure(body, i)) {
          closurePipe = closingPipe(body, i);
          if (closurePipe > 0) take(body.slice(i + 1, closurePipe));
        }
      }
    }
    return { lets, taken, uses };
  }
}

/** Whether the `|` at `at` opens a closure's parameters: one after a value or a pattern is an operator. */
function opensClosure(code: string, at: number): boolean {
  let i = at - 1;
  while (i >= 0 && /\s/.test(code[i]!)) i--;
  return i < 0 || !/[\w)\]}"'?]/.test(code[i]!) || WORDS_BEFORE_CLOSURE.has(pathBefore(code, at).text);
}

/** The word or path (`next.run` → `run`, `tokio::time::sleep`) that ends before `end`, its turbofish left out, and where it starts. */
function pathBefore(code: string, end: number): { text: string; at: number } {
  let to = end;
  while (to > 0 && /\s/.test(code[to - 1]!)) to--;
  if (code[to - 1] === ">") {
    const generics = code.slice(Math.max(0, to - 120), to).lastIndexOf("::<");
    if (generics < 0) return { text: "", at: to };
    to = Math.max(0, to - 120) + generics;
  }
  let at = to;
  while (at > 0 && /[\w:]/.test(code[at - 1]!)) at--;
  return { text: code.slice(at, to), at };
}

/** The `|` that ends the closure parameters opened at `at`, or -1. */
function closingPipe(code: string, at: number): number {
  let depth = 0;
  for (let i = at + 1; i < code.length && i < at + 2000; i++) {
    const c = code[i]!;
    if (c === "|" && depth === 0) return i;
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c) && --depth < 0) return -1;
    else if (depth === 0 && (c === ";" || (c === "=" && code[i + 1] === ">"))) return -1;
  }
  return -1;
}

/** The attributes of the item whose keyword stands at `at`, without their brackets. */
function attributesBefore(code: string, at: number): string[] {
  const from = Math.max(code.lastIndexOf("}", at - 1), code.lastIndexOf(";", at - 1), code.lastIndexOf("{", at - 1));
  return [...code.slice(from + 1, at).matchAll(/#\[\s*([^\]]*)/g)].map((m) => m[1]!);
}

/** What follows the first argument (a closure's own commas are no separators), or null when there is none. */
function secondArgument(args: string): string | null {
  const first = splitRustArgs(args)[0];
  return first === undefined || first.length >= args.length ? null : args.slice(first.length + 1).trim();
}

/** The calls of a chain (`.route("/x", get(h)).with_state(s)`) with their argument text; null when it holds anything else. */
function chainSteps(rest: string): Array<{ name: string; args: string }> | null {
  const out: Array<{ name: string; args: string }> = [];
  let at = 0;
  for (;;) {
    const m = /^\s*\.\s*([a-z_]\w*)\s*(?:::<[^()]*?>)?\s*\(/.exec(rest.slice(at, at + 400));
    if (!m) return rest.slice(at).trim() === "" ? out : null;
    const open = at + m[0].length - 1;
    const close = closingAt(rest, open);
    if (close < 0) return null;
    out.push({ name: m[1]!, args: rest.slice(open + 1, close).trim().replace(/,$/, "") });
    at = close + 1;
  }
}

/** An expression without the whitespace of its layout. */
function compact(expr: string): string {
  return expr.replace(/"[^"]*"|\s+/g, (s) => (s.startsWith('"') ? s : "")).replace(/^&mut(?=[a-z_])/, "&");
}
