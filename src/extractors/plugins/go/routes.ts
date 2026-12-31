import type { CallInfo, RouteFact, RouteInfo } from "../../../types/analysis.js";
import { buildAuth, type GuardAttr } from "../../shared/route-metadata.js";
import { ROUTER_CALL, type RouterCall } from "../shared/router-functions.js";
import { extractGoImports } from "./imports.js";
import { blankGoLiterals } from "./syntax.js";
import { isAuthGuard } from "../../shared/route-metadata.js";
import { HTTP_VERBS } from "../../shared/http-verbs.js";
import { ownValue } from "../../shared/own-value.js";

/**
 * Go server routes across the ecosystem's router families:
 *
 *   - net/http 1.22+:  mux.HandleFunc("GET /users/{id}", h) / mux.Handle(...)
 *   - net/http legacy: http.HandleFunc("/users", h)            (verb unknown)
 *   - gin / echo:      r.GET("/users", h), api := r.Group("/api"); api.GET(...)
 *   - chi:             r.Get("/users", h), r.Route("/api", func(r chi.Router) {...}),
 *                      r.Method("GET", "/users", h), r.With(mw).Get(...)
 *   - fiber:           app.Get("/users/:id", h), g := app.Group("/api")
 *   - gorilla/mux:     r.HandleFunc("/users", h).Methods("GET", "POST"),
 *                      s := r.PathPrefix("/api").Subrouter()
 *
 * Group/subrouter prefixes compose: variables bound via `Group(...)` /
 * `PathPrefix(...).Subrouter()` carry their (possibly chained) prefix, and chi
 * `Route("/p", func(r ...) { ... })` blocks stack a prefix for routes declared
 * inside the block (tracked by brace depth — this is the regex path, there is
 * no AST); a block whose closure opens and closes on one line
 * (`r.Route("/clubs", func(r chi.Router) { r.Post("/", h) })`) scopes what the
 * line registers inside it, and a `Use` there guards that block only. Before this, Title-case verb routers (chi/fiber) and gorilla's
 * `.Methods(...)` form produced zero routes, and group prefixes were dropped,
 * so client `/api/v1/users` calls could not join gin's `users.GET("", h)`.
 *
 * Middleware travels the same way. `r.Use(a, b)` adds to every route later
 * registered on `r` (and to groups created from `r` afterwards — gin/echo/chi
 * copy the parent's chain at `Group` time, which is what line order models);
 * `r.Group("/admin", auth())` and chi `With(mw)` / block-scoped `Use` attach
 * to their group; extra arguments between the path and the handler
 * (`r.GET("/x", AuthRequired(), h)` — on Echo, after it: `e.GET("/x", h, mw)`,
 * as an Echo router's declared type or constructor, or a file importing no
 * other router library, says) and wrappers around the handler
 * (`mux.Handle("/x", auth(h))`, `timeout.New(timeout.WithHandler(h))`) are the
 * route's own guards. Echo's `e.Add("GET", "/x", h, m…)` is a route with that verb, and the middleware after an
 * inline closure (`e.GET("/x", func(c echo.Context) error {…}, authRequired)`) is recorded. A handler built by a
 * call whose arguments are variables the file declares (`r.GET("/x", handlers.GetClubs(db))`) is the factory
 * `handlers.GetClubs`, never `db`. Every guard text
 * lands in `middleware`; the ones whose name reads as an auth check
 * (`AuthRequired`, `jwtauth.Verifier`, `RequireRole("admin")`) also fill
 * `auth` — a scheme when the name says how (jwt/bearer/basic/oauth), roles
 * when a role middleware lists literals, a policy otherwise. Plain
 * middleware (`gin.Logger()`, `cors.New()`) stays in `middleware` only.
 *
 * A router can be handed to a function that registers on it
 * (`users.Register(v1.Group("/users"))` → `func Register(r *gin.RouterGroup)`).
 * Routes registered on such a parameter (or a group derived from it) are
 * owned by their function (`owner: "fn:Register"`) and keep only the path the
 * function knows; each call passing a router is a `router-call` fact with
 * the prefix and guards the router carries there. `goRouterFnResolver` joins
 * the two across files and packages.
 *
 * The handler is kept as the expression text (`handler.ListProducts`,
 * `h.GetUser`); the project-level join resolves it and reads the handler's
 * body for what it binds (`FunctionInfo.requestAccess`), so no params are
 * written here.
 */

const HTTP_VERBS_TITLE: Record<string, string> = {
  Get: "GET", Post: "POST", Put: "PUT", Patch: "PATCH",
  Delete: "DELETE", Options: "OPTIONS", Head: "HEAD",
};

/** The HTTP verbs a methods argument names, as strings (`"GET"`) or `net/http` constants (`http.MethodPost`). */
const verbsNamed = (text: string): string[] =>
  [...text.matchAll(/["'`](\w+)["'`]|\bhttp\.Method([A-Z][a-z]+)\b/g)].map((m) => (m[1] ?? m[2]!).toUpperCase()).filter((v) => HTTP_VERBS.has(v));

/** `mux.HandleFunc(` / `mux.Handle(` — Go 1.22 pattern strings or gorilla/legacy path-first. */
const HANDLE_RE = /(\w+|\))\.\s*Handle(?:Func)?\s*\(/;
/** `r.GET(` — gin/echo (ALL-CAPS verbs). */
const CAPS_VERB_RE = /(\w+|\))\.\s*(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\s*\(/;
/** `r.Get(` — chi/fiber (Title-case verbs). */
const TITLE_VERB_RE = /(\w+|\))\.\s*(Get|Post|Put|Patch|Delete|Options|Head)\s*\(/;
/** `r.Method("GET", "/path", h)` — chi. */
const CHI_METHOD_RE = /(\w+|\))\.\s*Method\s*\(/;
/** `r.With(mw...)` — chi inline middleware, chained before the verb. */
const CHI_WITH_RE = /(\w+)\.\s*With\s*\(/;
/** `.Methods("GET", "POST")` — gorilla verb constraint on the same line. */
const METHODS_RE = /\.\s*Methods\s*\(([^)]*)\)/;
/** `api := r.Group(` — gin/echo/fiber group binding (chains compose). */
const GROUP_RE = /(\w+)\s*:?=\s*(\w+)\.\s*Group\s*\(/;
/** `s := r.PathPrefix("/api").Subrouter()` — gorilla subrouter binding. */
const SUBROUTER_RE = /(\w+)\s*:?=\s*(\w+)\.\s*PathPrefix\s*\(\s*([^()]*?)\s*\)\s*\.\s*Subrouter\s*\(/;
/** `r.Route("/api", func(r chi.Router) {` / `r.Group(func(r chi.Router) {` — chi nested blocks. */
const CHI_BLOCK_RE = /(\w+)\.\s*(Route|Group)\s*\(/;
/** A parameter typed as a router: `router *gin.RouterGroup`, `e *echo.Echo`, `r chi.Router`, `app *fiber.App`. */
const ROUTER_PARAM_RE = /(\w+)\s+\*?(?:gin\.(?:RouterGroup|Engine|IRoutes|IRouter)|echo\.(?:Echo|Group)|chi\.(?:Router|Mux)|mux\.Router|fiber\.(?:App|Router)|http\.ServeMux|[a-z]\w*\.Router)\b/g;
/** A router built here: `r := gin.Default()`, `e := echo.New()`, `r := chi.NewRouter()`. */
const ENGINE_RE = /(\w+)\s*:?=\s*(?:gin\.(?:Default|New)|echo\.New|chi\.NewRouter|mux\.NewRouter|fiber\.New|http\.NewServeMux)\s*\(/;
/** Router methods that are registrations, not calls handing a router on. */
const ROUTER_METHODS = new Set(["Group", "Use", "Route", "Mount", "With", "Handle", "HandleFunc", "Method", "PathPrefix", "Subrouter", "Methods", "Static", "StaticFS", "NoRoute", "Any", "GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD", "Get", "Post", "Put", "Patch", "Delete", "Options", "Head"]);

/** Handing a router to the standard library or a server start is serving it, not registering on it. */
const NOT_A_REGISTRAR = /^(?:http|log|fmt|os|signal|context|errors|strings|time|slog|httptest)\.|(?:^|\.)(?:ListenAndServe(?:TLS)?|Serve(?:TLS)?|Run(?:TLS)?|Start(?:TLS)?|Listen|Handler|ServeHTTP|Shutdown)$/;


/** A line that can hold none of the route patterns above: they all name one of these after a `.`, or a router constructor. */
const ROUTE_WORD_RE = /\.\s*(?:Handle|GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD|Get|Post|Put|Patch|Delete|Options|Head|Method|With|Add|Use|Route|Group|Combo|Match|Any|Path|Mount)|NewRouter|NewMux|NewServeMux|Default|gin\.New|echo\.New|fiber\.New/;

/** Echo's import path. */
const ECHO_IMPORT_RE = /(?:^|\/)labstack\/echo(?:\/v\d+)?$/;
/** Router libraries other than Echo: with one imported, a receiver of unstated type may be theirs. */
const OTHER_ROUTER_IMPORT_RE = /(?:^|\/)(?:gin-gonic\/gin|gofiber\/fiber|go-chi\/chi|gorilla\/mux|julienschmidt\/httprouter|kataras\/iris|beego|macaron|hertz)(?:\/|$)/;

/** `e.Add("GET", "/x", h, m…)` — Echo's registration with the verb as an argument. */
const ECHO_ADD_RE = /(\w+|\))\.\s*Add\s*\(/;

/** A registration or mount call (`r.Get(`, `r.Mount(`, `r.With(`), as opposed to a `Use`. */
const REGISTRATION_CALL_RE = /\.\s*(?:Handle\w*|GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD|Get|Post|Put|Patch|Delete|Options|Head|Method|With|Add|Route|Group|Combo|Match|Any|Path|Mount)\s*\(/;

/** `r.Use(a, b)` — router-level middleware. */
const USE_RE = /(\w+)\.\s*Use\s*\(/;

const STRING_RE = /^["'`]([^"'`]*)["'`]$/;
/** `conf.BaseUri("/livez")`, `cfg.BasePath("/s")`: the app's configured base in front of a literal path. */
const BASE_WRAPPED_RE = /^[A-Za-z_][\w.]*\.(?:Base\w*|\w*Prefix\w*)\s*\(\s*["'`](\/[^"'`]*)["'`]\s*\)$/;
/** `"/folders/" + root` — a literal path ending in `/`, then a variable. */
const PATH_PLUS_VAR_RE = /^["'`](\/[^"'`]*\/)["'`]\s*\+\s*([A-Za-z_]\w*)$/;
/**
 * A path written as a `+` chain that starts with a literal (`"/"+m.Name()+"/auth"`, `"/x/"+id+"/y"`): each value
 * is a segment the caller fills, kept as `{name}` (a call's own name, parentheses dropped). Null for a chain that
 * begins with a value (a configured base) or holds anything but literals, names and argument-less calls. The `{name}`s
 * read from a method call (`m.Name()`) are added to `holes`: a plain name may be a constant holding a request parameter
 * (`const clubIDPath = ":id"`).
 */
function concatenatedPath(arg: string | undefined, holes: Set<string>): string | null {
  if (!arg || !arg.includes("+")) return null;
  const parts: string[] = [];
  let quote = "";
  let depth = 0;
  let current = "";
  for (const ch of arg) {
    if (quote) { if (ch === quote) quote = ""; current += ch; continue; }
    if (ch === '"' || ch === "`" || ch === "'") { quote = ch; current += ch; continue; }
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (ch === "+" && depth === 0) { parts.push(current.trim()); current = ""; continue; }
    current += ch;
  }
  parts.push(current.trim());
  if (parts.length < 2 || !/^["'`]\//.test(parts[0]!)) return null;
  let path = "";
  const read: string[] = [];
  for (const part of parts) {
    const lit = part.match(STRING_RE);
    if (lit) { path += lit[1]!; continue; }
    const value = /^[A-Za-z_][\w.]*?(?:\.([A-Za-z_]\w*))?(?:\(\))?$/.exec(part);
    if (!value) return null;
    const hole = `{${value[1] ?? part.replace(/\(\)$/, "")}}`;
    path += hole;
    if (value[1] && part.endsWith("()")) read.push(hole);
  }
  for (const hole of read) holes.add(hole);
  return path;
}

/** gin `r.Match(methods, "/p", h)` / `r.Any("/p", h)`. */
const MATCH_RE = /(\w+|\))\.\s*(Match|Any)\s*\(/;
/** `baseUrl+"/cart"`, `cfg.BasePath + "/x"`: a path under a base the deployment sets — the base is not part of the route. */
const BASE_PLUS_PATH_RE = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*\s*\+\s*["'`](\/[^"'`]*)["'`]$/;
/** Names that read as an authentication/authorization check. */
const AUTH_NAME_RE = /auth|jwt|token|session|login|guard|protect|permission|role|admin|verify|require/i;
/** A check whether a feature is on (`badgeAuthEnabled`): it asks nothing of the caller … */
const SWITCH_NAME_RE = /Enabled$/;
/** … unless the name demands something of them (`requireTwoFactorEnabled`). */
const DEMAND_NAME_RE = /req|must|check|verif|ensure/i;
/** Names that say HOW a request is authenticated. */
const SCHEME_NAME_RE = /jwt|basic|bearer|oauth/i;
/** Wrappers that are transparent, not middleware. */
const TRANSPARENT_WRAPPERS = new Set(["http.HandlerFunc", "HandlerFunc", "http.Handler", "gin.WrapH", "gin.WrapF", "echo.WrapHandler", "adaptor.HTTPHandler"]);

function joinPrefix(prefix: string, path: string): string {
  // A suffix (`m.Get(".rss", …)` under `/{username}`) extends the group's last segment.
  if (/^\.\w/.test(path)) return joinPrefix(prefix, "") + path;
  const parts = (prefix + "/" + path).split("/").filter(Boolean);
  return "/" + parts.join("/");
}

/** A project's own router constructor: `m := web.NewRouter()`. */
const PROJECT_ROUTER_RE = /(\w+)\s*:?=\s*(?:\w+\.)?New(?:Router|Mux)\s*\(\s*\)/;
/** `r.Mount("/api/v1", apiv1.Routes())` — a router a function returns, mounted. */
const MOUNT_CALL_RE = /(\w+)\.\s*Mount\s*\(\s*["'`]([^"'`]*)["'`]\s*,\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)\s*\(\s*\)\s*\)/;
/** A forge's `m.Combo("/path", mw…).Get(h).Post(mw, h2)`: one path, a chain of verbs. */
const COMBO_RE = /(\w+)\.\s*Combo\s*\(/;
/** A forge's `m.Methods("GET, POST", "/path", h)`: the verbs first. */
const VERBS_FIRST_RE = /(\w+)\.\s*Methods\s*\(\s*["'`]/;
/** gorilla's route builder: `r.Methods("GET").Path("/x").HandlerFunc(h)`, `r.Path("/x").Methods("POST").Handler(h)`. */
const GORILLA_CHAIN_RE = /(\w+)\.\s*(?:Methods|Path)\s*\(/;
/** A `router-var` fact: a package-level router variable a function sets (`APIv1 = router.Group("/api/v1")`). */
export const ROUTER_VAR = "router-var";

/** A file's function values: names it hands on or stores without calling (`registerDocs = api.GetDocs`). */
export const FUNC_REF = "func-ref";

const VALUE_POSITION = /(?:[=,({:]|\breturn|^)[ \t]*&?((?:[A-Za-z_]\w*\.)*[A-Za-z_]\w*)[ \t]*(?=[,)}\]]|$)/g;

/**
 * The last names of the identifiers a file uses as whole values — a right-hand side, an argument, a list element —
 * which is how a register function is reached when it is stored and called through a variable or a table. The
 * router-function pass counts them as callers; `code` has comments blanked.
 */
export function goFunctionValueNames(code: readonly string[]): string[] {
  const names = new Set<string>();
  for (const line of code) {
    if (line.length > 400) continue;
    for (const m of line.matchAll(VALUE_POSITION)) {
      const name = m[1]!.slice(m[1]!.lastIndexOf(".") + 1);
      if (!NEVER_REGISTERS.has(name)) names.add(name);
    }
  }
  return [...names];
}

/** Values that are never a register function: Go's predeclared values and the locals nearly every file hands on. */
const NEVER_REGISTERS = new Set(["nil", "true", "false", "iota", "_", "err", "ctx", "c", "w", "r", "req", "res", "ok", "i", "id", "s"]);
export interface RouterVar {
  name: string;
  prefix: string;
  guards: GuardAttr[];
}

/** A string constant: `const apiBase = "/league"`, or `apiBase = "/league"` inside a `const (…)` block. */
const CONST_SINGLE_RE = /^\s*const\s+([A-Za-z_]\w*)(?:\s+string)?\s*=\s*"([^"\\]*)"\s*(?:\/\/.*)?$/;
const CONST_IN_BLOCK_RE = /^\s*([A-Za-z_]\w*)(?:\s+string)?\s*=\s*"([^"\\]*)"\s*(?:\/\/.*)?$/;
/** `apiBase + "/matches"`, `apiBase`: a path built on a string constant. */
const CONST_PLUS_PATH_RE = /^([A-Za-z_]\w*)(?:\s*\+\s*["'`]([^"'`]*)["'`])?$/;

/** The file's string constants by name; a name declared twice with different values is left out. */
export function stringConstants(lines: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  const clash = new Set<string>();
  let inBlock = false;
  for (const line of lines) {
    if (/^\s*const\s*\(\s*$/.test(line)) { inBlock = true; continue; }
    if (inBlock && /^\s*\)/.test(line)) { inBlock = false; continue; }
    const m = (inBlock ? CONST_IN_BLOCK_RE : CONST_SINGLE_RE).exec(line);
    if (!m) continue;
    if (out.has(m[1]!) && out.get(m[1]!) !== m[2]) clash.add(m[1]!);
    out.set(m[1]!, m[2]!);
  }
  for (const c of clash) out.delete(c);
  return out;
}

/** A verb in a chain: `.Get(`, `.Post(`, … `.Any(`. */
const CHAIN_VERB_RE = /\.\s*(Get|Post|Put|Patch|Delete|Options|Head|Any)\s*\(/g;

/** Net brace change on a line, ignoring braces inside string literals. */
function braceDelta(line: string): number {
  if (!line.includes("{") && !line.includes("}")) return 0;
  let d = 0;
  for (const ch of blankGoLiterals(line)) {
    if (ch === "{") d++;
    else if (ch === "}") d--;
  }
  return d;
}

/**
 * Top-level arguments of the call whose `(` sits at `open`, split at depth-0
 * commas with quotes honoured. `closed` is false when the line ends inside
 * the call (an inline `func(c *gin.Context) {` closure spills onto the next
 * lines) — the args collected so far are still right.
 */
function parseArgs(line: string, open: number): { args: string[]; end: number; closed: boolean } {
  const args: string[] = [];
  let depth = 0;
  let cur = "";
  let quote: string | null = null;
  for (let i = open; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      cur += ch;
      if (ch === "\\" && i + 1 < line.length) { cur += line[++i]!; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") { quote = ch; cur += ch; continue; }
    if (ch === "(" || ch === "[" || ch === "{") {
      depth++;
      if (depth === 1 && ch === "(") continue; // the call's own paren
    } else if (ch === ")" || ch === "]" || ch === "}") {
      depth--;
      if (depth === 0) {
        if (cur.trim()) args.push(cur.trim());
        return { args, end: i + 1, closed: true };
      }
    } else if (ch === "," && depth === 1) {
      if (cur.trim()) args.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) args.push(cur.trim());
  return { args, end: line.length, closed: false };
}

/** An open chi `Route` / `Group` closure, or a forge's `Group`. */
interface RouteBlock {
  /** The brace depth inside the closure; it is open until the depth drops below. */
  depth: number;
  prefix: string;
  /** What `Use` adds inside it. */
  guards: GuardAttr[];
  /** How many guards the routers around it had when it opened: its own middleware runs after those. */
  outer: number;
  /** Where the routes and the facts written inside it start. */
  routesFrom: number;
  factsFrom: number;
}

/** Where on `line` the brace depth first falls below zero, counted from `depth` open braces: the `}` that closes the block they are in. -1 when none does. */
function closeOf(line: string, depth: number): number {
  let open = depth;
  let quote: string | null = null;
  for (let c = 0; c < line.length; c++) {
    const ch = line[c]!;
    if (quote) {
      if (ch === "\\") c++;
      else if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "{") open++;
    else if (ch === "}" && --open < 0) return c;
  }
  return -1;
}

/** The arguments written after the one that ends before `from` on line `row` (`}, reqStaff, loadClub())`), read on over the lines below when the call spans them. */
function trailingArgs(lines: readonly string[], row: number, from: number): string[] {
  let text = `(${lines[row]!.slice(from).replace(/^\s*,/, "")}`;
  let read = parseArgs(text, 0);
  for (let k = row + 1; !read.closed && k < Math.min(lines.length, row + 12); k++) {
    text += ` ${lines[k]!.trim()}`;
    read = parseArgs(text, 0);
  }
  return read.args;
}

/** The middleware a group's call names after its closure; a closure among them has no name to state. */
const groupGuards = (args: readonly string[]): GuardAttr[] => args.filter((a) => !STRING_RE.test(a) && !/^func\b/.test(a)).map((a) => classifyGuard(a));

/** A guard as declared, classified by what its name says. */
function classifyGuard(raw: string): GuardAttr {
  const text = raw.replace(/\s+/g, " ").trim();
  const callee = text.match(/^[\w.]+/)?.[0] ?? text;
  if (!AUTH_NAME_RE.test(callee) || (SWITCH_NAME_RE.test(callee) && !DEMAND_NAME_RE.test(callee))) return { text };
  if (/role/i.test(callee)) {
    const literals = [...text.matchAll(/["'`]([^"'`]+)["'`]/g)].map((m) => m[1]!);
    if (literals.length > 0) return { text, roles: literals };
  }
  if (SCHEME_NAME_RE.test(callee)) return { text, schemes: [callee] };
  return { text, policies: [callee] };
}

/**
 * The functions a route's middleware texts name: `auth.SessionRequired(db)` → `auth.SessionRequired`, a bare
 * `authRequired` → itself. An inline closure, a conversion and a value that is no name are left out.
 */
export function middlewareCallees(texts: readonly string[]): string[] {
  const out: string[] = [];
  for (const text of texts) {
    const m = /^([A-Za-z_][\w.]*)\s*(\(|$)/.exec(text.trim());
    const name = m?.[1];
    // `mws...` spreads a list: no function of that name.
    if (!name || name.endsWith(".") || name === "func" || NOT_A_FUNCTION.has(name) || TRANSPARENT_WRAPPERS.has(name) || out.includes(name)) continue;
    out.push(name);
  }
  return out;
}

/** A call that says its argument IS the handler: gin-contrib/timeout's `timeout.WithHandler(h)`, `http.HandlerFunc(h)`. */
const STATES_HANDLER_RE = /(?:^|\.)(?:With)?Handler(?:Func)?$/;
/** A name that is a value, never a function: `nil`, `true`. */
const NOT_A_FUNCTION = new Set(["nil", "true", "false", "iota"]);
const CALL_SHAPE_RE = /^([\w.]+)\s*\(([\s\S]*)\)$/;

/**
 * The handler an argument names, unwrapping middleware applied inline:
 * `auth(h)` → handler `h` guarded by `auth`; `http.HandlerFunc(h)` → `h`;
 * `timeout.New(timeout.WithTimeout(5*time.Second), timeout.WithHandler(h.Ping))` → `h.Ping` guarded by
 * `timeout.New(…)`. Inside a wrapper the handler is the one function value its arguments hold, searched through
 * nested calls (`otelhttp.NewHandler(http.HandlerFunc(h), "x")`); an option that says it takes the handler
 * (`WithHandler`) names it among several values. Two candidates and none stated (`chain(h.A, h.B)`) is no handler.
 * An inline closure (`func(c *gin.Context) {`) has no name. A call that is neither a guard nor a conversion and whose
 * only arguments are variables (`handlers.GetClubs(db)`) is a handler FACTORY: the function it names is the handler
 * (it builds the closure), and its arguments are never one — `db` is not.
 */
function unwrapHandler(arg: string, isValue?: (name: string) => boolean): { handler: string | null; guards: GuardAttr[] } {
  const cur = arg.trim();
  if (/^[\w.]+$/.test(cur)) return { handler: cur, guards: [] };
  const top = CALL_SHAPE_RE.exec(cur);
  if (!top) return { handler: null, guards: [] };
  /** Function values found, with the calls wrapping each (outermost first) and whether a call says it is the handler. */
  const found: Array<{ name: string; wrappers: Array<{ callee: string; text: string }>; stated: boolean }> = [];
  /** Factories: the calls whose variable arguments built the handler, kept as the handler only when nothing else is one. */
  const factories: Array<{ name: string; wrappers: Array<{ callee: string; text: string }> }> = [];
  const visit = (inner: string, wrappers: Array<{ callee: string; text: string }>, stated: boolean, depth: number): void => {
    for (const a of parseArgs(`(${inner})`, 0).args) {
      if (STRING_RE.test(a)) continue;
      if (/^[A-Za-z_][\w.]*$/.test(a)) {
        if (NOT_A_FUNCTION.has(a)) continue;
        const own = wrappers[wrappers.length - 1]!.callee;
        if (isValue?.(a) && !stated && !TRANSPARENT_WRAPPERS.has(own) && !namesGuard(own)) {
          if (!factories.some((f) => f.name === own)) factories.push({ name: own, wrappers: wrappers.slice(0, -1) });
          continue;
        }
        found.push({ name: a, wrappers, stated });
        continue;
      }
      const call = depth < 4 ? CALL_SHAPE_RE.exec(a) : null;
      if (call) visit(call[2]!, [...wrappers, { callee: call[1]!, text: a }], stated || STATES_HANDLER_RE.test(call[1]!), depth + 1);
    }
  };
  visit(top[2]!, [{ callee: top[1]!, text: cur }], STATES_HANDLER_RE.test(top[1]!), 1);
  const stated = found.filter((f) => f.stated);
  const pick = stated.length > 0 ? (stated.length === 1 ? stated[0]! : null) : found.length === 1 ? found[0]! : null;
  if (found.length === 0 && factories.length === 1) {
    const factory = factories[0]!;
    return { handler: factory.name, guards: factory.wrappers.filter((w) => !TRANSPARENT_WRAPPERS.has(w.callee)).map((w) => classifyGuard(w.text)) };
  }
  // The wrappers around the handler are middleware; a transparent conversion or an option naming the handler is not.
  const isGuard = (w: { callee: string }): boolean => !TRANSPARENT_WRAPPERS.has(w.callee) && !(STATES_HANDLER_RE.test(w.callee) && w.callee !== top[1]);
  const guards = (pick ? pick.wrappers : [{ callee: top[1]!, text: cur }]).filter(isGuard).map((w) => classifyGuard(w.text));
  return { handler: pick?.name ?? null, guards };
}

/** Whether a callee's name says it wraps a handler (`WithHandler`, `HandlerFunc`) rather than builds one. */
function namesGuard(callee: string): boolean {
  return STATES_HANDLER_RE.test(callee);
}

/** A parameter or variable whose type says it holds a function: it may be a handler, so it is never judged a plain value. */
const FUNC_TYPE_RE = /Handler|^func\b|Middleware|Func\b/;

/**
 * The names the file declares as variables holding data — parameters (`db *sql.DB`), `var db …`, `db := open()` —
 * so an argument of a handler-building call (`handlers.GetClubs(db)`) can be told from a handler value. A name a
 * `func` declares, a parameter of function type and a local assigned a closure or another name are not values.
 */
function declaredValues(lines: readonly string[]): Set<string> {
  const found = new Set<string>();
  const functions = new Set<string>();
  const notValues = new Set<string>();
  for (const line of lines) {
    const fn = /^func\s*(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*[[(]/.exec(line);
    if (fn) {
      functions.add(fn[1]!);
      let open = line.indexOf("(");
      // A method's receiver group comes first; the parameters are the group after the name.
      if (/^func\s*\(/.test(line)) {
        const recv = /^func\s*\(\s*([A-Za-z_]\w*)\s+\*?[A-Za-z_]/.exec(line);
        // Kept apart from the values: a receiver handed on bare may itself be the handler; only `x.field` reads it.
        if (recv) found.add(`recv ${recv[1]!}`);
        open = line.indexOf("(", line.indexOf(")") + 1);
      }
      const params = open >= 0 ? parseArgs(line, open).args : [];
      const typed = params.some((a) => /\s/.test(a.trim()));
      for (const a of params) {
        const tokens = a.trim().split(/\s+/);
        if (tokens.length >= 2) {
          const type = tokens.slice(1).join(" ");
          (FUNC_TYPE_RE.test(type) ? notValues : found).add(tokens[0]!);
        } else if (typed && /^[A-Za-z_]\w*$/.test(tokens[0]!)) found.add(tokens[0]!);
      }
      continue;
    }
    const decl = /^\s*var\s+([A-Za-z_]\w*)\s+(\S.*?)(?:\s*=.*)?$/.exec(line);
    if (decl) (FUNC_TYPE_RE.test(decl[2]!) ? notValues : found).add(decl[1]!);
    // `db := open()`, `db, err := sql.Open(…)`: every name on the left; a closure, another name or a handler-building call is no value.
    const assign = /^\s*([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:=\s*(.*)$/.exec(line);
    if (assign) {
      const fnLike = /^(?:func\b|&?[\w.]+\s*$|[\w.]*(?:[Hh]andler|Func)\w*\s*\()/.test(assign[2]!.trim());
      for (const name of assign[1]!.split(",").map((n) => n.trim())) (fnLike ? notValues : found).add(name);
    }
  }
  for (const name of [...functions, ...notValues]) found.delete(name);
  return found;
}

/**
 * The names the file declares as struct fields (`db *sql.DB` inside `type Server struct {`), so `s.db` handed to a
 * handler-building call can be told from a method value `s.Ping`.
 */
function structFieldNames(lines: readonly string[]): Set<string> {
  const fields = new Set<string>();
  let inStruct = false;
  let depth = 0;
  for (const line of lines) {
    if (!inStruct) {
      if (/^\s*type\s+\w+(?:\[[^\]]*\])?\s+struct\s*\{\s*$/.test(line)) inStruct = true;
      continue;
    }
    if (depth === 0 && /^\s*\}/.test(line)) {
      inStruct = false;
      continue;
    }
    const m = /^\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s+(\S.*)$/.exec(line);
    // A field holding a function may be the handler itself.
    if (m && depth === 0 && /^[*[\w(]/.test(m[2]!) && !FUNC_TYPE_RE.test(m[2]!)) for (const n of m[1]!.split(",")) fields.add(n.trim());
    for (const ch of line) depth += ch === "{" ? 1 : ch === "}" ? -1 : 0;
  }
  return fields;
}

/** Method names the file declares (`func (s *Server) Ping(` → `Ping`). */
function methodNames(lines: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const line of lines) {
    const m = /^func\s*\([^)]*\)\s*([A-Za-z_]\w*)\s*[[(]/.exec(line);
    if (m) out.add(m[1]!);
  }
  return out;
}

/** `h := &handler.WebHandler{` / `h = pkg.Handler{` — a local assigned a composite literal (match ends at its `{`). */
const COMPOSITE_LOCAL_RE = /^\s*(\w+)\s*:?=\s*&?[A-Za-z_][\w.]*\s*\{/;

/**
 * The concrete types the function fields of a composite literal return
 * (`func() CObject { return &models.Club{} }` → `models.Club`), read from its
 * opening brace at (`row`, `col`) to the matching close, at most 40 lines.
 */
function literalReturnTypes(lines: readonly string[], row: number, col: number): string[] {
  let depth = 0;
  let text = "";
  for (let r = row; r < Math.min(lines.length, row + 40); r++) {
    const line = r === row ? lines[r]!.slice(col) : lines[r]!;
    let end = -1;
    for (let k = 0; k < line.length; k++) {
      const ch = line[k]!;
      if (ch === "{") depth++;
      else if (ch === "}" && --depth === 0) {
        end = k;
        break;
      }
    }
    text += `${end >= 0 ? line.slice(0, end) : line}\n`;
    if (end >= 0) break;
  }
  return [...new Set([...text.matchAll(/\breturn\s+&?([A-Za-z_][\w.]*)\s*\{/g)].map((m) => m[1]!))];
}

/** The `{` at (row, column) → where its `}` stands (0-based); null for one that never closes before the next top-level `func`. */
type BraceEnds = (row: number, column: number) => { row: number; column: number } | null;

/** Pairs the braces of a whole file in one pass, on the first question: hundreds of closures in one function share it. */
function braceEnds(code: readonly string[]): BraceEnds {
  let ends: Map<string, { row: number; column: number }> | null = null;
  return (row, column) => {
    if (!ends) {
      ends = new Map();
      let open: string[] = [];
      for (let r = 0; r < code.length; r++) {
        const text = code[r]!;
        if (open.length > 0 && /^func\b/.test(text)) open = [];
        for (let c = 0; c < text.length; c++) {
          if (text[c] === "{") open.push(`${r}:${c}`);
          else if (text[c] === "}" && open.length > 0) ends.set(open.pop()!, { row: r, column: c });
        }
      }
    }
    return ends.get(`${row}:${column}`) ?? null;
  };
}

/**
 * Where the closure registered on line `row` opens and ends: the `{` after its
 * `func(…)` signature, on that line or one of the next few, to the matching
 * close (row indexes, 0-based).
 */
function closureSpan(lines: readonly string[], row: number, endOf: BraceEnds): { row: number; column: number; endRow: number; endColumn: number } | null {
  for (let r = row; r < Math.min(lines.length, row + 12); r++) {
    const m = /\bfunc\s*\([^)]*\)[^{]*\{/.exec(lines[r]!);
    if (!m) continue;
    const column = m.index + m[0].length - 1;
    const end = endOf(r, column);
    return end && { row: r, column, endRow: end.row, endColumn: end.column };
  }
  return null;
}

/**
 * The calls of a route's closure, from behind its `{` to its `}` (rows and columns from 0), with what follows in the same
 * statement on that line: `}).Bind(Quiet())` is the route's too, `}); serve()` the registering function's. Supplied by the
 * plugin, which owns the call patterns.
 */
export type ClosureCalls = (begin: { row: number; column: number }, end: { row: number; column: number }) => CallInfo[];

/** `{ middlewareCalls }` when the texts name a function, else nothing (the field is optional). */
function middlewareNames(texts: readonly string[]): { middlewareCalls?: string[] } {
  const names = middlewareCallees(texts);
  return names.length > 0 ? { middlewareCalls: names } : {};
}

/**
 * Go muxers and framework registrars. A per-line rule loop first tests one alternation of the words every rule names
 * after a `.` and skips the line otherwise. A handler-building call's argument is a value (so the factory is the
 * handler) when it is a name the ENCLOSING function declares — parameter, receiver, local — or a package `var`, or
 * `x.y` where `x` is such a value, `y` a struct field the file declares and no method of the file is named `y`
 * (`handlers.List(s.db)`; `s.Ping` stays a method value); the set is per function (`valuesAt`), never file-wide.
 * `RouteInfo.middlewareCalls` lists the functions a router's middleware registration names (`Group("/x",
 * auth.Require(db))`, `Use(mw)`, chi `With(mw)`, a forge's `Group("/x", func() { … }, mw)` — the middleware of the route's own group only); the linker resolves
 * them as it resolves a handler, and a flow whose witness leaves the route through one carries `viaMiddleware`.
 *
 * @param code - The same lines with strings and comments blanked, where a brace is one of the code's
 */
export function extractGoRoutes(lines: string[], facts?: RouteFact[], closureCalls?: ClosureCalls, code: readonly string[] = lines): RouteInfo[] {
  const routes: RouteInfo[] = [];
  // Echo's `Group.Add` writes `g.prefix + path`: a path without a leading slash is glued to the group's
  // last segment (`u.GET("s")` under `/users` is `/userss`), where gin and fiber insert the slash.
  const echoFile = lines.some((l) => l.includes("labstack/echo"));
  /** Routes an inline closure handles. */
  const inlineRoutes: RouteInfo[] = [];
  let lastInline = false;
  /** Inline routes whose router takes the handler first (Echo): what follows the closure is middleware. */
  const handlerFirstRoutes = new Map<RouteInfo, { inherited: GuardAttr[]; own: GuardAttr[] }>();
  let lastHandlerFirst = false;
  /** Router variables in scope; those rooted at the function's router parameter map to true. */
  const routerVars = new Map<string, boolean>();
  /** Router variable → composed path prefix (Group / PathPrefix chains). */
  const varPrefix = new Map<string, string>();
  /** Router variable → middleware chain accumulated so far (Use + Group args). */
  const varGuards = new Map<string, GuardAttr[]>();
  /** Open chi Route/Group blocks: prefix + block-scoped Use apply until depth drops below entry. */
  const routeStack: RouteBlock[] = [];
  /**
   * A block whose closure opens and closes on the line being read (`r.Route("/clubs", func(r chi.Router) { r.Post("/", h) })`):
   * it scopes the registration in its body, and is dropped before the next line.
   */
  let lineBlock: RouteBlock | null = null;
  let depth = 0;
  /** The middleware each route was registered with, for the group middleware read after it. */
  const guardsOf = new Map<RouteInfo, { inherited: GuardAttr[]; own: GuardAttr[] }>();

  const stackPrefix = (): string => routeStack.map((s) => s.prefix).join("");
  const prefixOf = (recv: string): string => stackPrefix() + (varPrefix.get(recv) ?? "");
  const inheritedOf = (recv: string): GuardAttr[] => [
    ...(varGuards.get(recv) ?? []),
    ...routeStack.flatMap((s) => s.guards),
  ];

  const push = (
    path: string,
    method: string | null,
    handler: string | null | undefined,
    line: number,
    inherited: GuardAttr[],
    own: GuardAttr[],
    recv?: string,
  ): void => {
    const holes = registrarFn ? [...pathHoles].filter((h) => path.split("/").includes(h)) : [];
    const route: RouteInfo = {
      path,
      httpMethod: method,
      kind: "api",
      handler: handler || null,
      calls: [],
      middleware: [...inherited, ...own].map((g) => g.text),
      ...middlewareNames([...inherited, ...own].map((g) => g.text)),
      line,
      // Registered on the function's router parameter: the path is relative to wherever it is passed.
      ...(recv && routerVars.get(recv) && currentFn ? { owner: `fn:${currentFn}` } : {}),
      ...(holes.length > 0 ? { registrar: registrarFn!, registrarHoles: holes.map((hole) => ({ hole })) } : {}),
    };
    const built = handler ? builtTypes.get(/^(\w+)\.\w+$/.exec(handler)?.[1] ?? "") : undefined;
    if (built) route.handlerTypes = built;
    const auth = buildAuth(inherited.filter(isAuthGuard), own.filter(isAuthGuard));
    if (auth) route.auth = auth;
    routes.push(route);
    if (routeStack.length > 0) guardsOf.set(route, { inherited, own });
    if (lastInline) inlineRoutes.push(route);
    if (lastInline && lastHandlerFirst) handlerFirstRoutes.set(route, { inherited, own });
  };

  /**
   * A forge names a group's middleware after its closure (`m.Group("/clubs", func() { … }, reqStaff, loadClub())`): read
   * where the closure closes, it runs before every route and every handed-on router written inside, after what the
   * routers around the group run.
   */
  const guardBlock = (block: RouteBlock, texts: readonly string[]): void => {
    const added = groupGuards(texts);
    if (added.length === 0) return;
    for (const route of routes.slice(block.routesFrom)) {
      const guards = guardsOf.get(route);
      if (!guards) continue;
      const inherited = [...guards.inherited.slice(0, block.outer), ...added, ...guards.inherited.slice(block.outer)];
      guardsOf.set(route, { inherited, own: guards.own });
      const first = handlerFirstRoutes.get(route);
      if (first) first.inherited = inherited;
      const texts = [...inherited, ...guards.own].map((g) => g.text);
      route.middleware = texts;
      Object.assign(route, middlewareNames(texts));
      const auth = buildAuth(inherited.filter(isAuthGuard), guards.own.filter(isAuthGuard));
      if (auth) route.auth = auth;
    }
    for (const fact of facts?.slice(block.factsFrom) ?? []) {
      if (fact.kind !== ROUTER_CALL) continue;
      const call = fact.data as RouterCall;
      call.guards = [...call.guards.slice(0, block.outer), ...added, ...call.guards.slice(block.outer)];
    }
  };
  /** Reads past line `row`: the blocks whose closure closes on it end, each with the middleware written after its `}`. */
  const passLine = (row: number): void => {
    const line = lines[row]!;
    const before = depth;
    depth += braceDelta(line);
    while (routeStack.length > 0) {
      const block = routeStack[routeStack.length - 1]!;
      const closedAt = line.includes("}") ? closeOf(line, before - block.depth) : -1;
      if (closedAt < 0 && depth >= block.depth) return;
      routeStack.pop();
      if (closedAt >= 0 && /^\s*,/.test(line.slice(closedAt + 1))) guardBlock(block, trailingArgs(lines, row, closedAt + 1));
    }
  };

  /**
   * Registration args after the path. Most routers run them in order, so the handler is the last and the rest is
   * middleware (gin, fiber, a forge's macaron); Echo declares `GET(path, h, m...)`, the handler first
   * (`handlerFirst`).
   */
  const splitHandler = (rest: string[], handlerFirst = false): { handler: string | null; guards: GuardAttr[] } => {
    lastHandlerFirst = handlerFirst;
    if (rest.length === 0) return { handler: null, guards: [] };
    const handlerArg = handlerFirst ? rest[0]! : rest[rest.length - 1]!;
    // A string literal between path and handler is a client call's content
    // type, not middleware (`client.Post("/api", "application/json", body)`).
    const guards = (handlerFirst ? rest.slice(1) : rest.slice(0, -1)).filter((a) => !STRING_RE.test(a)).map(classifyGuard);
    const own = unwrapHandler(handlerArg, isValue);
    // An inline closure (`router.GET("/albums/:uid", func(c *gin.Context) {`)
    // has no name of its own: the route carries its body's calls (below).
    lastInline = !own.handler && /^func\s*\(/.test(handlerArg.trim());
    return { handler: own.handler, guards: [...guards, ...own.guards] };
  };
  /** The top-level function the current line is in (`func GetAlbum(router *gin.RouterGroup) {`). */
  let currentFn: string | null = null;
  /** `currentFn` until its closing brace or the next top-level `var`: a closure below it is not its body. */
  let registrarFn: string | null = null;
  /** The `{name}`s the line being read writes into a path from a method call: fixed at registration, no request parameter. */
  const pathHoles = new Set<string>();
  /**
   * Locals built as a composite literal whose function fields return a concrete
   * type: `h := &handler.WebHandler{EmptyStruct: func() handler.CObject { return &models.Club{} }}`
   * → `h` works on `models.Club` (`RouteInfo.handlerTypes` of a route `h.ReadOneWeb` serves).
   */
  const builtTypes = new Map<string, string[]>();
  /** The current function returns the router it builds. */
  let returnsRouter = false;

  const constants = stringConstants(lines);
  /** The row of the line being read; a registration read after the loop takes its route's own line instead. */
  let curRow = 0;
  /** Rows where a top-level `func` starts: a function's locals and parameters are its own, never another function's. */
  const fnRows = lines.flatMap((l, r) => (/^func\b/.test(l) ? [r] : []));
  const segmentValues = new Map<number, Set<string>>();
  const mergedValues = new Map<number, Set<string>>();
  /** A name some `func` of the file declares is a function, never a value. */
  const fileFunctions = new Set(lines.flatMap((l) => {
    const m = /^func\s*(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*[[(]/.exec(l);
    return m ? [m[1]!] : [];
  }));
  let packageValues: Set<string> | undefined;
  let fieldNames: Set<string> | undefined;
  let methods: Set<string> | undefined;
  const valuesAt = (row: number): Set<string> => {
    if (!packageValues) packageValues = declaredValues(lines.filter((l) => /^var\s/.test(l)));
    let start = -1;
    for (const r of fnRows) if (r <= row) start = r;
    if (start < 0) return packageValues;
    let seg = segmentValues.get(start);
    if (!seg) {
      const end = fnRows.find((r) => r > start) ?? lines.length;
      seg = declaredValues(lines.slice(start, end));
      segmentValues.set(start, seg);
    }
    let merged = mergedValues.get(start);
    if (!merged) {
      merged = new Set([...packageValues, ...seg]);
      for (const name of fileFunctions) merged.delete(name);
      mergedValues.set(start, merged);
    }
    return merged;
  };
  const isValueAt = (row: number) => (name: string): boolean => {
    const values = valuesAt(row);
    if (values.has(name)) return true;
    // `s.db`: a field of a value in scope that the file declares as a field and no method of its name.
    const dotted = /^([A-Za-z_]\w*)\.([A-Za-z_]\w*)$/.exec(name);
    if (!dotted || !(values.has(dotted[1]!) || values.has(`recv ${dotted[1]!}`))) return false;
    fieldNames ??= structFieldNames(lines);
    methods ??= methodNames(lines);
    return fieldNames.has(dotted[2]!) && !methods.has(dotted[2]!);
  };
  const isValue = (name: string): boolean => isValueAt(curRow)(name);
  /** Names the file's imports bind: `config` in `config.ApiUri` is a package. */
  const imports = extractGoImports(lines);
  const packages = new Set(imports.flatMap((i) => i.specifiers));
  /**
   * Names bound to net/http: its `http.Get` / `http.Post(url, contentType, body)`
   * are client requests, never a registration (`http.Handle` / `HandleFunc` are).
   */
  const clientPackages = new Set(imports.filter((i) => i.source === "net/http").flatMap((i) => i.specifiers));
  /** A verb called on an HTTP client, not a router: `http.Post(…)`, `apiClient.Get(…)`. */
  const isClientReceiver = (recv: string): boolean =>
    !routerVars.has(recv) && !packageRouters.has(recv) && (clientPackages.has(recv) || /^\w*[Cc]lient$/.test(recv));
  /**
   * A group prefix held in another package's constant — `config.ApiUri`,
   * `conf.BaseUri(config.ApiUri)`, `config.ApiUri + "/x"` — as a `${config.ApiUri}`
   * hole the project pass fills from that package (`goRouterFnResolver`).
   */
  const packageValue = (arg: string | undefined): string | null => {
    let a = arg?.trim() ?? "";
    const wrapped = /^[A-Za-z_][\w.]*\.(?:Base\w*|\w*Prefix\w*)\s*\(\s*([\s\S]+?)\s*\)$/.exec(a);
    if (wrapped) a = wrapped[1]!;
    const m = /^([A-Za-z_]\w*)\.([A-Za-z_]\w*)(?:\s*\+\s*["'`](\/[^"'`]*)["'`])?$/.exec(a);
    return m && packages.has(m[1]!) ? `\${${m[1]}.${m[2]}}${m[3] ?? ""}` : null;
  };
  /** The names the file binds to Echo: `echo`, for `github.com/labstack/echo/v4` (its last segment is the version). */
  const echoPackages = new Set(imports.filter((i) => ECHO_IMPORT_RE.test(i.source)).flatMap((i) =>
    i.specifiers.map((name) => (/^v\d+$/.test(name) ? i.source.split("/").slice(-2)[0]! : name))));
  /** Router variable → whether it is an Echo router, as its declared type or constructor states. */
  const echoVars = new Map<string, boolean>();
  /** A router type or constructor text (`*echo.Group`, `echo.New(`) → whether its package is Echo. */
  const echoTyped = (text: string): boolean => echoPackages.has(/(\w+)\s*\.\s*\w+\s*\(?$/.exec(text.trim())?.[1] ?? "");
  // A receiver whose type the file does not state is Echo's only when Echo is the one router library imported.
  const echoOnly = echoPackages.size > 0 && !imports.some((i) => OTHER_ROUTER_IMPORT_RE.test(i.source));
  /** Echo takes the handler first: `e.GET(path, h, m...)`. */
  const isEchoRouter = (recv: string): boolean => echoVars.get(recv) ?? echoOnly;
  /** Package-level router variables: `var APIv1 *gin.RouterGroup`, set in one file and handed on in another. */
  const packageRouters = new Set<string>();
  for (const l of lines) {
    const v = /^var\s+([A-Za-z_]\w*)\s+\*?((?:gin\.(?:RouterGroup|Engine|IRoutes|IRouter)|echo\.(?:Echo|Group)|chi\.(?:Router|Mux)|mux\.Router|fiber\.(?:App|Router)))\b/.exec(l);
    if (v) {
      packageRouters.add(v[1]!);
      echoVars.set(v[1]!, echoTyped(v[2]!));
    }
  }
  /**
   * The arguments of the call whose `(` sits at `open` on row `row`, read on over the next lines when the call
   * spans them (`r.GET("/ping", timeout.New(` … `))`). An inline closure's body is never read as arguments.
   */
  const callArgs = (row: number, open: number): string[] => {
    const first = parseArgs(lines[row]!, open);
    const opensClosure = (args: string[]): boolean => /^func\s*\(/.test(args[args.length - 1] ?? "");
    if (first.closed || opensClosure(first.args)) return first.args;
    let call = lines[row]!.slice(open).trimEnd();
    for (let k = row + 1; k < Math.min(lines.length, row + 12); k++) {
      const next = lines[k]!.trim();
      // Joined as written on one line: no space after `(`, no trailing comma before `)`.
      if (/^\)/.test(next)) call = call.replace(/,$/, "") + next;
      else call += (/\($/.test(call) ? "" : " ") + next;
      const joined = parseArgs(call, 0);
      if (joined.closed) return joined.args;
      if (opensClosure(joined.args)) return joined.args;
    }
    return first.args;
  };
  const literal = (arg: string | undefined): string | null => {
    // `apiBase + "/matches"` / `apiBase` on a constant the file declares: the constant is part of the path.
    const onConst = arg?.trim().match(CONST_PLUS_PATH_RE);
    const base = onConst ? constants.get(onConst[1]!) : undefined;
    if (base !== undefined && base.startsWith("/")) return onConst![2] === undefined ? base : joinPrefix(base, onConst![2]!);
    const m = arg?.match(STRING_RE) ?? arg?.match(BASE_PLUS_PATH_RE) ?? arg?.match(BASE_WRAPPED_RE);
    if (m) return m[1]!;
    // `"/folders/" + root`: the variable is a segment the caller fills.
    const tail = arg?.match(PATH_PLUS_VAR_RE);
    return tail ? `${tail[1]}{${tail[2]}}` : concatenatedPath(arg, pathHoles);
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const lineNo = i + 1;
    lastInline = false;
    lastHandlerFirst = false;
    curRow = i;
    pathHoles.clear();
    if (/^(?:\}|var\b)/.test(line)) registrarFn = null;
    if (lineBlock) {
      routeStack.splice(routeStack.indexOf(lineBlock), 1);
      lineBlock = null;
      while (routeStack.length > 0 && depth < routeStack[routeStack.length - 1]!.depth) routeStack.pop();
    }

    const fnDecl = line.match(/^func\s+(?:\((?:\w+\s+)?\*?(\w+)(?:\[[^\]]*\])?\)\s*)?(\w+)\s*[[(]/); // `[` — a generic func's type parameters
    if (fnDecl) {
      // A method is its receiver type's: `func (h *FileMigratorWeb) RegisterRoutes(g *echo.Group)` → FileMigratorWeb.RegisterRoutes.
      currentFn = fnDecl[1] ? `${fnDecl[1]}.${fnDecl[2]!}` : fnDecl[2]!;
      registrarFn = currentFn;
      routerVars.clear();
      builtTypes.clear();
      // `func Routes() *web.Router {`: the router it builds is mounted wherever a caller mounts the result.
      returnsRouter = /\)\s*\*?(?:\w+\.)?(?:Router|Mux|ServeMux|Engine|Echo|App|Handler)\s*\{\s*$/.test(line);
      const params = line.slice(fnDecl.index! + fnDecl[0].length - 1);
      for (const m of params.slice(0, params.indexOf(")") + 1 || undefined).matchAll(ROUTER_PARAM_RE)) {
        routerVars.set(m[1]!, true);
        echoVars.set(m[1]!, echoTyped(m[0].slice(m[1]!.length)));
        varPrefix.delete(m[1]!);
        varGuards.delete(m[1]!);
      }
    }
    const composite = COMPOSITE_LOCAL_RE.exec(line);
    if (composite) {
      const types = literalReturnTypes(lines, i, composite.index + composite[0].length - 1);
      if (types.length > 0) builtTypes.set(composite[1]!, types);
      else builtTypes.delete(composite[1]!);
    }

    // Every registration, group, middleware and router-building pattern below names one of these words after a `.`
    // (or builds a router by one of these constructors): a line without them is read only for a router handed on.
    if (!ROUTE_WORD_RE.test(line) && !(facts && (routerVars.size > 0 || packageRouters.size > 0) && line.includes("("))) {
      passLine(i);
      continue;
    }

    const builtEngine = line.match(ENGINE_RE);
    const engine = builtEngine ?? line.match(PROJECT_ROUTER_RE);
    if (engine) {
      routerVars.set(engine[1]!, returnsRouter);
      // A project's own router (`web.NewRouter()`) is not Echo's.
      echoVars.set(engine[1]!, builtEngine ? echoTyped(engine[0].slice(engine[0].indexOf("=") + 1)) : false);
    }

    const subMatch = line.match(SUBROUTER_RE);
    const subPrefix = subMatch ? literal(subMatch[3]) : null;
    const sub = subPrefix !== null ? subMatch : null;
    if (sub && routerVars.has(sub[2]!)) routerVars.set(sub[1]!, routerVars.get(sub[2]!)!);
    if (sub) {
      varPrefix.set(sub[1]!, (varPrefix.get(sub[2]!) ?? "") + subPrefix!);
      varGuards.set(sub[1]!, [...(varGuards.get(sub[2]!) ?? [])]);
    }
    const group = sub ? null : line.match(GROUP_RE);
    if (group) {
      const { args } = parseArgs(line, group.index! + group[0].length - 1);
      const prefix = packageValue(args[0]) ?? literal(args[0]);
      if (prefix !== null) {
        if (routerVars.has(group[2]!)) routerVars.set(group[1]!, routerVars.get(group[2]!)!);
        echoVars.set(group[1]!, isEchoRouter(group[2]!));
        varPrefix.set(group[1]!, (varPrefix.get(group[2]!) ?? "") + prefix);
        varGuards.set(group[1]!, [...(varGuards.get(group[2]!) ?? []), ...args.slice(1).map(classifyGuard)]);
        // `APIv1 = router.Group(…)` assigning a package-level variable: other files of the package hand it on.
        if (facts && !/:=/.test(line.slice(0, group.index! + group[0].length)) && /^\s*[A-Za-z_]\w*\s*=/.test(line)) {
          const rv: RouterVar = { name: group[1]!, prefix: joinPrefix(prefixOf(group[1]!), ""), guards: inheritedOf(group[1]!) };
          facts.push({ kind: ROUTER_VAR, line: lineNo, data: rv });
        }
      }
    }

    const chiBlock = group ? null : line.match(CHI_BLOCK_RE);
    /** chi's `Route("/p", func(r) {…})` and `Group(func(r) {…})`; a forge's `Group("/p", func() {…}, mw…)`. */
    let block: { prefix: string; closed: boolean; after: string[] } | null = null;
    if (chiBlock) {
      const { args, closed } = parseArgs(line, chiBlock.index! + chiBlock[0].length - 1);
      const prefixed = chiBlock[2] === "Route" || (literal(args[0]) !== null && /^func\s*\(/.test(args[1] ?? ""));
      const prefix = prefixed ? literal(args[0]) : "";
      const body = args[prefixed ? 1 : 0];
      // A one-line closure is a block when it names its prefix or takes the router (`func(r chi.Router)`), never `func()`.
      const takesRouter = closed ? prefixed || /^func\s*\(\s*\w/.test(body ?? "") : true;
      if (prefix !== null && body && /^func\s*\(/.test(body) && takesRouter) block = { prefix, closed, after: args.slice(prefixed ? 2 : 1) };
    }
    // The whole closure on this line (`r.Route("/clubs", func(r chi.Router) { r.Post("/", h) })`): what the line registers
    // after it opens sits in its body. It never pops by depth, only before the next line. A registration written before
    // the block on the line (`r.Get("/a", h); r.Route(…)`) is read instead, outside it, so the block is not opened.
    if (block?.closed && !REGISTRATION_CALL_RE.test(line.slice(0, chiBlock!.index!))) {
      lineBlock = { depth: -Infinity, prefix: block.prefix, guards: groupGuards(block.after), outer: 0, routesFrom: routes.length, factsFrom: 0 };
      routeStack.push(lineBlock);
    }

    // `r.Mount("/api/v1", apiv1.Routes())`: the routes the callee's returned router holds, served under the prefix.
    const mount = facts ? line.match(MOUNT_CALL_RE) : null;
    if (mount && routerVars.has(mount[1]!)) {
      const call: RouterCall = { callee: mount[3]!, prefix: joinPrefix(prefixOf(mount[1]!), mount[2]!), relative: routerVars.get(mount[1]!)!, guards: inheritedOf(mount[1]!) };
      facts!.push({ kind: ROUTER_CALL, line: lineNo, ...(currentFn ? { owner: currentFn } : {}), data: call });
    }

    const use = line.match(USE_RE);
    if (use) {
      const { args } = parseArgs(line, use.index! + use[0].length - 1);
      const guards = args.map(classifyGuard);
      // A `Use` inside a one-line closure guards that closure only; one written before it guards the enclosing block.
      const scope = lineBlock !== null && use.index! < chiBlock!.index! ? routeStack.length - 2 : routeStack.length - 1;
      if (scope >= 0) routeStack[scope]!.guards.push(...guards);
      else varGuards.set(use[1]!, [...(varGuards.get(use[1]!) ?? []), ...guards]);
      // With a one-line block on the line, a registration may follow the `Use`.
      if (!lineBlock) {
        depth += braceDelta(line);
        continue;
      }
    }

    if (block && !block.closed) {
      // The block body sits one brace deeper than the current depth.
      routeStack.push({
        depth: depth + braceDelta(line),
        prefix: block.prefix,
        guards: [],
        outer: inheritedOf(chiBlock![1]!).length,
        routesFrom: routes.length,
        factsFrom: facts?.length ?? 0,
      });
      depth += braceDelta(line);
      continue;
    }

    // A forge: `m.Combo("/forks").Get(repo.ListForks).Post(mw, repo.CreateFork)`, possibly over several lines.
    const combo = line.match(COMBO_RE);
    if (combo) {
      let text = line;
      for (let k = i + 1; k < Math.min(lines.length, i + 12) && (/\.\s*$/.test(text) || /^\s*\./.test(lines[k]!)); k++) text += " " + lines[k]!.trim();
      const { args, end } = parseArgs(text, combo.index! + combo[0].length - 1);
      const path = literal(args[0]);
      if (path !== null) {
        const recv = combo[1]!;
        const comboGuards = args.slice(1).filter((a) => !STRING_RE.test(a)).map(classifyGuard);
        CHAIN_VERB_RE.lastIndex = end;
        for (const v of text.matchAll(CHAIN_VERB_RE)) {
          if (v.index! < end) continue;
          const { args: vargs } = parseArgs(text, v.index! + v[0].length - 1);
          const { handler, guards } = splitHandler(vargs);
          const method = v[1] === "Any" ? null : ownValue(HTTP_VERBS_TITLE, v[1]!)!;
          push(joinPrefix(prefixOf(recv), path), method, handler, lineNo, inheritedOf(recv), [...comboGuards, ...guards], recv);
        }
        passLine(i);
        continue;
      }
    }
    // gorilla: `r.Methods("GET").Path("/matches/{id}").HandlerFunc(h)` — verbs, path and handler as chained calls.
    const chain = line.match(GORILLA_CHAIN_RE);
    if (chain && routerVars.has(chain[1]!)) {
      let text = line;
      for (let k = i + 1; k < Math.min(lines.length, i + 8) && (/\.\s*$/.test(text) || /^\s*\./.test(lines[k]!)); k++) text += " " + lines[k]!.trim();
      const pathCall = /\.\s*Path\s*\(/.exec(text);
      const handlerCall = /\.\s*Handler(?:Func)?\s*\(/.exec(text);
      const path = pathCall ? literal(parseArgs(text, pathCall.index + pathCall[0].length - 1).args[0]) : null;
      if (path !== null && path.startsWith("/") && handlerCall) {
        const recv = chain[1]!;
        const methodsArg = /\.\s*Methods\s*\(([^)]*)\)/.exec(text)?.[1] ?? "";
        const verbs = verbsNamed(methodsArg);
        const { handler, guards } = splitHandler(parseArgs(text, handlerCall.index + handlerCall[0].length - 1).args);
        const full = joinPrefix(prefixOf(recv), path);
        if (verbs.length > 0) for (const v of verbs) push(full, v, handler, lineNo, inheritedOf(recv), guards, recv);
        else push(full, null, handler, lineNo, inheritedOf(recv), guards, recv);
        passLine(i);
        continue;
      }
    }
    const verbsFirst = line.match(VERBS_FIRST_RE);
    if (verbsFirst) {
      const recv = verbsFirst[1]!;
      const { args } = parseArgs(line, verbsFirst.index! + verbsFirst[0].length - 2);
      const verbs = (literal(args[0]) ?? "").split(",").map((v) => v.trim().toUpperCase()).filter((v) => HTTP_VERBS.has(v));
      const path = literal(args[1]);
      if (verbs.length > 0 && path !== null && args.length >= 3) {
        const { handler, guards } = splitHandler(args.slice(2));
        for (const v of verbs) push(joinPrefix(prefixOf(recv), path), v, handler, lineNo, inheritedOf(recv), guards, recv);
        passLine(i);
        continue;
      }
    }

    // chi `r.With(mw).Get("/p", h)` — inline guards, then the verb call.
    let withGuards: GuardAttr[] = [];
    let withRecv: string | null = null;
    const withM = line.match(CHI_WITH_RE);
    if (withM) {
      const { args } = parseArgs(line, withM.index! + withM[0].length - 1);
      withGuards = args.map(classifyGuard);
      withRecv = withM[1]!;
    }
    // `r.With(mw).Get(` — the verb's receiver is a `)`, the router is `r`.
    const receiver = (captured: string): string => (captured === ")" ? withRecv ?? "" : captured);

    const caps = line.match(CAPS_VERB_RE);
    const title = caps ? null : line.match(TITLE_VERB_RE);
    const verb = caps ?? title;
    const match = verb ? null : line.match(MATCH_RE);
    if (match) {
      // gin `Match(methods, path, h…)` and `Any(path, h…)`: verbs as a literal list, else every one.
      const recv = receiver(match[1]!);
      const args = callArgs(i, match.index! + match[0].length - 1);
      const any = match[2] === "Any";
      const path = literal(args[any ? 0 : 1]);
      if (path !== null && path.startsWith("/") && args.length >= (any ? 2 : 3)) {
        const { handler, guards } = splitHandler(args.slice(any ? 1 : 2), isEchoRouter(recv));
        const verbs = any ? [] : verbsNamed(args[0] ?? "");
        if (verbs.length > 0) for (const v of verbs) push(joinPrefix(prefixOf(recv), path), v, handler, lineNo, inheritedOf(recv), [...withGuards, ...guards], recv);
        else push(joinPrefix(prefixOf(recv), path), null, handler, lineNo, inheritedOf(recv), [...withGuards, ...guards], recv);
      }
    } else if (verb && isClientReceiver(receiver(verb[1]!))) {
      // A request, which the data-source extractor reads.
    } else if (verb) {
      const recv = receiver(verb[1]!);
      const method = caps ? caps[2]! : ownValue(HTTP_VERBS_TITLE, title![2]!)!;
      const args = callArgs(i, verb.index! + verb[0].length - 1);
      const path = literal(args[0]);
      // Title-case verbs must carry an absolute path — `s.Get("key")` is not a route — except inside
      // a router group's block, where `m.Get("", h)` is the group's own URL and `m.Get(".rss", h)` a suffix.
      const inBlock = routeStack.length > 0 && (path === "" || /^\.\w+$/.test(path ?? "") || /^[A-Za-z][\w-]*$/.test(path ?? ""));
      if (args.length >= 2 && path !== null && (caps || path.startsWith("/") || inBlock)) {
        // Echo's verbs are ALL-CAPS; Title-case ones (chi, fiber) take the handler last.
        const { handler, guards } = splitHandler(args.slice(1), caps !== null && isEchoRouter(recv));
        const glued = echoFile && caps !== null && /^[A-Za-z][\w-]*$/.test(path) && prefixOf(recv) !== "";
        push(glued ? joinPrefix(prefixOf(recv) + path, "") : joinPrefix(prefixOf(recv), path), method, handler, lineNo, inheritedOf(recv), [...withGuards, ...guards], recv);
      }
    } else {
      const chiMethod = line.match(CHI_METHOD_RE);
      const handle = chiMethod ? null : line.match(HANDLE_RE);
      const echoAdd = chiMethod || handle ? null : line.match(ECHO_ADD_RE);
      if (echoAdd && isEchoRouter(receiver(echoAdd[1]!))) {
        // Echo `e.Add(method, path, h, m…)`: the verb is the first argument, whatever spelled it.
        const recv = receiver(echoAdd[1]!);
        const args = callArgs(i, echoAdd.index! + echoAdd[0].length - 1);
        const method = /^["'`]([A-Za-z]+)["'`]$/.exec(args[0] ?? "")?.[1]?.toUpperCase() ?? /^\w+\.(?:Method)?([A-Za-z]+)$/.exec(args[0] ?? "")?.[1]?.toUpperCase();
        const path = literal(args[1]);
        // An absolute path only: `registry.Add("GET", "key", fn)` on an Echo-only file is not a route.
        if (args.length >= 3 && method && HTTP_VERBS.has(method) && path !== null && path.startsWith("/")) {
          const { handler, guards } = splitHandler(args.slice(2), true);
          push(joinPrefix(prefixOf(recv), path), method, handler, lineNo, inheritedOf(recv), [...withGuards, ...guards], recv);
        }
      } else if (chiMethod) {
        const recv = receiver(chiMethod[1]!);
        const args = callArgs(i, chiMethod.index! + chiMethod[0].length - 1);
        const method = literal(args[0])?.toUpperCase();
        const path = literal(args[1]);
        if (args.length >= 3 && method && HTTP_VERBS.has(method) && path !== null && path.startsWith("/")) {
          const { handler, guards } = splitHandler(args.slice(2));
          push(joinPrefix(prefixOf(recv), path), method, handler, lineNo, inheritedOf(recv), [...withGuards, ...guards], recv);
        }
      } else if (handle) {
        const recv = receiver(handle[1]!);
        const args = callArgs(i, handle.index! + handle[0].length - 1);
        const first = args.length >= 2 ? literal(args[0]) : null;
        // `[METHOD ][HOST]/[PATH]`: the host (`api.league.example/clubs`) restricts who is served and is not
        // part of the URL a client calls, so it is dropped; a pattern without a method serves every verb.
        const go122 = first?.match(/^(?:([A-Z]+)\s+)?(?:[A-Za-z0-9.-]+(?::\d+)?)?(\/\S*)$/);
        // gin `Handle(method, path, h…)`: `"GET"`, `http.MethodGet`, `header.MethodPost`.
        const ginVerb = args.length >= 3 ? (/^["'`]([A-Z]+)["'`]$/.exec(args[0]!)?.[1] ?? /^\w+\.Method([A-Z][a-z]+)$/.exec(args[0]!)?.[1]?.toUpperCase()) : undefined;
        const ginPath = ginVerb && HTTP_VERBS.has(ginVerb) ? literal(args[1]) : null;
        if (ginPath !== null && ginPath.startsWith("/")) {
          const { handler, guards } = splitHandler(args.slice(2));
          push(joinPrefix(prefixOf(recv), ginPath), ginVerb!, handler, lineNo, inheritedOf(recv), [...withGuards, ...guards], recv);
        } else if (go122 && HTTP_VERBS.has(go122[1]!)) {
          // Go 1.22 "VERB /path" pattern strings (absolute — no group composition).
          const { handler, guards } = splitHandler(args.slice(1));
          push(go122[2]!, go122[1]!, handler, lineNo, inheritedOf(recv), [...withGuards, ...guards], recv);
        } else if (go122 && !go122[1] && !first!.startsWith("/") ) {
          // `mux.HandleFunc("api.league.example/players", h)`: a host pattern, every verb.
          const { handler, guards } = splitHandler(args.slice(1));
          push(go122[2]!, null, handler, lineNo, inheritedOf(recv), [...withGuards, ...guards], recv);
        } else if (first !== null && first.startsWith("/")) {
          // gorilla / legacy net/http: path-first, verbs (if any) constrained
          // by a same-line `.Methods(...)`.
          const path = joinPrefix(prefixOf(recv), first);
          const { handler, guards } = splitHandler(args.slice(1));
          const methodsArg = line.match(METHODS_RE)?.[1] ?? "";
          // `"GET"` or net/http's `http.MethodGet`.
          const verbs = [...methodsArg.matchAll(/["'`](\w+)["'`]|\bhttp\.Method([A-Z][a-z]+)\b/g)].map((m) => (m[1] ?? m[2]!).toUpperCase());
          const own = [...withGuards, ...guards];
          if (verbs.length > 0) for (const v of verbs) push(path, v, handler, lineNo, inheritedOf(recv), own, recv);
          else push(path, null, handler, lineNo, inheritedOf(recv), own, recv);
        }
      }
      // A call handing a router on: `users.Register(v1.Group("/users"))`, `routes.Setup(r)`.
      if (facts && (routerVars.size > 0 || packageRouters.size > 0) && !chiMethod && !handle) {
        for (const m of line.matchAll(/(?<![\w.])([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)\s*\(/g)) {
          const callee = m[1]!;
          if (ROUTER_METHODS.has(callee.split(".").pop()!) || callee === "func" || NOT_A_REGISTRAR.test(callee)) continue;
          const { args } = parseArgs(line, m.index! + m[0].length - 1);
          for (const arg of args) {
            const bare = /^&?(\w+)$/.exec(arg)?.[1];
            const grouped = /^(\w+)\.\s*Group\s*\(\s*["'`]([^"'`]*)["'`]\s*(?:,([\s\S]*))?\)$/.exec(arg);
            const v = bare ?? grouped?.[1];
            // A package-level router another file sets (`api.CreateSession(APIv1)`): its prefix is that file's.
            if (v && !routerVars.has(v) && packageRouters.has(v)) {
              const call: RouterCall = { callee, prefix: grouped?.[2] ?? "", relative: false, guards: [], via: v };
              facts.push({ kind: ROUTER_CALL, line: lineNo, ...(currentFn ? { owner: currentFn } : {}), data: call });
              break;
            }
            if (!v || !routerVars.has(v)) continue;
            const extra = grouped ? parseArgs(`(${grouped[3] ?? ""})`, 0).args.map(classifyGuard) : [];
            const call: RouterCall = {
              callee,
              prefix: joinPrefix(prefixOf(v), grouped?.[2] ?? ""),
              relative: routerVars.get(v)!,
              guards: [...inheritedOf(v), ...extra],
            };
            facts.push({ kind: ROUTER_CALL, line: lineNo, ...(currentFn ? { owner: currentFn } : {}), data: call });
            break;
          }
        }
      }
    }

    passLine(i);
  }

  // The function registering a closure (`m.Get("/explore", func(ctx) {…})`
  // beside dozens of named handlers, or a `main` that also migrates and
  // schedules) is no route's handler: anchored there, the closure route would
  // reach whatever else that function does. The route carries its own
  // closure's calls instead.
  // A closure followed by more arguments is middleware (`m.Get("/code", func(ctx) {…}, explore.Code)`):
  // the handler is the last argument after its close — except on Echo, whose handler comes first.
  const spans = new Map<RouteInfo, ReturnType<typeof closureSpan>>();
  const endOf = braceEnds(code);
  for (const route of inlineRoutes) {
    const span = closureSpan(lines, route.line - 1, endOf);
    spans.set(route, span);
    const after = span ? lines[span.endRow]!.slice(span.endColumn + 1) : "";
    const rest = /^\s*,(.*)$/.exec(after);
    let trailing = rest ? parseArgs(`(${rest[1]!}`, 0).args : [];
    const first = handlerFirstRoutes.get(route);
    if (first && span && rest) {
      // Echo's closure is the handler, and what follows it — on the close's line or the lines below — is middleware.
      let call = `(${rest[1]!}`;
      for (let k = span.endRow + 1; k < Math.min(lines.length, span.endRow + 8) && !parseArgs(call, 0).closed; k++) call += ` ${lines[k]!.trim()}`;
      const after = parseArgs(call, 0);
      trailing = after.args;
      const own = after.args.filter((a) => !STRING_RE.test(a)).map(classifyGuard);
      if (own.length > 0) {
        route.middleware.push(...own.map((g) => g.text));
        Object.assign(route, middlewareNames(route.middleware));
        const auth = buildAuth(first.inherited.filter(isAuthGuard), [...first.own, ...own].filter(isAuthGuard));
        if (auth) route.auth = auth;
      }
    }
    const named = trailing.length > 0 && !handlerFirstRoutes.has(route) ? unwrapHandler(trailing[trailing.length - 1]!, isValueAt(Math.max(0, route.line - 1))).handler : null;
    if (named) {
      route.handler = named;
      spans.delete(route);
    }
  }
  for (const [route, span] of spans) {
    route.handler = null;
    if (span && closureCalls) route.calls = closureCalls({ row: span.row, column: span.column + 1 }, { row: span.endRow, column: span.endColumn });
  }

  return routes;
}
