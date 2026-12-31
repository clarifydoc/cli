import { isTestFile } from "../../../core/test-file-detector.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { folderOf } from "../shared/path-utils.js";
import type { CallSite, CFunction, CSource } from "./c-source.js";
import { lastOf, type Classes, type ClassRef } from "./classes.js";
import { nearness } from "./includes.js";

/** A function and the source it stands in. */
export interface Place {
  source: CSource;
  fn: CFunction;
}

/** The function a call means, and what it runs on. */
export interface Called extends Place {
  /** The class of the object: that of the receiver, or for one on `this` the class the caller belongs to. */
  object: ClassRef | null;
  isOnThis: boolean;
}

/** Which function a name means where it is written. */
export interface Calls {
  /**
   * A name as `CFunction.calls` has it. A plain one means a method of the caller's class or of one it derives from, else a
   * function: the file's own, else the nearest one another file can reach. One with a receiver means a method of the class
   * that this is a variable of, or that it names. What is not known means nothing.
   *
   * Overloads and a variable that the function declares twice need the call: of overloads the one that takes as many
   * arguments, where that is one. Without a `site` they mean what every call of the name in the function does.
   */
  called(name: string, from: Place, site?: Partial<CallSite>): Promise<Called | null>;
  /** The body a class runs for a method, its own or that of the nearest base; of overloads the one that takes `args`. */
  methodOf(of: ClassRef, name: string, args: number): Promise<Place | null>;
  /** The class of an object as written (`lineupBox`, `this.box`) on a line, and whether it is the caller's own. */
  objectOf(path: readonly string[], from: Place, line: number): { cls: ClassRef; isThis: boolean } | null;
  /** The class a function is a method of. */
  classOf(place: Place): ClassRef | null;
}

/** The call has to say which is meant: there are overloads, or two variables of one name. */
const UNCLEAR = "unclear";

/** The types of the parameters: overloads differ in them, two arms of an `#if` do not. */
export const signatureOf = (fn: CFunction): string => fn.params.map((p) => fn.types.get(p)?.[0]?.type ?? "").join();

/** The one of `fns`, all of one name, that a call with so many arguments means. */
function overloadOf(fns: readonly CFunction[], args: number | undefined): CFunction | typeof UNCLEAR {
  const one = (of: readonly CFunction[]): CFunction | undefined => (new Set(of.map(signatureOf)).size === 1 ? of[0] : undefined);
  const exact = fns.filter((f) => f.params.length === args);
  // Fewer arguments than parameters leave the defaults.
  const fitting = exact.length > 0 ? exact : fns.filter((f) => f.params.length > (args ?? Infinity));
  return one(fns) ?? one(fitting) ?? UNCLEAR;
}

/** The type a name is declared with where `line` stands, the innermost declaration first. */
function typeAt(fn: CFunction, name: string, line: number | undefined): string | typeof UNCLEAR | undefined {
  const all = fn.types.get(name);
  if (!all || new Set(all.map((t) => t.type)).size === 1) return all?.[0]!.type;
  if (line === undefined) return UNCLEAR;
  const holding = all.filter((t) => t.line <= line && line <= t.endLine);
  const innermost = holding.filter((t) => holding.every((o) => o.line <= t.line));
  return new Set(innermost.map((t) => t.type)).size === 1 ? innermost[0]!.type : holding.length > 0 ? UNCLEAR : undefined;
}

/** The nearest of `candidates` to `from`; more than one where several are equally near. */
export function nearestOf<T>(candidates: readonly T[], near: (c: T) => number): { hits: T[]; near: number } {
  let best = -1;
  let hits: T[] = [];
  for (const c of candidates) {
    const n = near(c);
    if (n > best) {
      best = n;
      hits = [c];
    } else if (n === best) hits.push(c);
  }
  return { hits, near: best };
}

export function readCalls(cFiles: readonly FileAnalysis[], classes: Classes, sourceOf: (a: FileAnalysis) => Promise<CSource | null>): Calls {
  const definers = new Map<string, FileAnalysis[]>();
  for (const a of cFiles) {
    for (const f of a.functions) {
      const named = definers.get(f.name);
      if (!named) definers.set(f.name, [a]);
      else if (!named.includes(a)) named.push(a);
    }
  }
  /** The function of a file outside every class; of a C file's the first: another one stands in another arm of an `#if`. */
  const freeOf = (source: CSource, name: string, args: number | undefined): Place | typeof UNCLEAR | null => {
    const all = source.functions.filter((f) => f.name === name && f.owner === null);
    if (all.length === 0) return null;
    const fn = source.file.language === "c" ? all[0]! : overloadOf(all, args);
    return fn === UNCLEAR ? fn : { source, fn };
  };
  const functionNamed = async (name: string, from: CSource, args: number | undefined): Promise<Place | typeof UNCLEAR | null> => {
    const own = freeOf(from, name, args);
    if (own) return own;
    const isTest = isTestFile(from.file.filePath, from.file.language);
    const others = (definers.get(name) ?? []).filter(
      (a) => a.projectId === from.file.projectId && (isTest || !isTestFile(a.filePath, a.language)) && a.functions.some((f) => f.name === name && f.isExported),
    );
    const { hits } = nearestOf(others, (a) => nearness(folderOf(from.file.filePath), folderOf(a.filePath)));
    const source = hits.length === 1 ? await sourceOf(hits[0]!) : null;
    return source && freeOf(source, name, args);
  };
  const classOf: Calls["classOf"] = ({ source, fn }) => (fn.owner === null ? null : classes.owning(fn.owner, source.file));
  /** The body for a method; `null` for one the classes declare and nothing defines, `undefined` where they have none. */
  const inChain = async (of: ClassRef, name: string, args: number | undefined): Promise<Place | typeof UNCLEAR | null | undefined> => {
    for (const c of classes.chain(of)) {
      const own = classes.own(c, name);
      const bodies: Place[] = [];
      for (const { file, cls, method } of own) {
        const source = await sourceOf(file);
        const fn = source?.functions.find((f) => f.owner === cls.name && f.name === name && f.line === method.line);
        if (source && fn && source.hasBody(fn)) bodies.push({ source, fn });
      }
      if (bodies.length > 0) {
        const fn = overloadOf(bodies.map((b) => b.fn), args);
        return fn === UNCLEAR ? fn : bodies.find((b) => b.fn === fn)!;
      }
      if (own.length > 0) return null;
    }
    return undefined;
  };
  const objectOf = (path: readonly string[], from: Place, line: number | undefined): { cls: ClassRef; isThis: boolean } | typeof UNCLEAR | null => {
    const own = classOf(from);
    let at: ClassRef | null = own;
    const [head, ...rest] = path;
    if (head === undefined || head === "this") return own && rest.length === 0 ? { cls: own, isThis: true } : own && inFields(own, rest);
    const type = typeAt(from.fn, head, line);
    if (type === UNCLEAR) return type;
    if (type !== undefined) at = classes.ofType(type, from.source.file, from.fn.owner);
    else if (from.fn.params.includes(head)) return null;
    else {
      at = own && classes.ofField(own, head);
      if (!at) {
        // No variable: a class, whose own function the call names, or which the caller derives from.
        const cls = classes.named(path.join("::"), from.source.file, from.fn.owner);
        const isBase = !!cls && !!own && classes.chain(own).some((c) => c.cls === cls.cls);
        return cls && { cls, isThis: isBase };
      }
    }
    return at && inFields(at, rest);
  };
  const inFields = (of: ClassRef, fields: readonly string[]): { cls: ClassRef; isThis: false } | null => {
    let at: ClassRef | null = of;
    for (const field of fields) at = at && classes.ofField(at, field);
    return at && { cls: at, isThis: false };
  };
  const find = async (name: string, from: Place, site: Partial<CallSite> = {}): Promise<Called | typeof UNCLEAR | null> => {
    const method = lastOf(name);
    if (method === name) {
      const own = classOf(from);
      const body = own ? await inChain(own, name, site.args) : undefined;
      if (body !== undefined) return body && body !== UNCLEAR ? { ...body, object: own, isOnThis: true } : body;
      const fn = await functionNamed(name, from.source, site.args);
      return fn && fn !== UNCLEAR ? { ...fn, object: null, isOnThis: false } : fn;
    }
    if (from.source.file.language === "c") return null;
    const object = objectOf(name.split(".").slice(0, -1), from, site.line);
    if (object === UNCLEAR) return object;
    const body = object && (await inChain(object.cls, method, site.args));
    if (body === UNCLEAR) return body;
    // `LineupBox::open(…)` in a class that derives from it runs on the caller's own object.
    return body ? { ...body, object: object.isThis ? classOf(from) : object.cls, isOnThis: object.isThis } : null;
  };
  /** What every call of the name in the function means, where that is one. */
  const atEachSite = async (name: string, from: Place): Promise<Called | null> => {
    let all: Called | null = null;
    for (const { at } of from.source.callsIn(from.fn, name)) {
      const hit = await find(name, from, from.source.siteAt(at));
      if (!hit || hit === UNCLEAR || (all && all.fn !== hit.fn)) return null;
      all = hit;
    }
    return all;
  };
  const found = new Map<CFunction, Map<string, Promise<Called | typeof UNCLEAR | null>>>();
  return {
    async called(name, from, site) {
      let known = found.get(from.fn);
      if (!known) found.set(from.fn, (known = new Map()));
      let hit = known.get(name);
      if (!hit) known.set(name, (hit = find(name, from)));
      const any = await hit;
      if (any !== UNCLEAR) return any;
      if (!site) return atEachSite(name, from);
      const here = await find(name, from, site);
      return here === UNCLEAR ? null : here;
    },
    async methodOf(of, name, args) {
      const body = await inChain(of, name, args);
      return body === UNCLEAR ? null : (body ?? null);
    },
    objectOf(path, from, line) {
      const object = objectOf(path, from, line);
      return object === UNCLEAR ? null : object;
    },
    classOf,
  };
}
