import { describe, it, expect } from "vitest";
import { filterKind, routeFilters, applyRouteMeta } from "./route-metadata.js";
import type { RouteInfo } from "../../types/analysis.js";

describe("route filters", () => {
  it("reads the kind off the name, in any framework's spelling", () => {
    const kinds = [
      "EnableRateLimiting(\"fixed\")", "throttle:60,1", "rateLimit({ windowMs: 60000 })", "Throttle({ default: { limit: 3 } })",
      "EnableCors(\"spa\")", "cors()", "ValidateAntiForgeryToken", "csurf()", "UsePipes(ValidationPipe)", "celebrate({ body })",
      "ResponseCache(Duration = 60)", "OutputCache", "Transactional", "LoggingInterceptor", "UseFilters(HttpExceptionFilter)",
      "requireAuth", "express.json()",
    ].map((t) => [t, filterKind(t)]);
    expect(Object.fromEntries(kinds)).toEqual({
      "EnableRateLimiting(\"fixed\")": "rate-limit", "throttle:60,1": "rate-limit", "rateLimit({ windowMs: 60000 })": "rate-limit",
      "Throttle({ default: { limit: 3 } })": "rate-limit", "EnableCors(\"spa\")": "cors", "cors()": "cors",
      ValidateAntiForgeryToken: "csrf", "csurf()": "csrf", "UsePipes(ValidationPipe)": "validation", "celebrate({ body })": "validation",
      "ResponseCache(Duration = 60)": "cache", OutputCache: "cache", Transactional: "transaction", LoggingInterceptor: "logging",
      "UseFilters(HttpExceptionFilter)": "error", requireAuth: null, "express.json()": null,
    });
  });

  it("marks a filter that switches its protection off, and where it was declared", () => {
    expect(routeFilters(["DisableRateLimiting", "SkipThrottle()", "IgnoreAntiforgeryToken"], true)).toEqual([
      { text: "DisableRateLimiting", kind: "rate-limit", inherited: true, enabled: false },
      { text: "SkipThrottle()", kind: "rate-limit", inherited: true, enabled: false },
      { text: "IgnoreAntiforgeryToken", kind: "csrf", inherited: true, enabled: false },
    ]);
    const route = { path: "/x", httpMethod: "POST", kind: "api", handler: null, calls: [], middleware: [], line: 1 } as RouteInfo;
    applyRouteMeta(route, { guards: [{ text: "auth:sanctum" }, { text: "throttle:6,1" }], inheritedFilters: ["cors()"] });
    expect(route.filters).toEqual([{ text: "cors()", kind: "cors", inherited: true }, { text: "throttle:6,1", kind: "rate-limit" }]);
  });

  it("reads whole words: a word inside another word, or in an argument, says nothing", () => {
    const kinds = [
      "requireCors()", "ETagCache", "rate_limit", "validate(schema)", "express-rate-limit", "ETag", "etag", "ETAG",
      "UseInterceptors(CacheInterceptor)", "withMiddleware(validateBody(schema))", "ServiceFilter(typeof(AuditAttribute))",
      "cache.headers:public;max_age=60", "Catch(HttpException)", "bucket4j", "VerifyCsrfToken", "zValidator('json', schema)",
      "getAgeGroups", "scoped('read', getAgeGroups)", "scoped('read', validateKit)", "compose(rateLimit(), getClubs)",
      "nocache()", "no-cache", "scorecard", "accorsMap", "cachet", "auditorium", "practice", "can:validate-kit",
    ].map((t) => [t, filterKind(t)]);
    expect(Object.fromEntries(kinds)).toEqual({
      "requireCors()": "cors", ETagCache: "cache", rate_limit: "rate-limit", "validate(schema)": "validation", "express-rate-limit": "rate-limit",
      ETag: "cache", etag: "cache", ETAG: "cache", "UseInterceptors(CacheInterceptor)": "cache", "withMiddleware(validateBody(schema))": "validation",
      "ServiceFilter(typeof(AuditAttribute))": "logging", "cache.headers:public;max_age=60": "cache", "Catch(HttpException)": "error",
      bucket4j: "rate-limit", VerifyCsrfToken: "csrf", "zValidator('json', schema)": "validation",
      getAgeGroups: null, "scoped('read', getAgeGroups)": null, "scoped('read', validateKit)": null, "compose(rateLimit(), getClubs)": null,
      "nocache()": "cache", "no-cache": "cache", scorecard: null, accorsMap: null, cachet: null, auditorium: null, practice: null, "can:validate-kit": null,
    });
  });

  it("keeps lowercase package spellings and filters named inside a middleware call", () => {
    expect({
      a: filterKind("slowDown({windowMs:1})"), b: filterKind("express-slow-down"), c: filterKind("apicache.middleware('5 minutes')"),
      d: filterKind("apicache"), e: filterKind("Route::middleware('throttle:60,1')"), g: filterKind("pipe(ValidationPipe)"),
    }).toEqual({ a: "rate-limit", b: "rate-limit", c: "cache", d: "cache", e: "rate-limit", g: "validation" });
  });
});
