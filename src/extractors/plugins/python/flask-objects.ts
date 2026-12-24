import type { FileAnalysis, RouteInfo } from "../../../types/analysis.js";
import type { ProjectContext } from "../../../types/project.js";
import { listsOriginal } from "../../../core/import-scope.js";
import { isTestFile } from "../../../core/test-file-detector.js";
import { ownValue } from "../../shared/own-value.js";
import { trimTrailingSlashes } from "../shared/path-utils.js";
import { FLASK_WIRING, type FlaskAttachment, type FlaskName, type FlaskObject, type FlaskPath, type FlaskWiring } from "./flask-wiring.js";
import { joinPrefix } from "./route-arguments.js";

export type Built = FlaskObject & { file: string };

/** One path an object is reached under: `unresolved` names a part no file states (`path` is then what follows it). */
export interface Placement {
  path: string;
  unresolved?: string;
  mountedFrom: Array<{ file: string; fn: string }>;
}

/** Where an object attached nowhere stands. */
const AT_ROOT: Placement = { path: "", mountedFrom: [] };

/** What the rows of one registration share: its line and the handler it names. */
export const handlerKey = (r: Pick<RouteInfo, "line" | "handler">): string => `${r.line}\0${r.handler}`;

/** `items` by the `handlerKey` of their rows. */
export function byHandler<T>(items: readonly T[], rowOf: (item: T) => RouteInfo): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const key = handlerKey(rowOf(item));
    (out.get(key) ?? out.set(key, []).get(key)!).push(item);
  }
  return out;
}

/** A rule under a blueprint's prefix: Flask puts the slash between them, whichever side writes it. */
export function underBlueprint(prefix: string, rule: string): string {
  return prefix && rule ? `${trimTrailingSlashes(prefix)}/${rule.replace(/^\/+/, "")}` : prefix || rule;
}

/**
 * Where the import that binds `name` at `line` of `file` takes it from: the modules it may stand for, with the name
 * exported there. A function's own import binds in that function only, and wins there; `line` Infinity asks from
 * another module, which sees the module's own level.
 */
export function importedAs(ctx: ProjectContext, file: string, name: string, line: number): Array<{ file: string; name: string }> {
  const all = (ctx.fileOf(file)?.imports ?? []).filter((i) =>
    !i.isType && !listsOriginal(i, name) && (i.specifiers.includes(name) || ownValue(i.aliases, name) !== undefined));
  const held = all.filter((i) => i.scope && i.scope.line <= line && line <= i.scope.endLine);
  const inner = Math.min(...held.map((i) => i.scope!.endLine - i.scope!.line));
  const level = held.length > 0 ? held.filter((i) => i.scope!.endLine - i.scope!.line === inner) : all.filter((i) => !i.scope);
  // Of several in a row the last one before the line binds; of a guarded `try: … except ImportError: …` pair either may.
  const guarded = held.length === 0 && level.some((i) => i.loadSafe);
  const before = level.filter((i) => i.line <= line);
  const binding = guarded ? level : (before.length > 0 ? before : level).slice(-1);
  // The index answers for the file as a whole: only where one import binds the name is that this one.
  const indexed = all.length === 1 && binding.length === 1 ? ctx.importIndex.localFor(file, name) : null;
  const out = new Map<string, { file: string; name: string }>();
  for (const imp of binding) {
    const exported = ownValue(imp.aliases, name) ?? name;
    for (const target of [ctx.resolveModule(file, imp.source), indexed]) {
      if (target && target !== file) out.set(`${target}\0${exported}`, { file: target, name: exported });
    }
  }
  return [...out.values()];
}

/** file → its wiring fact. */
export function flaskWirings(analyses: readonly FileAnalysis[]): Map<string, FlaskWiring> {
  const out = new Map<string, FlaskWiring>();
  for (const a of analyses) {
    const fact = a.routeFacts?.find((f) => f.kind === FLASK_WIRING);
    if (fact) out.set(a.filePath, fact.data as FlaskWiring);
  }
  return out;
}

/** The blueprints, APIs and namespaces of the project by the name code reads them under, and where each is attached. */
export class FlaskObjects {
  /** file → the lines of the `register_blueprint` calls a class route's path went through. */
  readonly usedRegistrations = new Map<string, Set<number>>();
  private readonly attached = new Map<Built, Array<FlaskAttachment & { file: string }>>();
  private readonly memo = new Map<Built, Placement[]>();
  private readonly stack = new Set<Built>();
  private readonly byFile = new Map<string, Built[]>();
  /** file → `scope`, `variable` → its objects in the file's order. */
  private readonly byName = new Map<string, Map<string, Built[]>>();
  private prefixedApi?: boolean;

  constructor(wirings: ReadonlyMap<string, FlaskWiring>, private readonly ctx: ProjectContext) {
    for (const [file, w] of wirings) {
      const own = w.objects.map((o) => ({ ...o, file }));
      const names = new Map<string, Built[]>();
      for (const o of own) (names.get(`${o.scope}\0${o.variable}`) ?? names.set(`${o.scope}\0${o.variable}`, []).get(`${o.scope}\0${o.variable}`)!).push(o);
      this.byFile.set(file, own);
      this.byName.set(file, names);
    }
    for (const [file, w] of wirings) {
      for (const at of w.attachments) {
        const child = this.resolve(file, at.child);
        if (child) (this.attached.get(child) ?? this.attached.set(child, []).get(child)!).push({ ...at, file });
      }
    }
  }

  /** The object a name stands for at its place in `file`: the function's own, the module's, or the one it imports; null when none is known. */
  resolve(file: string, ref: FlaskName): Built | null {
    const parts = ref.name.split(".");
    if (parts[0] === "self") {
      const own = (this.byFile.get(file) ?? []).filter((o) => o.variable === ref.name);
      return own.length === 1 ? own[0]! : null;
    }
    if (ref.scope !== 0) return parts.length === 1 ? this.lastOf(file, ref.name, ref.scope, ref.line) : null;
    if (parts.length === 1) return this.inModule(file, ref.name, ref.line, 0);
    // `clubs.blueprint`: the module the head imports, else the one the dotted path names (`import league.clubs`).
    const name = parts.pop()!;
    const module = (parts.length === 1 ? this.ctx.importIndex.localFor(file, parts[0]!) : null) ?? this.ctx.resolveModule(file, parts.join("."));
    return module ? this.inModule(module, name, Infinity, 0) : null;
  }

  private lastOf(file: string, variable: string, scope: number, line: number): Built | null {
    const all = this.byName.get(file)?.get(`${scope}\0${variable}`) ?? [];
    return all.filter((o) => o.line <= line).at(-1) ?? all.at(-1) ?? null;
  }

  private inModule(file: string, name: string, line: number, depth: number): Built | null {
    const own = this.lastOf(file, name, 0, line);
    if (own || depth > 8) return own;
    // Two imports of one name (`try: … except ImportError: …`) that reach different objects name neither.
    const found = new Set(importedAs(this.ctx, file, name, line).flatMap((t) => this.inModule(t.file, t.name, Infinity, depth + 1) ?? []));
    return found.size === 1 ? [...found][0]! : null;
  }

  /** Every path an object is reached under, the known ones first, each in the order the code attaches it; one empty path when it is attached nowhere. */
  placements(o: Built): Placement[] {
    const known = this.memo.get(o);
    if (known) return known;
    if (this.stack.has(o)) return [AT_ROOT];
    this.stack.add(o);
    const all = this.compute(o);
    const out = [...all.filter((p) => !p.unresolved), ...all.filter((p) => p.unresolved)];
    this.stack.delete(o);
    this.memo.set(o, out);
    return out;
  }

  /** The calls that attach an object as `kind`; a test's own wiring counts only where no other code attaches it. */
  attachments(o: Built, kind: FlaskAttachment["kind"]): Array<FlaskAttachment & { file: string }> {
    const all = (this.attached.get(o) ?? []).filter((a) => a.kind === kind);
    const production = all.filter((a) => !isTestFile(a.file, "python"));
    return production.length > 0 ? production : all;
  }

  private compute(o: Built): Placement[] {
    const under = (ref: FlaskName | null | undefined, file: string): Placement[] => {
      const parent = ref ? this.resolve(file, ref) : null;
      return parent ? this.placements(parent) : [AT_ROOT];
    };
    if (o.kind === "api") {
      const inits = this.attachments(o, "init");
      const bases = o.parent || inits.length === 0 ? under(o.parent, o.file) : inits.flatMap((a) => under(a.parent, a.file));
      return bases.map((b) => this.extend(b, o.path, o.file));
    }
    const kind = o.kind;
    const calls = this.attachments(o, kind);
    if (kind === "blueprint") {
      if (calls.length === 0) return [this.extend(AT_ROOT, o.path, o.file)];
      return calls.flatMap((a) => {
        (this.usedRegistrations.get(a.file) ?? this.usedRegistrations.set(a.file, new Set()).get(a.file)!).add(a.line);
        return under(a.parent, a.file).map((b) => this.extend(b, a.path ?? o.path, a.path === undefined ? o.file : a.file, a, underBlueprint));
      });
    }
    // A namespace's own path is `path=`, else its name; an empty path counts as none.
    const stated: FlaskPath = o.path || (o.name === undefined ? { expr: o.variable } : `/${o.name}`);
    const own = typeof stated === "string" ? trimTrailingSlashes(stated) : stated;
    // An API keeps the path a namespace was first added under and ignores a later one.
    const first = new Map<string, FlaskAttachment & { file: string }>();
    const builder = o.parent ? this.resolve(o.file, o.parent) : null;
    for (const a of calls) {
      const api = a.parent ? this.resolve(a.file, a.parent) : null;
      if (api && api === builder) continue;
      const key = api ? `${api.file}\0${api.line}\0${api.variable}\0${a.file}` : `${a.file}\0${a.parent?.scope}\0${a.parent?.name}`;
      const known = first.get(key);
      if (!known || a.line < known.line) first.set(key, a);
    }
    const placed = [...first.values()].flatMap((a) => under(a.parent, a.file).map((b) => this.extend(b, a.path || own, a.path ? a.file : o.file, a)));
    if (o.parent) placed.unshift(...under(o.parent, o.file).map((b) => this.extend(b, own, o.file)));
    if (placed.length > 0) return placed;
    // Added by code this pass cannot follow (a loop over a list): the namespace is served somewhere, under an unknown prefix.
    return [{ ...this.extend(AT_ROOT, own, o.file), unresolved: `mount:${o.variable}` }];
  }

  /** A path part's text, a constant of another module read there; null when no file states it. */
  pathText(file: string, part: string | { expr: string }): string | null {
    const value = (expr: string) => this.ctx.moduleValue?.(file, expr) ?? null;
    // `Paths.CLUBS.value`: an enum's member, whose class states the text (a string has no `value`).
    const text = typeof part === "string" ? part : (value(part.expr) ?? (/\.\w+\.value$/.test(part.expr) ? value(part.expr.slice(0, -".value".length)) : null));
    return text === null || text.includes("${") ? null : text;
  }

  /** Whether some API of the project serves under a prefix. */
  anyApiPrefix(): boolean {
    return (this.prefixedApi ??= [...this.byFile.values()].flat().some((o) => o.kind === "api" && this.placements(o).some((p) => p.path !== "" || p.unresolved)));
  }

  /** `base` with one more part; an unknown part leaves only what follows it. */
  private extend(base: Placement, part: FlaskPath, file: string, call?: { file: string; fn?: string }, join = joinPrefix): Placement {
    const mountedFrom = call?.fn ? [...base.mountedFrom, { file: call.file, fn: call.fn }] : base.mountedFrom;
    if (part === undefined || part === "") return { ...base, mountedFrom };
    const text = this.pathText(file, part);
    if (text === null) return { path: "", unresolved: `mount:${(part as { expr: string }).expr}`, mountedFrom };
    return { ...base, path: join(base.path, text), mountedFrom };
  }

  /** What `url_for` puts before an endpoint registered on the object: the name of the blueprint it hangs on; null when unknown. */
  endpointPrefix(o: Built, depth = 0): string | null {
    if (depth > 8) return null;
    if (o.kind === "blueprint") {
      const calls = this.attachments(o, "blueprint");
      // A blueprint inside another is named by both.
      if (o.name === undefined || calls.some((a) => a.parent && this.resolve(a.file, a.parent)?.kind === "blueprint")) return null;
      return `${o.name}.`;
    }
    const calls = this.attachments(o, o.kind === "api" ? "init" : "namespace");
    const parents = [...(o.parent ? [{ ref: o.parent, file: o.file }] : []), ...calls.flatMap((a) => (a.parent ? [{ ref: a.parent, file: a.file }] : []))];
    const names = new Set(parents.map((p) => {
      const parent = this.resolve(p.file, p.ref);
      return parent ? this.endpointPrefix(parent, depth + 1) : o.kind === "api" ? "" : null;
    }));
    return names.size === 1 ? [...names][0]! : null;
  }
}
