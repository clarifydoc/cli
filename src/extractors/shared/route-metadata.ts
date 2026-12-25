import type { RouteAuthInfo, RouteFilter, RouteInfo, RouteParamBinding, RouteParamInfo } from "../../types/analysis.js";

/**
 * The attribute layer of a route, framework-agnostic. Every route extractor
 * that can see guards, API versions or parameter bindings reduces them to
 * these shapes and lets `applyRouteMeta` write the optional `RouteInfo`
 * fields — so ASP.NET `[Authorize(Policy = …)]`, Spring `@PreAuthorize`,
 * NestJS `@UseGuards` and a Laravel `->middleware('auth:sanctum')` all land
 * in the same `auth` a consumer reads once.
 */

/** One guard as declared: a readable string plus what it contributes. */
export interface GuardAttr {
  /** As the reader would recognise it: `Authorize(Policy = "X")`, `PreAuthorize("hasRole('ADMIN')")`, `auth:sanctum`. */
  text: string;
  /** `[AllowAnonymous]` / `@PermitAll` / `@Public()` — waives every other guard. */
  anonymous?: boolean;
  policies?: string[];
  roles?: string[];
  schemes?: string[];
  /** Guard classes from `@UseGuards(…)` — each runs `canActivate` before the route. */
  classes?: string[];
}

/** `HeaderGuard` → `HeaderGuard.canActivate`, deduped in decorator order. */
export function guardMiddlewareCalls(guards: readonly GuardAttr[]): string[] {
  return [...new Set(guards.flatMap((g) => (g.classes ?? []).map((c) => `${c}.canActivate`)))];
}

/**
 * Merge class-level (inherited) and action-level guards the way every
 * annotation framework does: each guard adds a requirement, and an anonymous
 * marker anywhere waives them all. No guard at all → null, which means
 * "nothing declared here", not "open".
 */
export function buildAuth(inherited: readonly GuardAttr[], own: readonly GuardAttr[]): RouteAuthInfo | null {
  if (inherited.length === 0 && own.length === 0) return null;
  const all = [...inherited, ...own];
  const uniq = (xs: string[]) => [...new Set(xs)];
  return {
    policies: uniq(all.flatMap((g) => g.policies ?? [])),
    roles: uniq(all.flatMap((g) => g.roles ?? [])),
    schemes: uniq(all.flatMap((g) => g.schemes ?? [])),
    anonymous: all.some((g) => g.anonymous === true),
    inherited: own.length === 0,
  };
}

/** `"Admin, Editor"` → `["Admin", "Editor"]`. */
export function splitList(s: string | null | undefined): string[] {
  if (!s) return [];
  return s.split(",").map((x) => x.trim()).filter((x) => x.length > 0);
}

/** Parameter names a path template declares, as written: `/users/{id}/posts/:postId/<int:pk>` → id, postId, pk. */
export function pathParamTokens(path: string): string[] {
  const names: string[] = [];
  for (const m of path.matchAll(/\{\*{0,2}([\p{ID_Start}_][\p{ID_Continue}-]*)[^}]*\}/gu)) names.push(m[1]!);
  // `:id` outside braces and brackets — inside them a colon starts a constraint (`{id:int}`, `<int:pk>`).
  for (const m of path.replace(/\{[^}]*\}|<[^>]*>/g, " ").matchAll(/:([\p{ID_Start}_]\p{ID_Continue}*)/gu)) names.push(m[1]!);
  for (const m of path.matchAll(/<(?:[\w.]+:)?([\p{ID_Start}_]\p{ID_Continue}*)>/gu)) names.push(m[1]!);
  return [...new Set(names)];
}

/** The same names lowercased, for case-insensitive matching against parameter names. */
export function pathParamNames(path: string): Set<string> {
  return new Set(pathParamTokens(path).map((n) => n.toLowerCase()));
}

/**
 * The words of a name, lowercased: split at every non-alphanumeric run and at camel-case boundaries
 * (`rateLimit`, `rate_limit` and `Rate-Limit` are `rate limit`; `ETagCache` is `e tag cache`; `bucket4j` stays one word).
 */
export function nameWords(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** One kind's vocabulary: each entry is a run of consecutive words (a word is matched whole, as a pattern); `called` entries count only when the name is called. */
type FilterWords = ReadonlyArray<{ words: readonly RegExp[]; called?: true }>;

const w = (...words: RegExp[]): { words: readonly RegExp[] } => ({ words });

/** In the order they are tried: the first kind with a matching run wins. */
const FILTER_VOCABULARY: ReadonlyArray<readonly [NonNullable<ReturnType<typeof filterKind>>, FilterWords]> = [
  ["rate-limit", [w(/^rate$/, /^limit(?:s|er|ers|ing)?$/), w(/^ratelimit(?:s|er|ers|ing)?$/), w(/^throttl\w*$/), w(/^slowdown$/), w(/^slow$/, /^down$/), w(/^bucket4j$/), w(/^resilience4j$/, /^ratelimiter$/)]],
  ["cors", [w(/^cors$/)]],
  ["csrf", [w(/^anti$/, /^forgery$/), w(/^antiforgery$/), w(/^[cx]srf$/), w(/^csurf$/), w(/^lusca$/)]],
  ["validation", [w(/^valid(?:ate|ates|ated|ating|ation|ations|ator|ators)?$/), w(/^celebrate$/), w(/^zvalidator$/), w(/^use$/, /^pipes$/), { words: [/^pipe$/], called: true }]],
  ["cache", [w(/^(?:no|api)?cach(?:e|es|ed|ing|eable)$/), w(/^etag$/), w(/^e$/, /^tag$/)]],
  ["transaction", [w(/^transaction(?:s|al)?$/), w(/^unit$/, /^of$/, /^work$/), w(/^unitofwork$/), w(/^atomic$/)]],
  ["logging", [w(/^morgan$/), w(/^logging$/), w(/^logger$/), w(/^audit(?:s|ed|ing|able)?$/), w(/^request$/, /^log$/), w(/^requestlog$/), w(/^tracing$/)]],
  ["error", [w(/^exception$/, /^filter$/), w(/^exceptionfilter$/), w(/^error$/, /^handler$/), w(/^errorhandler$/), w(/^use$/, /^filters$/), { words: [/^catch$/], called: true }]],
];

/** Callee words that name their filters in the arguments: `UseInterceptors(CacheInterceptor)`, `withMiddleware(validateBody(schema))`, `ServiceFilter(typeof(AuditAttribute))`. */
const CARRIER_WORDS = /^(?:interceptors?|middlewares?|filters?|pipes?)$/;

function kindOfWords(words: readonly string[], called: boolean): ReturnType<typeof filterKind> {
  for (const [kind, entries] of FILTER_VOCABULARY) {
    for (const { words: run, called: needsCall } of entries) {
      if (needsCall && !called) continue;
      for (let i = 0; i + run.length <= words.length; i++) {
        if (run.every((re, k) => re.test(words[i + k]!))) return kind;
      }
    }
  }
  return null;
}

/**
 * What kind of filter a name or attribute is, by the whole words it is spelled
 * with — across frameworks: `EnableRateLimiting`, `throttle:60,1`,
 * `rateLimit()`, `@Throttle` → rate-limit; `EnableCors`, `cors()` → cors;
 * `ValidateAntiForgeryToken`, `csrf`, `VerifyCsrfToken` → csrf; `UsePipes(ValidationPipe)`,
 * `validate(schema)`, `celebrate` → validation; `ResponseCache`, `OutputCache`,
 * `CacheInterceptor` → cache; `Transactional`, `UnitOfWork` → transaction;
 * `LoggingInterceptor`, `morgan` → logging; `UseFilters(HttpExceptionFilter)` → error.
 * A word inside another word says nothing (`getAgeGroups` is no `etag`, `scorecard` no `cors`).
 * Only the callee is read — the name before the first `(` or `:` — so `scoped('read', validateKit)` is no
 * validation; the arguments count only for a callee that names filters (`UseInterceptors(CacheInterceptor)`).
 * Null for a name that says nothing (the plugin knows auth separately).
 */
export function filterKind(text: string): RouteFilter["kind"] | null {
  const cut = text.search(/[(:]/);
  const callee = cut < 0 ? text : text.slice(0, cut);
  const called = text[cut] === "(";
  const own = kindOfWords(nameWords(callee), called);
  if (own || cut < 0) return own;
  // `Route::middleware('throttle:60,1')`: the head is what precedes the first `(`, even when a `:` came first.
  const open = text.indexOf("(");
  const head = open < 0 ? callee : text.slice(0, open);
  if (!nameWords(head).some((word) => CARRIER_WORDS.test(word))) return null;
  return kindOfWords(nameWords(text.slice(open < 0 ? cut : open)), true);
}

/** A filter attribute that switches its protection off: `DisableRateLimiting`, `IgnoreAntiforgeryToken`, `SkipThrottle`, `DisableCors`. */
export function disablesFilter(text: string): boolean {
  return /^\s*(?:Disable|Ignore|Skip|Without)/i.test(text);
}

/** Filters as written → `RouteFilter`s; names that classify as nothing are dropped. */
export function routeFilters(texts: readonly string[], inherited: boolean): RouteFilter[] {
  const out: RouteFilter[] = [];
  for (const text of texts) {
    const kind = filterKind(text);
    if (!kind) continue;
    out.push({ text, kind, ...(inherited ? { inherited: true } : {}), ...(disablesFilter(text) ? { enabled: false as const } : {}) });
  }
  return out;
}

export interface RouteMeta {
  /** Guards from the enclosing class / router / group, applied to every action. */
  inheritedGuards?: readonly GuardAttr[];
  /** Guards on the action itself. */
  guards?: readonly GuardAttr[];
  /** Non-auth filters as written (`EnableRateLimiting("fixed")`, `UsePipes(ValidationPipe)`), from the class / router. */
  inheritedFilters?: readonly string[];
  /** …and on the action itself. */
  filters?: readonly string[];
  versions?: readonly string[];
  deprecatedVersions?: readonly string[];
  params?: readonly RouteParamInfo[];
}

/** Write the optional metadata fields onto a route; absent inputs leave the route untouched. */
export function applyRouteMeta(route: RouteInfo, meta: RouteMeta): RouteInfo {
  const inherited = meta.inheritedGuards ?? [];
  const own = meta.guards ?? [];
  if (inherited.length > 0 || own.length > 0) {
    route.middleware = [...route.middleware, ...inherited.map((g) => g.text), ...own.map((g) => g.text)];
    const auth = buildAuth(inherited, own);
    if (auth) route.auth = auth;
  }
  if (meta.versions && meta.versions.length > 0) {
    route.versions = [...meta.versions];
    if (meta.deprecatedVersions && meta.deprecatedVersions.length > 0) {
      route.deprecatedVersions = [...meta.deprecatedVersions];
    }
  }
  if (meta.params && meta.params.length > 0) route.params = [...meta.params];
  // A framework that lists every middleware as a guard (Laravel `throttle:60,1`) has its filters among them.
  const filters = [
    ...routeFilters([...(meta.inheritedFilters ?? []), ...inherited.map((g) => g.text)], true),
    ...routeFilters([...(meta.filters ?? []), ...own.map((g) => g.text)], false),
  ];
  if (filters.length > 0) route.filters = [...(route.filters ?? []), ...filters];
  return route;
}

/** A parameter with an explicit binding. */
export function boundParam(name: string, type: string | null, binding: RouteParamBinding): RouteParamInfo {
  return { name, type, binding };
}

/**
 * A parameter the framework binds by its default rules: the path token rule
 * first (a name the template declares comes from the route), then whatever
 * the framework does with the rest (`fallback`), or null when nothing can be
 * said. Marked `inferred` so a reader can tell it from a declared binding.
 */
export function inferredParam(
  name: string,
  type: string | null,
  path: string,
  fallback: RouteParamBinding | null,
): RouteParamInfo {
  const binding = pathParamNames(path).has(name.toLowerCase()) ? "route" : fallback;
  return binding ? { name, type, binding, inferred: true } : { name, type, binding: null };
}

/**
 * A copy of `route` that also requires `guards`, declared around it rather than
 * on it (a router class, a base controller): their texts lead its middleware
 * (each once), their requirements join its auth, and its own `inherited` and
 * `anonymous` stand.
 */
export function withInheritedGuards(route: RouteInfo, guards: readonly GuardAttr[]): RouteInfo {
  const texts = [...new Set(guards.map((g) => g.text))].filter((t) => !route.middleware.includes(t));
  const added = buildAuth(guards, [])!;
  const own = route.auth;
  const uniq = (xs: string[]) => [...new Set(xs)];
  const auth: RouteAuthInfo = own
    ? {
        policies: uniq([...added.policies, ...own.policies]),
        roles: uniq([...added.roles, ...own.roles]),
        schemes: uniq([...added.schemes, ...own.schemes]),
        anonymous: own.anonymous || added.anonymous,
        inherited: own.inherited,
      }
    : added;
  return { ...route, middleware: [...texts, ...route.middleware], auth };
}

export function isAuthGuard(g: GuardAttr): boolean {
  return (g.policies?.length ?? 0) + (g.roles?.length ?? 0) + (g.schemes?.length ?? 0) > 0;
}

/**
 * One middleware expression as a guard, or null for plain middleware: `authRe` says the expression checks the caller,
 * `schemeRe` that its name is an authentication scheme rather than a policy. Each framework states its own two words.
 */
export function middlewareGuardOf(expr: string, authRe: RegExp, schemeRe: RegExp): GuardAttr | null {
  const text = expr.replace(/\s+/g, " ").trim();
  if (!authRe.test(text)) return null;
  const name = text.replace(/\(.*$/s, "");
  return schemeRe.test(name)
    ? { text, anonymous: false, policies: [], roles: [], schemes: [name] }
    : { text, anonymous: false, policies: [name], roles: [], schemes: [] };
}
