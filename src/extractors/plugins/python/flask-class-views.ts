import type { FileAnalysis, FunctionInfo, RouteInfo } from "../../../types/analysis.js";
import type { ClassRef, ProjectContext } from "../../../types/project.js";
import type { RouteResolver } from "../../route-resolvers/base.js";
import { applyRouteMeta, inferredParam, type GuardAttr } from "../../shared/route-metadata.js";
import { ownValue } from "../../shared/own-value.js";
import {
  FLASK_WIRING, VIEW_VERBS,
  type FlaskClassRoute, type FlaskViewClass, type FlaskWiring,
} from "./flask-wiring.js";
import { FlaskObjects, flaskWirings, importedAs, underBlueprint, type Placement } from "./flask-objects.js";
import { joinPrefix, pathConverterTypes } from "./route-arguments.js";

/** Library bases that define no verb method: a class on them alone serves exactly the verbs the project writes. */
const VERBLESS_BASES = new Set(["Resource", "MethodView", "MethodResource", "View", "HTTPEndpoint", "object", "ABC", "Generic", "Protocol"]);
const VERBLESS_MODULES = /^(?:flask\.views|flask_rest(?:ful|x|plus)|starlette\.endpoints|abc|typing)(?:\.|$)/;

/** One verb of a served class; `method` null when nothing readable states the verbs. */
interface Served {
  method: string | null;
  handler: string;
  owner?: string;
  at: { file: string; line: number } | null;
  fn?: FunctionInfo;
  /** The nearest class stating each: the guards of its `decorators` list, the verb's own guards and request reads. */
  guards: GuardAttr[];
  classGuards: GuardAttr[];
  view?: FlaskViewClass["verbs"][string];
}

/**
 * Flask routes served by a class, joined across files: `@clubs.route("/<id>") class Club(Resource)` (flask-restx),
 * `api.add_resource(Club, "/clubs/<id>")` (flask-restful), `@blp.route("/") class Clubs(MethodView)` (flask-smorest)
 * and `add_url_rule("/clubs", view_func=Clubs.as_view("clubs"))`.
 *
 * Each verb method the class or a project base defines is one route with that method as its handler, on the method's
 * line (`registeredAt` when it is another file), narrowed by `methods=`; a class with none, on library bases only, serves
 * no route, and one whose base nobody can read is one row of unknown verb. The path follows the OBJECT the class is
 * registered on, not its file: several modules decorate with one namespace they import, and `add_namespace` states its
 * path elsewhere again. Blueprint, API prefix and namespace path compose in that order, a prefix at
 * `register_blueprint` replaces the blueprint's own, and an object attached at several paths is one route with
 * `aliases`. A registration on an object no file builds (a parameter, a framework that is no Flask) keeps the path its
 * own row got from the mounts, which is why this runs after them.
 */
export const flaskClassViews: RouteResolver = {
  id: "flask-class-views",
  languages: ["python"],
  priority: 40,
  afterMounts: true,
  consumes: [FLASK_WIRING],
  resolve(analyses: FileAnalysis[], ctx: ProjectContext): void {
    const wirings = flaskWirings(analyses);
    if (![...wirings.values()].some((w) => w.routes.length > 0)) return;

    const objects = new FlaskObjects(wirings, ctx);
    const classes = new ServedClasses(wirings, ctx);
    const added = new Map<FileAnalysis, RouteInfo[]>();
    const replaced = new Set<RouteInfo>();
    for (const a of analyses) {
      const routes = wirings.get(a.filePath)?.routes ?? [];
      if (routes.length === 0) continue;
      const own = new Map<string, RouteInfo[]>();
      for (const r of a.routes) {
        if (r.kind !== "api" || r.mount || !r.handler) continue;
        const key = `${r.line}\0${r.handler}`;
        (own.get(key) ?? own.set(key, []).get(key)!).push(r);
      }
      for (const route of routes) {
        const written = route.via === "resource" ? [] : (own.get(`${route.line}\0${route.cls}`) ?? []);
        const rows = placedRows(a, route, written, objects);
        const served = classes.serve(a.filePath, route);
        for (const r of written) replaced.add(r);
        for (const s of served) {
          // A verb a shared library's base class defines stays in the sub-project that serves it: two services use one base.
          const base = s.at ? ctx.fileOf(s.at.file) : undefined;
          const target = base && base.projectId === a.projectId ? base : a;
          const list = added.get(target) ?? added.set(target, []).get(target)!;
          for (const row of rows) list.push(verbRow(row, s, route, a, target));
        }
      }
    }
    // A blueprint registration no route row answered for stayed as a row of its own: its class routes carry the path now.
    for (const [file, lines] of objects.usedRegistrations) {
      for (const r of ctx.fileOf(file)?.routes ?? []) if (r.mount && lines.has(r.line)) replaced.add(r);
    }
    for (const a of analyses) {
      const more = added.get(a) ?? [];
      if (more.length === 0 && !a.routes.some((r) => replaced.has(r))) continue;
      const seen = new Set<string>();
      a.routes = [...a.routes.filter((r) => !replaced.has(r)), ...more.filter((r) => {
        const key = JSON.stringify([r.httpMethod, r.path, r.handler, r.line, r.owner, r.registeredAt?.file, r.registeredAt?.line]);
        return !seen.has(key) && !!seen.add(key);
      })];
    }
  },
};

type PlacedRow = Omit<RouteInfo, "httpMethod" | "handler" | "line" | "calls">;

/** The paths a class route is served at, each as a row without its verb. */
function placedRows(a: FileAnalysis, route: FlaskClassRoute, written: readonly RouteInfo[], objects: FlaskObjects): PlacedRow[] {
  const owner = route.receiver ? objects.resolve(a.filePath, route.receiver) : null;
  const rows: PlacedRow[] = [];
  let paths = route.paths.flatMap((p) => objects.pathText(a.filePath, p) ?? []);
  if (written.length > 0 && (!owner || paths.length < route.paths.length)) {
    // The path the row got on its own; one put together from parts lacks the prefix the object adds.
    const partial = owner && objects.placements(owner).some((p) => p.path !== "" || p.unresolved);
    const seen = new Set<string>();
    for (const r of written) {
      if (seen.has(r.path)) continue;
      seen.add(r.path);
      const { httpMethod: _m, handler: _h, line: _l, calls: _c, name: _n, ...rest } = r;
      rows.push(partial ? { ...rest, prefixUnresolved: rest.prefixUnresolved ?? `mount:${route.receiver!.name}` } : rest);
    }
  } else {
    // An API handed in as a parameter: its prefix is known only where every API of the project sits at the root.
    const unplaced: Placement = { path: "", mountedFrom: [], ...(objects.anyApiPrefix() ? { unresolved: `mount:${route.receiver?.name ?? "api"}` } : {}) };
    const placements = owner ? objects.placements(owner) : [unplaced];
    // `container.add_resource(ClubTable, "club-table")` on an object nobody knows names no URL.
    if (!owner && route.via === "resource") paths = paths.filter((p) => p.startsWith("/"));
    const join = owner?.kind === "blueprint" ? underBlueprint : joinPrefix;
    for (const path of paths) {
      const [first, ...rest] = [...new Map(placements.map((p) => [join(p.path, path), p])).entries()];
      const aliases = rest.filter(([, p]) => !p.unresolved).map(([full]) => full);
      rows.push({
        path: first![0],
        kind: "api",
        middleware: [],
        ...(first![1].unresolved ? { prefixUnresolved: first![1].unresolved } : {}),
        ...(aliases.length > 0 ? { aliases } : {}),
        // One of several placements being dead says nothing about the route.
        ...(placements.length === 1 && first![1].mountedFrom.length > 0 ? { mountedFrom: first![1].mountedFrom } : {}),
      });
    }
  }
  const prefix = owner ? objects.endpointPrefix(owner) : null;
  // flask-smorest names an undecorated endpoint after the class; the other libraries each derive one of their own.
  const endpoint = route.endpoint ?? (route.via === "decorator" && owner?.kind === "blueprint" ? route.cls : undefined);
  const name = endpoint === undefined || prefix === null
    ? (owner || route.via !== "view" ? undefined : written[0]?.name)
    : prefix + endpoint;
  return name === undefined ? rows : rows.map((r) => ({ ...r, name }));
}

/** One verb of the class at one of its paths. */
function verbRow(row: PlacedRow, s: Served, route: FlaskClassRoute, registered: FileAnalysis, target: FileAnalysis): RouteInfo {
  const { declaredIn: _d, middleware, auth, ...rest } = row;
  const moved = target !== registered;
  const fn = route.fn;
  const out: RouteInfo = {
    ...rest,
    httpMethod: s.method,
    handler: s.handler,
    ...(s.owner ? { owner: s.owner } : {}),
    calls: [],
    middleware: [...middleware],
    ...(auth ? { auth } : {}),
    line: s.at?.file === target.filePath ? s.at.line : route.line,
    ...(moved ? { registeredAt: { file: registered.filePath, line: route.line } } : {}),
    ...(fn && !moved ? { declaredIn: fn } : {}),
    ...(fn && moved ? { mountedFrom: [...(row.mountedFrom ?? []), { file: registered.filePath, fn }] } : {}),
  };
  const types = pathConverterTypes(row.path);
  const params = (s.fn?.params ?? []).flatMap((p) => {
    const bound = inferredParam(p.name, p.type ?? types.get(p.name) ?? null, row.path, null);
    return bound.binding ? [bound] : [];
  });
  for (const read of s.view?.reads ?? []) {
    const bound = inferredParam(read.name, read.type, row.path, read.binding);
    if (!params.some((p) => p.name === bound.name && p.binding === bound.binding)) params.push(bound);
  }
  // Guards stated on the registration are on the row already when the extractor wrote it.
  const outer = [...(route.guards ?? []), ...s.classGuards].filter((g) => !out.middleware.includes(g.text));
  return applyRouteMeta(out, { inheritedGuards: outer, guards: s.guards, params });
}

/** The verbs a class serves, read off its methods and its project bases'. */
class ServedClasses {
  private readonly views = new Map<string, FlaskViewClass>();
  private readonly chains = new Map<ClassRef, ClassRef[]>();

  constructor(wirings: ReadonlyMap<string, FlaskWiring>, private readonly ctx: ProjectContext) {
    for (const [file, w] of wirings) for (const v of w.views) this.views.set(`${file}\0${v.name}\0${v.line}`, v);
  }

  private viewOf(ref: ClassRef): FlaskViewClass | undefined {
    return this.views.get(`${ref.filePath}\0${ref.cls.name}\0${ref.cls.line}`);
  }

  serve(file: string, route: FlaskClassRoute): Served[] {
    const ref = route.clsLine !== undefined
      ? (this.ctx.classes.classesIn(file).find((c) => c.cls.name === route.cls && c.cls.line === route.clsLine) ?? this.ctx.classes.resolve(file, route.cls))
      : this.classOf(file, route.cls, route.line);
    const unknown = (at: Served["at"]): Served[] =>
      (route.methods ?? [null]).map((method) => ({ method, handler: route.cls, at, guards: [], classGuards: [] }));
    if (!ref) return unknown(null);

    const chain = this.chainOf(ref);
    const decorators = chain.map((c) => this.viewOf(c)?.decorators).find((d) => d !== undefined) ?? {};
    const guardsOf = (verb: string) => ownValue(decorators, verb) ?? ownValue(decorators, "*") ?? [];
    const methodRow = (name: string, method: string): Served | null => {
      for (const c of chain) {
        const fn = c.cls.methods.find((m) => m.name === name);
        const view = ownValue(this.viewOf(c)?.verbs, name);
        const line = fn?.line ?? view?.line;
        if (line === undefined) continue;
        return {
          method,
          handler: `${c.cls.name}.${name}`,
          // A verb the class inherits serves what the class's own body states.
          ...(c !== ref ? { owner: ref.cls.name } : {}),
          at: { file: c.filePath, line },
          ...(fn ? { fn } : {}),
          guards: view?.guards ?? [],
          classGuards: guardsOf(name),
          ...(view ? { view } : {}),
        };
      }
      return null;
    };
    const verbs = VIEW_VERBS.flatMap((v) => methodRow(v, v.toUpperCase()) ?? []);
    // `def on_get(self, req, resp)`: responder and Falcon name the verb so.
    if (verbs.length === 0) verbs.push(...VIEW_VERBS.flatMap((v) => methodRow(`on_${v}`, v.toUpperCase()) ?? []));
    // `methods` in the body of the class itself narrows as the registration's does; one a base states is computed anew.
    const narrowed = route.methods ?? this.viewOf(ref)?.methods;
    const readable = chain.every((c) => this.ctx.classes.supertypes(c).every((s) =>
      s.ref || VERBLESS_BASES.has(s.name) || VERBLESS_MODULES.test(s.importSource ?? "")));
    if (verbs.length > 0) {
      // Flask answers a listed HEAD with `get`.
      if (narrowed?.includes("HEAD") && !verbs.some((v) => v.method === "HEAD")) verbs.push(...[methodRow("get", "HEAD")].filter((v) => v !== null));
      const kept = narrowed ? verbs.filter((v) => narrowed.includes(v.method!)) : verbs;
      if (kept.length > 0 || readable) return kept;
    }

    // A plain `View` answers every method it lists with one function.
    const listed = route.methods ?? chain.map((c) => this.viewOf(c)?.methods).find((m) => m !== undefined) ?? ["GET"];
    const dispatched = listed.flatMap((m) => methodRow("dispatch_request", m) ?? []);
    if (dispatched.length > 0) return dispatched;
    // No library base anywhere: whatever serves such a class reads its verbs in a way of its own.
    const based = chain.some((c) => this.ctx.classes.supertypes(c).some((s) => !s.ref && s.name !== "object"));
    return readable && based ? [] : unknown({ file: ref.filePath, line: ref.cls.line });
  }

  /** The class a name stands for at a line, also one imported under another name (`Match as GameView`, `views.GameView`). */
  private classOf(file: string, name: string, line: number, depth = 0): ClassRef | null {
    const known = this.ctx.classes.resolve(file, name);
    if (known || depth > 8) return known;
    const dot = name.indexOf(".");
    const found = new Set(importedAs(this.ctx, file, dot < 0 ? name : name.slice(0, dot), line)
      .flatMap((t) => this.classOf(t.file, dot < 0 ? t.name : name.slice(dot + 1), Infinity, depth + 1) ?? []));
    return found.size === 1 ? [...found][0]! : null;
  }

  /** The class and its project bases in Python's order: a base two of them share comes after both. */
  private chainOf(ref: ClassRef): ClassRef[] {
    const known = this.chains.get(ref);
    if (known) return known;
    const out: ClassRef[] = [];
    const walk = (c: ClassRef, depth: number): void => {
      out.push(c);
      if (depth < 12 && out.length < 200) for (const s of this.ctx.classes.supertypes(c)) if (s.ref) walk(s.ref, depth + 1);
    };
    walk(ref, 0);
    const chain = out.filter((c, i) => out.lastIndexOf(c) === i);
    this.chains.set(ref, chain);
    return chain;
  }
}
