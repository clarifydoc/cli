/**
 * `@UseGuards(HeaderGuard)` / `AuthGuard('jwt')` on a controller or action states `RouteInfo.middlewareCalls` as
 * `Class.canActivate`, resolved in the controller file; a `@UseGuards` on a base controller lands as
 * `inheritedMiddleware` naming the base file. App-wide guards are `nest-global-guards` facts
 * (`app.useGlobalGuards(new HeaderGuard())`, a NestFactory bootstrap only, or
 * `{ provide: APP_GUARD, useClass|useExisting|useValue: … }`): every API route of that sub-project gets the guards as
 * middleware/auth and `inheritedMiddleware` naming the registering file so each `Class.canActivate` resolves through
 * its imports; a namesake guard the registerer does not import is not a guard. `useGlobalInterceptors` and
 * `{ provide: APP_INTERCEPTOR, useClass: X }` are a `nest-global-interceptors` fact: middleware text on every route,
 * and `inheritedMiddleware` for every project interceptor's `intercept` (framework types contribute middleware text
 * only). `@Controller(RouteKey.Club)` takes its path from the one module of the sub-project whose value table has
 * `RouteKey`; a Nest enum used as a prefix is read (test: nest-enum-prefix.test.ts).
 */

import type { Node } from "web-tree-sitter";
import type { FileAnalysis, RouteFact, RouteInfo, RouteParamBinding, RouteParamInfo } from "../../../../types/analysis.js";
import type { ProjectContext } from "../../../../types/project.js";
import type { RouteResolver } from "../../../route-resolvers/base.js";
import { stripQuotes } from "../../../shared/node-helpers.js";
import { applyRouteMeta, boundParam, guardMiddlewareCalls, inferredParam, withInheritedGuards, type GuardAttr } from "../../../shared/route-metadata.js";
import { collectClassGuardFacts, inheritedClassGuards } from "../../shared/class-guards.js";
import { collectInheritedRouteFacts, inheritedControllerRoutes } from "../../shared/inherited-routes.js";
import { CONSTANT_REF } from "./path-helpers.js";
import { joinRootedPath } from "../../../shared/route-paths.js";
import { ownValue } from "../../../shared/own-value.js";

/**
 * NestJS decorator routing.
 *
 * A route is a `@Get('path')`-style decorator sitting in a `class_body` as a
 * SIBLING of the method it decorates (tree-sitter-typescript keeps method
 * decorators outside `method_definition`), so the handler is the next
 * `method_definition` after the decorator run — not, as before, the first
 * method in the class (usually `constructor`). The full path is the
 * `@Controller('prefix')` of the enclosing class joined with the method path.
 *
 * The attribute layer comes from the same decorators: `@UseGuards(...)`,
 * `@Roles(...)`, `@Public()` on the class (inherited) or the method,
 * `@Version(...)` on either (the method's wins), and the parameter decorators
 * `@Body() / @Query() / @Param() / @Headers() / @UploadedFile() / @Req()`,
 * which are CHILDREN of the parameter node. App-wide guards are
 * `nest-global-guards` facts: `app.useGlobalGuards(…)` (NestFactory bootstrap),
 * or `{ provide: APP_GUARD, useClass|useExisting|useValue: … }` in a `@Module`
 * `providers` array — each names `inheritedMiddleware` at the registering file
 * so `Class.canActivate` resolves through that file's imports.
 * `useGlobalInterceptors` and `{ provide: APP_INTERCEPTOR, useClass: X }` are a
 * `nest-global-interceptors` fact whose middleware text and `Class.intercept`
 * reach follow the same rules — only a class the sub-project declares gets an
 * `intercept` call; framework types still appear in middleware text when named.
 */

const HTTP_DECORATORS = new Set(["Get", "Post", "Put", "Patch", "Delete", "All", "Head", "Options"]);

/** `@Public()`, `@AllowAnonymous()`, `@SkipAuth()` — the usual custom "no guard here" markers. */
const ANONYMOUS_DECORATORS = new Set(["Public", "AllowAnonymous", "SkipAuth", "SkipJwtAuth", "NoAuth", "IsPublic"]);

/** Parameter decorator → binding. */
const PARAM_BINDINGS: Record<string, RouteParamBinding> = {
  Body: "body",
  Query: "query",
  Param: "route",
  Headers: "header",
  UploadedFile: "form",
  UploadedFiles: "form",
  Req: "services",
  Request: "services",
  Res: "services",
  Response: "services",
  Session: "services",
  Ip: "services",
  HostParam: "services",
  Next: "services",
};

/** NestJS-style decorators: @Get("/path"), @Post("/path") */
export function extractNestjsRoutes(root: Node, routes: RouteInfo[]): void {
  walkForDecoratorRoutes(root, routes);
}

function walkForDecoratorRoutes(node: Node, routes: RouteInfo[]) {
  visitNestjsRoute(node, routes);
  for (const child of node.children) {
    walkForDecoratorRoutes(child, routes);
  }
}

/** The `call_expression` inside a decorator, with its bare callee name; null for `@foo` without a call. */
function decoratorCall(dec: Node): { name: string; call: Node } | null {
  const expr = dec.namedChildren[0];
  if (!expr || expr.type !== "call_expression") return null;
  const callee = expr.childForFieldName("function");
  if (!callee) return null;
  // `@common.Get()` — keep the leaf.
  const name = callee.type === "member_expression" ? callee.childForFieldName("property")?.text ?? "" : callee.text;
  return { name, call: expr };
}

/** Decorator text as a reader knows it: `UseGuards(AuthGuard('jwt'), RolesGuard)`. */
function decoratorText(dec: Node): string {
  return dec.text.replace(/^@/, "").replace(/\s+/g, " ").trim();
}

/** Argument nodes of a call, punctuation excluded. */
function callArgs(call: Node): Node[] {
  return call.childForFieldName("arguments")?.namedChildren ?? [];
}

/** First string argument of a call, or null. */
function firstString(call: Node): string | null {
  const first = callArgs(call)[0];
  if (!first) return null;
  if (first.type === "string" || first.type === "template_string") return stripQuotes(first.text);
  // `@Get(['a', 'b'])` — the first alternative.
  if (first.type === "array") {
    const el = first.namedChildren[0];
    if (el && (el.type === "string" || el.type === "template_string")) return stripQuotes(el.text);
  }
  return null;
}

/**
 * The paths a route decorator's first argument declares: each alternative of
 * `@Get(['squad', 'roster'])`, the one string of `@Get(':id')`, or — for a
 * constant (`@Get(ClubPaths.DETAIL)`) — a `${…}` hole the project pass fills
 * from the module that states it (`RouteInfo.pathTemplate`). A template
 * literal whose holes are names is a template too. No argument is `""`.
 */
function pathArgs(call: Node): Array<{ path: string; template?: string }> {
  const first = callArgs(call)[0];
  if (!first) return [{ path: "" }];
  const one = (n: Node): { path: string; template?: string } | null => {
    if (n.type === "string") return { path: stripQuotes(n.text) };
    if (n.type === "template_string") {
      const subs = n.namedChildren.filter((c) => c.type === "template_substitution");
      if (subs.length === 0) return { path: stripQuotes(n.text) };
      return subs.every((c) => CONSTANT_REF.test(c.namedChildren[0]?.text ?? "")) ? { path: "", template: stripQuotes(n.text) } : null;
    }
    if ((n.type === "member_expression" || n.type === "identifier") && CONSTANT_REF.test(n.text)) return { path: "", template: `\${${n.text}}` };
    return null;
  };
  if (first.type === "array") {
    const all = first.namedChildren.map(one).filter((x): x is { path: string; template?: string } => x !== null);
    return all.length > 0 ? all : [{ path: "" }];
  }
  if (first.type === "object") return [{ path: objectStringField(first, "path") ?? "" }];
  // A path nothing here can read (a call, a ternary) is still a hole, never the controller's own path.
  return [one(first) ?? { path: "", template: `\${${first.text.replace(/[{}]/g, "")}}` }];
}

/** Every string in an argument list, flattening one array level: `'2'`, `['2', '3']`. */
function allStrings(call: Node): string[] {
  const out: string[] = [];
  for (const a of callArgs(call)) {
    if (a.type === "string" || a.type === "template_string") out.push(stripQuotes(a.text));
    else if (a.type === "array") {
      for (const el of a.namedChildren) {
        if (el.type === "string" || el.type === "template_string") out.push(stripQuotes(el.text));
      }
    }
  }
  return out;
}

/** `{ path: 'users', version: '1' }` → the string value of one key, or null. */
function objectStringField(obj: Node, key: string): string | null {
  for (const pair of obj.namedChildren) {
    if (pair.type !== "pair") continue;
    if (pair.childForFieldName("key")?.text !== key) continue;
    const value = pair.childForFieldName("value");
    if (!value) return null;
    if (value.type === "string" || value.type === "template_string") return stripQuotes(value.text);
    if (value.type === "array") {
      const el = value.namedChildren[0];
      if (el && (el.type === "string" || el.type === "template_string")) return stripQuotes(el.text);
    }
    return null;
  }
  return null;
}

/**
 * The guard a class- or method-level decorator declares, or null for one
 * that says nothing about access (`@HttpCode`, `@ApiTags`, `@Get`).
 */
function guardOf(dec: Node): GuardAttr | null {
  const d = decoratorCall(dec);
  if (!d) return null;
  const text = decoratorText(dec);
  if (ANONYMOUS_DECORATORS.has(d.name)) return { text, anonymous: true };
  if (d.name === "Roles") return { text, roles: allStrings(d.call) };
  if (d.name === "UseGuards") {
    const schemes: string[] = [];
    const policies: string[] = [];
    const classes: string[] = [];
    for (const arg of callArgs(d.call)) {
      const cls = guardClassArg(arg);
      if (cls) classes.push(cls);
      if (arg.type === "call_expression") {
        // `AuthGuard('jwt')` — the strategy is the scheme; `AuthGuard()` is a policy by name.
        const callee = arg.childForFieldName("function")?.text ?? arg.text;
        const strings = callArgs(arg)
          .filter((a) => a.type === "string" || a.type === "template_string")
          .map((a) => stripQuotes(a.text));
        if (/AuthGuard$/.test(callee) && strings.length > 0) schemes.push(...strings);
        else policies.push(callee.replace(/\s+/g, ""));
      } else if (arg.type === "new_expression") {
        policies.push(arg.childForFieldName("constructor")?.text ?? arg.text);
      } else {
        policies.push(arg.text);
      }
    }
    return { text, schemes, policies, ...(classes.length > 0 ? { classes } : {}) };
  }
  return null;
}

/** `@Version('2')` / `@Version(['2', '3'])`; `VERSION_NEUTRAL` and other identifiers contribute nothing. */
function versionsOf(dec: Node): string[] {
  const d = decoratorCall(dec);
  return d && d.name === "Version" ? allStrings(d.call) : [];
}

/** What the enclosing controller contributes to every route in it. */
interface ControllerScope {
  prefix: string;
  /** `@Controller(RouteKey.Asset)`: the prefix is another file's enum member, resolved project-wide. */
  prefixRef?: string;
  guards: GuardAttr[];
  versions: string[];
  /** `@UseInterceptors`, `@UsePipes`, `@UseFilters`, `@Throttle` on the controller, as written. */
  filters: string[];
}

/** Decorators that filter a request besides guards, as written: `UsePipes(ValidationPipe)`, `Throttle({ default: … })`. */
const FILTER_DECORATORS = new Set(["UseInterceptors", "UsePipes", "UseFilters", "Throttle", "SkipThrottle", "CacheTTL", "CacheKey"]);
function filterOf(dec: Node): string | undefined {
  const d = decoratorCall(dec);
  return d && FILTER_DECORATORS.has(d.name) ? dec.text.replace(/^@/, "").replace(/\s+/g, " ") : undefined;
}

/**
 * Decorators of the class that owns a `class_body`: children of the class
 * node, or of its `export_statement` parent when the class is exported.
 */
function classDecorators(classBody: Node): Node[] {
  const cls = classBody.parent;
  if (!cls) return [];
  const own = cls.children.filter((c) => c.type === "decorator");
  if (own.length > 0) return own;
  const parent = cls.parent;
  if (parent?.type === "export_statement") return parent.children.filter((c) => c.type === "decorator");
  return [];
}

function controllerScope(classBody: Node): ControllerScope {
  const scope: ControllerScope = { prefix: "", guards: [], versions: [], filters: [] };
  for (const dec of classDecorators(classBody)) {
    const d = decoratorCall(dec);
    if (!d) continue;
    if (d.name === "Controller") {
      const first = callArgs(d.call)[0];
      if (first?.type === "object") {
        scope.prefix = objectStringField(first, "path") ?? "";
        const v = objectStringField(first, "version");
        if (v) scope.versions.push(v);
      } else if ((first?.type === "member_expression" || first?.type === "identifier") && CONSTANT_REF.test(first.text)) {
        scope.prefixRef = first.text;
      } else {
        scope.prefix = firstString(d.call) ?? "";
      }
      continue;
    }
    const guard = guardOf(dec);
    if (guard) scope.guards.push(guard);
    const filter = filterOf(dec);
    if (filter) scope.filters.push(filter);
    scope.versions.push(...versionsOf(dec));
  }
  return scope;
}

/** `users` + `:id` → `/users/:id`; empty parts collapse to `/`. */
const joinPath = (prefix: string, path: string): string => joinRootedPath([prefix, path], { collapse: false });

/** The decorator run this decorator belongs to (contiguous decorator siblings) and the method after it. */
function decoratorRun(dec: Node): { decorators: Node[]; method: Node | null } {
  const siblings = dec.parent?.children ?? [];
  let at = siblings.findIndex((s) => s.id === dec.id);
  if (at < 0) return { decorators: [dec], method: null };
  // Walk back to the start of the run, then forward to the method.
  // A comment inside the run (between two decorators, or before the method) belongs to it.
  let start = at;
  while (start > 0 && (siblings[start - 1]!.type === "decorator" || siblings[start - 1]!.type === "comment")) start--;
  const decorators: Node[] = [];
  let method: Node | null = null;
  for (let i = start; i < siblings.length; i++) {
    const s = siblings[i]!;
    if (s.type === "decorator") decorators.push(s);
    else if (s.type === "comment") continue;
    else {
      if (s.type === "method_definition") method = s;
      break;
    }
  }
  return { decorators, method };
}

/** One route parameter from a method parameter node (`@Body() dto: CreateUserDto`, `@Param('id') id: string`, `plain: number`). */
function paramOf(param: Node, fullPath: string): RouteParamInfo | null {
  const ident = param.childForFieldName("pattern") ?? param.namedChildren.find((c) => c.type === "identifier");
  const name = ident?.text;
  if (!name) return null;
  const type = param.childForFieldName("type")?.text?.replace(/^:\s*/, "") ?? null;
  const dec = param.namedChildren.find((c) => c.type === "decorator");
  if (!dec) return inferredParam(name, type, fullPath, null);
  const d = decoratorCall(dec);
  if (!d) return { name, type, binding: null };
  const binding = ownValue(PARAM_BINDINGS, d.name);
  if (!binding) return { name, type, binding: null };
  // Framework-injected objects are always an inference from the reader's
  // point of view: nothing about the request binds there.
  if (binding === "services") return { name, type, binding, inferred: true };
  // `@Query('q') q`, `@Param('id') id`, `@Headers('x-t') t` — the string names
  // the wire key; `@Body('name')` a body field.
  return boundParam(firstString(d.call) ?? name, type, binding);
}

/** The `HttpStatus` members `@HttpCode` is most often given. */
const HTTP_STATUS: Record<string, number> = {
  OK: 200, CREATED: 201, ACCEPTED: 202, NO_CONTENT: 204, MOVED_PERMANENTLY: 301, FOUND: 302,
  BAD_REQUEST: 400, UNAUTHORIZED: 401, FORBIDDEN: 403, NOT_FOUND: 404, CONFLICT: 409,
};

/**
 * Each class's own class-level guards and the routes of a derived class without
 * one, for `nest-inherited-guards` (shared/class-guards.ts): Nest reads a
 * class's guard metadata up the prototype chain, so a `@UseGuards` on a base
 * controller guards its subclasses.
 */
export function collectNestClassGuards(root: Node, routes: readonly RouteInfo[], facts: RouteFact[]): void {
  const classes = root.descendantsOfType(["class_declaration", "abstract_class_declaration"]).flatMap((node) => {
    const name = node.childForFieldName("name")?.text;
    const body = node.childForFieldName("body");
    if (!name || !body) return [];
    const guards = classDecorators(body).flatMap((dec) => guardOf(dec) ?? []);
    const derived = node.namedChildren.some((c) => c.type === "class_heritage" && /\bextends\b/.test(c.text));
    return [{ node, name, guards, derived }];
  });
  collectClassGuardFacts(classes, routes, facts);
}

/**
 * Each class's prefix and routes, for `nest-inherited-routes` (shared/inherited-routes.ts): Nest mounts a
 * `@Controller` class's handlers, inherited ones included, under that class's own prefix.
 */
export function collectNestInheritedRoutes(root: Node, routes: readonly RouteInfo[], facts: RouteFact[]): void {
  const classes = root.descendantsOfType(["class_declaration", "abstract_class_declaration"]).flatMap((node) => {
    const name = node.childForFieldName("name")?.text;
    const body = node.childForFieldName("body");
    if (!name || !body) return [];
    const decorators = classDecorators(body);
    const scope = controllerScope(body);
    const controller = decorators.some((d) => decoratorCall(d)?.name === "Controller");
    const derived = node.namedChildren.some((c) => c.type === "class_heritage" && /\bextends\b/.test(c.text));
    return [{
      node,
      name,
      controller,
      abstract: node.type === "abstract_class_declaration",
      mountsOwnRows: decorators.length > 0,
      prefix: scope.prefix,
      ...(scope.prefixRef ? { prefixIsRef: true } : {}),
      guards: scope.guards,
      versions: scope.versions,
      derived,
    }];
  });
  collectInheritedRouteFacts(classes, routes, facts);
}

/** NestJS: handlers a controller inherits from a base class, served under its own prefix. */
export const nestInheritedRoutes = inheritedControllerRoutes("nest-inherited-routes", ["typescript", "javascript"], { overrideKeepsRoute: false });

/** NestJS: a class-level guard a controller inherits from its base class. */
export const nestInheritedGuards = inheritedClassGuards("nest-inherited-guards", ["typescript", "javascript"]);

/** `app.useGlobalGuards(new HeaderGuard())` in a NestFactory bootstrap file. */
export const NEST_GLOBAL_GUARDS = "nest-global-guards";
export interface NestGlobalGuardsFact {
  guards: GuardAttr[];
  /** `HeaderGuard.canActivate` — Nest runs that method; resolved in this file. */
  calls: string[];
}

/** The value of one key in an object literal (`pair` or `property` node). */
function objectField(obj: Node, key: string): Node | null {
  for (const pair of obj.namedChildren) {
    if (pair.type !== "pair" && pair.type !== "property") continue;
    const keyNode = pair.childForFieldName("key");
    if (!keyNode) continue;
    const keyText =
      keyNode.type === "string" || keyNode.type === "template_string"
        ? stripQuotes(keyNode.text)
        : keyNode.text.replace(/^['"]|['"]$/g, "");
    if (keyText !== key) continue;
    return pair.childForFieldName("value") ?? null;
  }
  return null;
}

function isAppGuardToken(node: Node | null): boolean {
  return node?.type === "identifier" && node.text === "APP_GUARD";
}

/** `useClass: AuthGuard`, `useExisting: X`, or `useValue: new X()`. */
function providerGuardClass(value: Node | null): string | null {
  if (!value) return null;
  if (value.type === "identifier" && /^[A-Z]/.test(value.text)) return value.text;
  return globalGuardClass(value);
}

/**
 * The guard class a `@UseGuards` or `useGlobalGuards` argument names:
 * `HeaderGuard`, `new HeaderGuard()`, `AuthGuard('jwt')`. Anything else names none.
 */
function guardClassArg(arg: Node): string | null {
  if (arg.type === "new_expression") {
    const ctor = arg.childForFieldName("constructor");
    const name = ctor?.type === "identifier" ? ctor.text : ctor?.type === "member_expression" ? ctor.childForFieldName("property")?.text : null;
    return name && /^[A-Z]/.test(name) ? name : null;
  }
  if (arg.type === "identifier" && /^[A-Z]/.test(arg.text)) return arg.text;
  if (arg.type === "call_expression") {
    const callee = arg.childForFieldName("function");
    if (callee?.type === "identifier" && /^[A-Z]/.test(callee.text)) return callee.text;
  }
  return null;
}

/** `app.get(AuthGuard)` from a NestFactory bootstrap — not a `@UseGuards` shape. */
function globalGuardClass(arg: Node): string | null {
  const direct = guardClassArg(arg);
  if (direct) return direct;
  if (arg.type === "call_expression") {
    const callee = arg.childForFieldName("function");
    const prop = callee?.type === "member_expression" ? callee.childForFieldName("property")?.text : null;
    if (prop !== "get") return null;
    const first = callArgs(arg)[0];
    return first?.type === "identifier" && /^[A-Z]/.test(first.text) ? first.text : null;
  }
  return null;
}

/**
 * `app.useGlobalGuards(…)` only when this file bootstraps a Nest app
 * (`NestFactory` / `@nestjs/core`): a namesake method on another class is not
 * a guard. Each argument that names a class becomes a policy and a
 * `Class.canActivate` middleware call, resolved later in this file.
 */
export function collectNestGlobalGuards(root: Node, sourceText: string, facts: RouteFact[]): void {
  if (!/\buseGlobalGuards\b/.test(sourceText)) return;
  if (!/\bNestFactory\b/.test(sourceText) && !/['"]@nestjs\/core['"]/.test(sourceText)) return;
  const walk = (node: Node): void => {
    if (node.type === "call_expression") {
      const fn = node.childForFieldName("function");
      if (fn?.type === "member_expression" && fn.childForFieldName("property")?.text === "useGlobalGuards") {
        const guards: GuardAttr[] = [];
        const calls: string[] = [];
        for (const arg of callArgs(node)) {
          const cls = globalGuardClass(arg);
          if (!cls) continue;
          guards.push({ text: `useGlobalGuards(${cls})`, policies: [cls] });
          calls.push(`${cls}.canActivate`);
        }
        if (guards.length > 0) {
          facts.push({
            kind: NEST_GLOBAL_GUARDS,
            line: node.startPosition.row + 1,
            data: { guards, calls } satisfies NestGlobalGuardsFact,
          });
        }
      }
    }
    for (const child of node.namedChildren) walk(child);
  };
  walk(root);
}

function pushAppGuardFact(obj: Node, facts: RouteFact[]): void {
  if (!isAppGuardToken(objectField(obj, "provide"))) return;
  const cls =
    providerGuardClass(objectField(obj, "useClass"))
    ?? providerGuardClass(objectField(obj, "useExisting"))
    ?? providerGuardClass(objectField(obj, "useValue"));
  if (!cls) return;
  facts.push({
    kind: NEST_GLOBAL_GUARDS,
    line: obj.startPosition.row + 1,
    data: {
      guards: [{ text: `APP_GUARD(${cls})`, policies: [cls] }],
      calls: [`${cls}.canActivate`],
    } satisfies NestGlobalGuardsFact,
  });
}

/** Module-level `const providers = […]` arrays, for `providers: [...providers]` spreads. */
function moduleLevelArrays(root: Node): Map<string, Node> {
  const map = new Map<string, Node>();
  const walk = (node: Node): void => {
    if (node.type === "lexical_declaration" || node.type === "variable_declaration") {
      for (const decl of node.namedChildren) {
        if (decl.type !== "variable_declarator") continue;
        const name = decl.childForFieldName("name")?.text;
        const value = decl.childForFieldName("value");
        if (name && value?.type === "array") map.set(name, value);
      }
    }
    for (const child of node.namedChildren) walk(child);
  };
  walk(root);
  return map;
}

function walkProviderArray(arr: Node, facts: RouteFact[], constArrays: Map<string, Node>, seen: Set<string>): void {
  for (const entry of arr.namedChildren) {
    if (entry.type === "object") pushAppGuardFact(entry, facts);
    else if (entry.type === "spread_element") {
      const spread = entry.namedChildren.find((c) => c.type !== "..." && c.type !== "spread");
      const id = spread?.type === "identifier" ? spread.text : null;
      if (id && !seen.has(id)) {
        seen.add(id);
        const nested = constArrays.get(id);
        if (nested) walkProviderArray(nested, facts, constArrays, seen);
      }
    }
  }
}

/**
 * `{ provide: APP_GUARD, useClass: AuthGuard }` (and `useExisting` / `useValue`)
 * in a `@Module({ providers: […] })` or a `const` array spread into it — same
 * effect as `useGlobalGuards` for that sub-project. A namesake guard class the
 * module file does not import is not a guard (resolved via `inheritedMiddleware`
 * like bootstrap globals).
 */
export function collectNestAppGuards(root: Node, sourceText: string, facts: RouteFact[]): void {
  if (!/\bAPP_GUARD\b/.test(sourceText) || !/@Module\b/.test(sourceText)) return;
  const constArrays = moduleLevelArrays(root);
  const walk = (node: Node): void => {
    if (node.type === "decorator") {
      const d = decoratorCall(node);
      if (d?.name === "Module") {
        const config = callArgs(d.call)[0];
        const providers = config?.type === "object" ? objectField(config, "providers") : null;
        if (providers?.type === "array") walkProviderArray(providers, facts, constArrays, new Set());
      }
    }
    for (const child of node.namedChildren) walk(child);
  };
  walk(root);
}

/** `app.useGlobalInterceptors(new AuditInterceptor())` or `APP_INTERCEPTOR`. */
export const NEST_GLOBAL_INTERCEPTORS = "nest-global-interceptors";
export interface NestGlobalInterceptorsFact {
  /** `useGlobalInterceptors(AuditInterceptor)` / `APP_INTERCEPTOR(AuditInterceptor)`. */
  middleware: string[];
  /** `AuditInterceptor.intercept` for each project interceptor class. */
  calls: string[];
}

function isAppInterceptorToken(node: Node | null): boolean {
  return node?.type === "identifier" && node.text === "APP_INTERCEPTOR";
}

/** `useClass: AuditInterceptor`, `useExisting: X`, or `useValue: new X()`. */
function providerInterceptorClass(value: Node | null): string | null {
  if (!value) return null;
  if (value.type === "identifier" && /^[A-Z]/.test(value.text)) return value.text;
  return globalGuardClass(value);
}

/**
 * `app.useGlobalInterceptors(…)` only when this file bootstraps a Nest app.
 * Each argument that names a class becomes middleware text and a
 * `Class.intercept` candidate.
 */
export function collectNestGlobalInterceptors(root: Node, sourceText: string, facts: RouteFact[]): void {
  if (!/\buseGlobalInterceptors\b/.test(sourceText)) return;
  if (!/\bNestFactory\b/.test(sourceText) && !/['"]@nestjs\/core['"]/.test(sourceText)) return;
  const walk = (node: Node): void => {
    if (node.type === "call_expression") {
      const fn = node.childForFieldName("function");
      if (fn?.type === "member_expression" && fn.childForFieldName("property")?.text === "useGlobalInterceptors") {
        const middleware: string[] = [];
        const calls: string[] = [];
        for (const arg of callArgs(node)) {
          const cls = globalGuardClass(arg);
          if (!cls) continue;
          middleware.push(`useGlobalInterceptors(${cls})`);
          calls.push(`${cls}.intercept`);
        }
        if (middleware.length > 0) {
          facts.push({
            kind: NEST_GLOBAL_INTERCEPTORS,
            line: node.startPosition.row + 1,
            data: { middleware, calls } satisfies NestGlobalInterceptorsFact,
          });
        }
      }
    }
    for (const child of node.namedChildren) walk(child);
  };
  walk(root);
}

/**
 * `{ provide: APP_INTERCEPTOR, useClass: X }` in a `@Module({ providers: […] })`.
 */
export function collectNestAppInterceptors(root: Node, sourceText: string, facts: RouteFact[]): void {
  if (!/\bAPP_INTERCEPTOR\b/.test(sourceText) || !/@Module\b/.test(sourceText)) return;
  const walk = (node: Node): void => {
    if (node.type === "decorator") {
      const d = decoratorCall(node);
      if (d?.name === "Module") {
        const config = callArgs(d.call)[0];
        if (config?.type === "object") {
          const providers = objectField(config, "providers");
          if (providers?.type === "array") {
            for (const entry of providers.namedChildren) {
              if (entry.type !== "object") continue;
              if (!isAppInterceptorToken(objectField(entry, "provide"))) continue;
              const cls =
                providerInterceptorClass(objectField(entry, "useClass"))
                ?? providerInterceptorClass(objectField(entry, "useExisting"))
                ?? providerInterceptorClass(objectField(entry, "useValue"));
              if (!cls) continue;
              facts.push({
                kind: NEST_GLOBAL_INTERCEPTORS,
                line: entry.startPosition.row + 1,
                data: {
                  middleware: [`APP_INTERCEPTOR(${cls})`],
                  calls: [`${cls}.intercept`],
                } satisfies NestGlobalInterceptorsFact,
              });
            }
          }
        }
      }
    }
    for (const child of node.namedChildren) walk(child);
  };
  walk(root);
}

function nestProjectClassNames(analyses: FileAnalysis[], projectId: string): Set<string> {
  const names = new Set<string>();
  for (const a of analyses) {
    if ((a.projectId ?? "") !== projectId) continue;
    for (const c of a.classes ?? []) names.add(c.name);
  }
  return names;
}

/**
 * Every API route of a sub-project inheriting global interceptors gets their
 * middleware text and, for classes the sub-project declares,
 * `inheritedMiddleware` naming the declaring file so each `Class.intercept`
 * resolves through its imports.
 */
export const nestGlobalInterceptors: RouteResolver = {
  id: "nest-global-interceptors",
  languages: ["typescript", "javascript"],
  priority: 26,
  resolve(analyses: FileAnalysis[], _ctx: ProjectContext): void {
    const byProject = new Map<string, Array<{ file: string; fact: NestGlobalInterceptorsFact }>>();
    for (const a of analyses) {
      for (const f of a.routeFacts ?? []) {
        if (f.kind !== NEST_GLOBAL_INTERCEPTORS) continue;
        const key = a.projectId ?? "";
        (byProject.get(key) ?? byProject.set(key, []).get(key)!).push({ file: a.filePath, fact: f.data as NestGlobalInterceptorsFact });
      }
    }
    if (byProject.size === 0) return;
    for (const a of analyses) {
      const globals = byProject.get(a.projectId ?? "");
      if (!globals?.length || !a.routes.some((r) => r.kind === "api" && !r.mount)) continue;
      const projectClasses = nestProjectClassNames(analyses, a.projectId ?? "");
      a.routes = a.routes.map((r) => {
        if (r.kind !== "api" || r.mount) return r;
        let route = r;
        for (const g of globals) {
          const texts = g.fact.middleware.filter((t) => !route.middleware.includes(t));
          if (texts.length > 0) route = { ...route, middleware: [...texts, ...route.middleware] };
          const calls = g.fact.calls.filter((c) => projectClasses.has(c.replace(/\.intercept$/, "")));
          if (calls.length === 0) continue;
          const entry = { file: g.file, calls };
          const existing = route.inheritedMiddleware ?? [];
          if (!existing.some((e) => e.file === entry.file && e.calls.join("\0") === entry.calls.join("\0"))) {
            route = { ...route, inheritedMiddleware: [...existing, entry] };
          }
        }
        return route;
      });
    }
  },
};

/**
 * Every API route of a sub-project that registered `useGlobalGuards` / `APP_GUARD`
 * inherits those guards: auth/middleware texts, and `inheritedMiddleware` naming
 * the registering file so each `Class.canActivate` resolves through its imports
 * (never a namesake class elsewhere). Nest's global guards run on the whole
 * app; files with no API routes (the bootstrap itself) are skipped.
 */
export const nestGlobalGuards: RouteResolver = {
  id: "nest-global-guards",
  languages: ["typescript", "javascript"],
  priority: 26,
  resolve(analyses: FileAnalysis[], _ctx: ProjectContext): void {
    const byProject = new Map<string, Array<{ file: string; fact: NestGlobalGuardsFact }>>();
    for (const a of analyses) {
      for (const f of a.routeFacts ?? []) {
        if (f.kind !== NEST_GLOBAL_GUARDS) continue;
        const key = a.projectId ?? "";
        (byProject.get(key) ?? byProject.set(key, []).get(key)!).push({ file: a.filePath, fact: f.data as NestGlobalGuardsFact });
      }
    }
    if (byProject.size === 0) return;
    for (const a of analyses) {
      const globals = byProject.get(a.projectId ?? []);
      if (!globals?.length || !a.routes.some((r) => r.kind === "api" && !r.mount)) continue;
      a.routes = a.routes.map((r) => {
        if (r.kind !== "api" || r.mount) return r;
        let route = r;
        for (const g of globals) {
          route = withInheritedGuards(route, g.fact.guards);
          if (g.fact.calls.length === 0) continue;
          const entry = { file: g.file, calls: g.fact.calls };
          const existing = route.inheritedMiddleware ?? [];
          if (!existing.some((e) => e.file === entry.file && e.calls.join("\0") === entry.calls.join("\0"))) {
            route = { ...route, inheritedMiddleware: [...existing, entry] };
          }
        }
        return route;
      });
    }
  },
};

/** Inspect a single node for a NestJS HTTP-verb decorator. */
export function visitNestjsRoute(node: Node, routes: RouteInfo[], facts?: RouteFact[]): void {
  if (node.type !== "decorator") return;
  const d = decoratorCall(node);
  if (!d || !HTTP_DECORATORS.has(d.name)) return;
  const classBody = node.parent;
  if (!classBody || classBody.type !== "class_body") return;

  const scope = controllerScope(classBody);
  const { decorators, method } = decoratorRun(node);
  const guards: GuardAttr[] = [];
  const methodVersions: string[] = [];
  const filters: string[] = [];
  for (const dec of decorators) {
    const guard = guardOf(dec);
    if (guard) guards.push(guard);
    const filter = filterOf(dec);
    if (filter) filters.push(filter);
    methodVersions.push(...versionsOf(dec));
  }

  // `@HttpCode(201)` and the declared return type (`Promise<UserDto>`): what the action answers.
  let status: number | null = d.name === "Post" ? 201 : null;
  for (const dec of decorators) {
    const c = decoratorCall(dec);
    if (c?.name === "HttpCode") {
      const arg = c.call.childForFieldName("arguments")?.namedChildren[0];
      if (arg && /^\d{3}$/.test(arg.text)) status = Number(arg.text);
      else if (arg && /HttpStatus\.(\w+)/.test(arg.text)) status = ownValue(HTTP_STATUS, /HttpStatus\.(\w+)/.exec(arg.text)![1]!) ?? status;
    }
  }
  const returnType = method?.childForFieldName("return_type")?.text?.replace(/^:\s*/, "").trim();
  const bodyType = returnType && !/^(?:Promise<\s*)?(?:void|any|unknown)\s*>?$/.test(returnType) ? returnType : undefined;
  const handler = method?.childForFieldName("name")?.text ?? null;
  const methodParams = method?.childForFieldName("parameters")?.namedChildren
    .filter((p) => p.type === "required_parameter" || p.type === "optional_parameter") ?? [];
  const line = node.startPosition.row + 1;

  // One route per path the decorator maps; a constant prefix or path is a template the project pass fills.
  for (const { path, template } of pathArgs(d.call)) {
    const fullPath = joinPath(scope.prefix, path);
    const pathTemplate = scope.prefixRef || template !== undefined
      ? joinPath(scope.prefixRef ? `\${${scope.prefixRef}}` : scope.prefix, template ?? path)
      : undefined;
    const params = methodParams.flatMap((p) => paramOf(p, fullPath) ?? []);
    const route: RouteInfo = {
      path: fullPath,
      ...(pathTemplate !== undefined ? { pathTemplate } : {}),
      httpMethod: d.name.toUpperCase(),
      kind: "api",
      handler,
      calls: [],
      middleware: [],
      line,
      ...(bodyType || status !== null ? { responses: [{ status, ...(bodyType ? { type: bodyType } : {}) }] } : {}),
    };
    applyRouteMeta(route, {
      inheritedGuards: scope.guards,
      guards: [...guards],
      // A method-level @Version overrides the controller's.
      versions: methodVersions.length > 0 ? [...methodVersions] : scope.versions,
      params,
      inheritedFilters: scope.filters,
      filters: [...filters],
    });
    const middlewareCalls = guardMiddlewareCalls([...scope.guards, ...guards]);
    if (middlewareCalls.length > 0) route.middlewareCalls = middlewareCalls;
    routes.push(route);
  }
}
