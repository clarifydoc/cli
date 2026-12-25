/**
 * Overrides and the declarations they override, read from a finished analysis: the class graph's
 * `extends` / `implements` edges for the hierarchy, each class's methods from its file's analysis,
 * and the linker's fan-out edges (`relation: "implements"` — an interface or abstract method to its
 * implementations) for what the graph alone would miss. What `clarifydoc_trace direction=overrides`
 * answers, and what a signature change judges: an override still declaring the old signature
 * no longer overrides the new one.
 *
 * Of a name a class declares several times, the overload that answers the method is told as the fan-out tells it
 * (`pairingOf`), so both name one declaration.
 */
import { ensureLanguagesLoaded, manifestFor, pluginFor } from "../extractors/registry.js";
import type { ClassGraph, ClassInfo, FileAnalysis, FunctionInfo, SymbolLink } from "../types/analysis.js";
import { bodyAnswering, classTypeParameters, fitsRequirement, implementingOverloads, isOwnStatic, mayBeDefaultOf } from "./fanout-overloads.js";
import { byOrdinal } from "./ordinal.js";
import { bareSymbol, ownerIndex, type OwnerIndex } from "./owner-paths.js";

/** How far up or down a hierarchy is followed. */
const MAX_DEPTH = 12;

/** A method declared in the hierarchy of another, located. */
export interface OverrideRow {
  file: string;
  /** The id call links name it by: `Class.method`, an overload with its parameter types (`Class.method(int)`). */
  symbol: string;
  line: number;
  /** Classes between the two (1 = a direct subclass or base). */
  depth: number;
  /** Declared without a body: an interface method, or an abstract one. */
  abstract?: boolean;
}

/** The classes a file declares, with their methods — all this reads of a file's analysis. */
export type ClassesOf = (file: string) => Promise<FileClasses | null>;
type FileClasses = Pick<FileAnalysis, "classes"> & Partial<Pick<FileAnalysis, "language">>;

/** A class in the hierarchy: `${file}::${name}`, the class graph's node id. */
type ClassId = string;

/** Bases and subclasses of every project class, from the class graph's inheritance edges. */
export interface InheritanceIndex {
  parents: Map<ClassId, ClassId[]>;
  children: Map<ClassId, ClassId[]>;
}

export function inheritanceIndex(graph: ClassGraph | undefined): InheritanceIndex {
  const parents = new Map<ClassId, ClassId[]>();
  const children = new Map<ClassId, ClassId[]>();
  const nodes = new Map((graph?.nodes ?? []).map((n) => [n.id, n]));
  for (const e of graph?.edges ?? []) {
    if (!e.byKind.extends && !e.byKind.implements) continue;
    const from = nodes.get(e.source);
    const to = nodes.get(e.target);
    if (!from || !to || from.isExternal || to.isExternal || from.isFile || to.isFile || e.source === e.target) continue;
    (parents.get(e.source) ?? parents.set(e.source, []).get(e.source)!).push(e.target);
    (children.get(e.target) ?? children.set(e.target, []).get(e.target)!).push(e.source);
  }
  return { parents, children };
}

/**
 * The classes below `id`, transitively and nearest first (the inheritance edges), by class id. The walk stops once
 * `cap` classes are seen, so a very wide hierarchy answers with a prefix of it.
 */
export function descendants(index: InheritanceIndex, id: ClassId, cap: number): ClassId[] {
  const queue = [id];
  const seen = new Set(queue);
  for (let i = 0; i < queue.length && seen.size <= cap; i++) {
    for (const child of index.children.get(queue[i]!) ?? []) if (!seen.has(child)) { seen.add(child); queue.push(child); }
  }
  return queue.slice(1);
}

const classId = (file: string, name: string): ClassId => `${file}::${name}`;
const splitId = (id: ClassId): { file: string; name: string } => {
  const at = id.indexOf("::"); // a path holds no `::`, a class name may (`League::Club`)
  return { file: id.slice(0, at), name: id.slice(at + 2) };
};

/** The ids of a file's symbols, read once per analysis: question after question asks for the same files. */
const idIndexes = new WeakMap<object, OwnerIndex>();

const idsOf = (a: Pick<FileAnalysis, "classes">): OwnerIndex => once(idIndexes, a, () => ownerIndex(a as FileAnalysis));

/** What `memo` holds for `key`, made on first ask. */
function once<K, V extends object>(memo: { get(key: K): V | undefined; set(key: K, value: V): unknown }, key: K, make: () => V): V {
  let value = memo.get(key);
  if (!value) memo.set(key, (value = make()));
  return value;
}

/** A method a class declares, under the id the links name it by. */
interface Member {
  symbol: string;
  fn: FunctionInfo;
  /** Declared without a body: an interface method, or an abstract one. */
  abstract: boolean;
  /** A static of an interface's own (`isOwnStatic`): nothing below answers it. */
  ownStatic: boolean;
  /** Declared by an extension of the type (`ClassInfo.extension`), not by its declaration. */
  extension: boolean;
}

/** A class as its file writes it: its declaration, and its extensions in that file (`ClassInfo.extension`). */
interface ClassAt {
  parts: ClassInfo[];
  ids: OwnerIndex;
  language: FileAnalysis["language"] | undefined;
}

/** What one class declares of one method name. */
interface Declared {
  id: ClassId;
  file: string;
  language: FileAnalysis["language"] | undefined;
  parts: ClassInfo[];
  members: Member[];
  /** The members are one: a later definition of the name replaces the earlier ones (`calls.noOverloads`). */
  redefines: boolean;
}

/** The fan-out edges of a list, by the method name, the interface's file and the implementation's file (`fanoutKey`). */
const fanoutIndexes = new WeakMap<readonly SymbolLink[], { length: number; index: ReadonlyMap<string, SymbolLink[]> }>();

const fanoutKey = (method: string, source: string, target: string): string => `${method}|${source}|${target}`;

/** Read once per list, as a server asks the same analysis question after question. An edge stands under the pair of files and under each alone. */
function fanoutIndex(links: readonly SymbolLink[]): ReadonlyMap<string, SymbolLink[]> {
  const read = fanoutIndexes.get(links);
  if (read?.length === links.length) return read.index;
  const index = new Map<string, SymbolLink[]>();
  fanoutIndexes.set(links, { length: links.length, index });
  for (const l of links) {
    if (l.relation !== "implements") continue;
    const name = methodName(l.sourceSymbol);
    for (const key of [fanoutKey(name, l.sourceFile, l.targetFile), fanoutKey(name, l.sourceFile, ""), fanoutKey(name, "", l.targetFile)]) {
      (index.get(key) ?? index.set(key, []).get(key)!).push(l);
    }
  }
  return index;
}

/** One reading of a hierarchy: each file's classes read once, and what one class's methods answer of another's (`Pairing`). */
class Hierarchy {
  private readonly files = new Map<string, Promise<{ analysis: FileClasses; ids: OwnerIndex } | null>>();
  private readonly classes = new Map<ClassId, Promise<ClassAt | null>>();
  private readonly members = new Map<string, Promise<Declared>>();
  private readonly pairings = new Map<string, Promise<Pairing>>();
  private readonly fanout: ReadonlyMap<string, SymbolLink[]>;

  constructor(readonly index: InheritanceIndex, links: readonly SymbolLink[], private readonly classesOf: ClassesOf) {
    this.fanout = fanoutIndex(links);
  }

  /** The fan-out edges of a method name from one file, into one, or both. */
  fanoutOf(method: string, files: { source?: string; target?: string }): readonly SymbolLink[] {
    return this.fanout.get(fanoutKey(method, files.source ?? "", files.target ?? "")) ?? [];
  }

  /** How the methods of one name a class declares answer the ones a class above it does. */
  pairing(above: Declared, below: Declared, method: string): Promise<Pairing> {
    return once(this.pairings, `${method}|${above.id}|${below.id}`, () => pairingOf(above, below, this.fanoutOf(method, { source: above.file, target: below.file })));
  }

  /**
   * The class a node id names, with its extensions in the file: `name` is the class graph's id symbol, a nested class's
   * owner path (`Left.Builder`) or a top-level class's own name.
   */
  classAt(id: ClassId): Promise<ClassAt | null> {
    return once(this.classes, id, () => this.readClass(id));
  }

  private async readClass(id: ClassId): Promise<ClassAt | null> {
    const { file, name } = splitId(id);
    const at = await once(this.files, file, () => this.classesOf(file).then((a) => a && { analysis: a, ids: idsOf(a) }));
    if (!at) return null;
    const classes = at.analysis.classes ?? [];
    const named = classes.filter((c) => at.ids.classSymbol(c.name, c.line) === name);
    const first = named[0] ?? classes.find((c) => c.name === name);
    return first ? { ids: at.ids, language: at.analysis.language, parts: [first, ...named.filter((c) => c !== first && (c.extension || first.extension))] } : null;
  }

  declared(id: ClassId, method: string): Promise<Declared> {
    return once(this.members, `${method}|${id}`, () => this.readDeclared(id, method));
  }

  private async readDeclared(id: ClassId, method: string): Promise<Declared> {
    const { file } = splitId(id);
    const at = await this.classAt(id);
    const members = at?.parts.flatMap((c) => c.methods.filter((m) => m.name === method && !m.synthetic).map((fn) => ({
      symbol: at.ids.functionSymbol(`${c.name}.${method}`, fn.line), fn, abstract: !!fn.abstract || c.kind === "interface",
      ownStatic: c.kind === "interface" && isOwnStatic(fn),
      extension: !!c.extension,
    })));
    const redefines = !!at?.language && !!members && members.length > 1 && !!(await loaded(at.language))?.calls?.noOverloads;
    return { id, file, language: at?.language, parts: at?.parts ?? [], members: members ?? [], redefines };
  }
}

/** The method a link's symbol names, without its class and its overload / trait / cfg suffix (`fmt` of `Club.fmt(fmt.Display)`). */
function methodName(symbol: string): string {
  const bare = bareSymbol(symbol);
  return bare.slice(bare.lastIndexOf(".") + 1);
}

/** One name in two classes of a hierarchy: what the methods of the lower one answer of the upper one's. */
interface Pairing {
  /** The fan-out states an edge from one of the upper methods to one of the lower. */
  fannedOut: boolean;
  /** The methods of the lower class that override or implement one of the upper's. */
  answering(method: Member): readonly Member[];
}

/**
 * The methods of `below` that override or implement one of `above`'s are the ones the linker fanned it out to there; a
 * method it fanned another requirement of the name out to is that one's. An edge to an overload that takes another number
 * of arguments says nothing. Else, in a language with no overloads the one body answering it, and in the others the
 * overloads `implementingOverloads` keeps, or the ones whose parameters fit (`fitsRequirement`) where it tells nothing.
 * An overload whose types fit no requirement may spell one of them another way (an alias): `spelledApart`.
 */
async function pairingOf(above: Declared, below: Declared, fanout: readonly SymbolLink[]): Promise<Pairing> {
  const { members, language } = below;
  const requirements = requirementsOf(above);
  const manifest = language && manifestFor(language);
  const labelsBind = !!manifest?.bindingLabels;
  const takesArguments = (r: Member, m: Member): boolean => !manifest?.overloadedMembers || mayBeDefaultOf(r.fn, m.fn, undefined, labelsBind);
  const linked = new Map<Member, Member[]>();
  const claimed = new Set<Member>();
  let fannedOut = false;
  for (const l of fanout) {
    const to = members.find((m) => m.symbol === l.targetSymbol && m.fn.line === l.targetLine);
    const from = to && above.members.find((m) => m.symbol === l.sourceSymbol && m.fn.line === l.sourceLine);
    if (!to || !from) continue;
    fannedOut = true;
    if (!takesArguments(from, to)) continue;
    (linked.get(from) ?? linked.set(from, []).get(from)!).push(to);
    claimed.add(to);
  }
  /** A pairing that reads the members only where no edge names them, each upper method once. */
  const told = (read: (method: Member) => readonly Member[]): Pairing => {
    const answers = new Map(linked as Map<Member, readonly Member[]>);
    return { fannedOut, answering: (method) => (method.ownStatic ? [] : once(answers, method, () => read(method))) };
  };
  const lone = above.members.length < 2 && members.length < 2;
  if (!manifest || (lone && !manifest.overloadedMembers)) return told(() => members);
  const calls = (await loaded(language))?.calls;
  if (calls?.noOverloads) {
    return told((method) => {
      const body = bodyAnswering(method.fn, members.map((m) => m.fn));
      return members.filter((m) => m.fn === body);
    });
  }
  const typeKey = calls?.overloadTypeKey ? (t: string) => calls.overloadTypeKey!(t) : undefined;
  const [upper, lower] = [typeParametersOf(above), typeParametersOf(below)];
  const bindings = Object.assign({}, ...below.parts.map((c) => c.memberTypeAliases)) as Record<string, string>;
  const fits = (r: Member, m: Member): boolean => fitsRequirement(r.fn, upper, m.fn, lower, typeKey, { labelsBind, bindings });
  const several = requirements.length > 1 || members.length > 1;
  // Where neither language gives a type a second name, types keyed apart are two types.
  const noAliases = !!calls?.noTypeAliases && !!above.language && (await loaded(above.language))?.calls?.noTypeAliases === true;
  let apart: ReadonlyMap<Member, readonly Member[]> | undefined = several && noAliases ? new Map() : undefined;
  return told((method) => {
    const siblings = requirements.filter((m) => m !== method).map((m) => m.fn);
    const fit = implementingOverloads(method.fn, upper, members.map((m) => m.fn), lower, typeKey, { labelsBind, siblings, bindings });
    const open = members.filter((m) => !claimed.has(m) && (!fit || fit.includes(m.fn)));
    if (!manifest.overloadedMembers) return open;
    const kept = open.filter((m) => (fit ? takesArguments(method, m) : fits(method, m)));
    if (kept.length > 0) return kept;
    apart ??= spelledApart(requirements.filter((r) => !linked.has(r)), members, claimed, fits, (r, m) => mayBeDefaultOf(r.fn, m.fn, several ? typeKey : undefined, labelsBind));
    return apart.get(method) ?? [];
  });
}

/**
 * The overloads whose stated types fit no requirement of the name, by the requirement they are taken to answer: a type the
 * key cannot join (`blow(Count seconds)` of `using Count = System.Int32`) reads like another type, so only a requirement
 * no overload fits comes into question, and one the arguments and value types leave open (`mayBe`). The class's one method
 * of the name answers the one such requirement. Otherwise the one whose parameters carry the names of this overload and
 * of no other is taken, and where none is told, every one if the declaration says that it overrides, else none: it may be
 * an overload of its own (`Handle(GoalEvent message)`, `Handle(CardEvent message)` under a `Handle(Report message)`).
 */
function spelledApart(
  requirements: readonly Member[], members: readonly Member[], claimed: ReadonlySet<Member>,
  fits: (r: Member, m: Member) => boolean, mayBe: (r: Member, m: Member) => boolean,
): ReadonlyMap<Member, readonly Member[]> {
  const out = new Map<Member, Member[]>();
  const bodies = members.filter((m) => !claimed.has(m) && (!m.fn.isStatic || m.fn.overrides) && !requirements.some((r) => fits(r, m)));
  if (bodies.length === 0) return out;
  const left = requirements.filter((r) => !members.some((m) => fits(r, m)));
  const names = (m: Member): string => m.fn.params.filter((p) => !p.isReceiver && !p.phantom).map((p) => p.name).join();
  for (const m of bodies) {
    const open = left.filter((r) => mayBe(r, m));
    const alike = bodies.some((b) => b !== m && names(b) === names(m));
    const named = alike ? [] : open.filter((r) => names(r) === names(m));
    const answered = open.length === 1 && members.length === 1 ? open : named.length === 1 ? named : m.fn.overrides ? open : [];
    for (const r of answered) (out.get(r) ?? out.set(r, []).get(r)!).push(m);
  }
  return out;
}

/**
 * The methods of `above` that `methods`, some of `own`'s, override or implement: each one that one of them answers
 * (`Pairing`). In a language with no overloads one body answers every signature written above it, so where the linker
 * states no edge the one declaration closest to it stands for them.
 */
async function answeredBy(tree: Hierarchy, methods: readonly Member[], own: Declared, above: Declared, method: string): Promise<Member[]> {
  const requirements = requirementsOf(above);
  const pairing = await tree.pairing(above, own, method);
  if (!pairing.fannedOut && above.language && requirements.length > 1 && (await loaded(above.language))?.calls?.noOverloads) {
    const bodies = methods.map((m) => bodyAnswering(m.fn, requirements.map((x) => x.fn)));
    return requirements.filter((m) => bodies.includes(m.fn));
  }
  return requirements.filter((r) => pairing.answering(r).some((m) => methods.includes(m)));
}

/** A language's plugin, its module read first. */
async function loaded(language: NonNullable<Declared["language"]>): Promise<ReturnType<typeof pluginFor>> {
  await ensureLanguagesLoaded([language]);
  return pluginFor(language);
}

/** What a type declares to be answered: the members of its declaration, never the defaults an extension of it gives, nor an interface's own statics. */
function requirementsOf(d: Declared): Member[] {
  const members = d.members.filter((m) => !m.ownStatic);
  const declared = members.filter((m) => !m.extension);
  return declared.length > 0 ? declared : members;
}

/** The type parameters a class states, on its own declaration rather than an extension of it. */
function typeParametersOf(d: Declared): readonly string[] {
  const cls = d.parts.find((c) => !c.extension) ?? d.parts[0];
  return cls ? classTypeParameters(cls) : [];
}

/** The class of `Class.method`, the method's name and the declarations the symbol means: every overload where it names none of them. */
async function traced(tree: Hierarchy, file: string, symbol: string): Promise<{ id: ClassId; method: string; own: Declared; from: Member[] } | null> {
  // Drop overload / trait / cfg suffixes so `Squad.Pick(int)` and `Club.fmt(fmt.Display)` split as Class.method.
  const bare = bareSymbol(symbol);
  const dot = bare.lastIndexOf(".");
  if (dot <= 0) return null;
  const id = classId(file, bare.slice(0, dot));
  const method = bare.slice(dot + 1);
  const own = await tree.declared(id, method);
  const exact = own.members.filter((m) => m.symbol === symbol);
  return { id, method, own, from: exact.length > 0 ? exact : own.members };
}

/**
 * Every override of `Class.method` (declared in `file`) below its class: on each path down, the
 * nearest class declaring the method with a body — an abstract re-declaration is listed and passed
 * through — plus the implementations the linker fanned the method out to.
 */
export async function overridesBelow(index: InheritanceIndex, links: readonly SymbolLink[], file: string, symbol: string, classesOf: ClassesOf): Promise<OverrideRow[]> {
  return belowIn(new Hierarchy(index, links, classesOf), file, symbol);
}

async function belowIn(tree: Hierarchy, file: string, symbol: string): Promise<OverrideRow[]> {
  const start = await traced(tree, file, symbol);
  if (!start) return [];
  const { method, own, from } = start;
  const found = new Rows();
  const seen = new Set([start.id]);
  let frontier = [start.id];
  for (let depth = 1; depth <= MAX_DEPTH && frontier.length; depth++) {
    const next: ClassId[] = [];
    for (const id of frontier) {
      for (const sub of tree.index.children.get(id) ?? []) {
        if (seen.has(sub)) continue;
        seen.add(sub);
        const below = await tree.declared(sub, method);
        const pairing = await tree.pairing(own, below, method);
        const rows = from.length > 0 ? from.flatMap((m) => pairing.answering(m)) : below.members;
        for (const m of rows) found.add(below, m, depth);
        if (rows.every((m) => m.abstract)) next.push(sub);
      }
    }
    frontier = next;
  }
  for (const l of tree.fanoutOf(method, { source: file })) {
    if (l.sourceSymbol === symbol) found.addFannedOut({ file: l.targetFile, symbol: l.targetSymbol, line: l.targetLine, depth: 1 });
  }
  return sortRows(found.all());
}

/**
 * The declarations `Class.method` (declared in `file`) overrides or implements, up its `extends` and
 * `implements` chains: every base and interface on the way that declares the method, nearest first,
 * plus those the linker fanned out to it from.
 */
export async function declarationsAbove(index: InheritanceIndex, links: readonly SymbolLink[], file: string, symbol: string, classesOf: ClassesOf): Promise<OverrideRow[]> {
  const tree = new Hierarchy(index, links, classesOf);
  const start = await traced(tree, file, symbol);
  if (!start) return [];
  const { method, own, from } = start;
  const found = new Rows();
  const seen = new Set([start.id]);
  let frontier = [start.id];
  for (let depth = 1; depth <= MAX_DEPTH && frontier.length; depth++) {
    const next: ClassId[] = [];
    for (const id of frontier) {
      for (const base of index.parents.get(id) ?? []) {
        if (seen.has(base)) continue;
        seen.add(base);
        next.push(base);
        const above = await tree.declared(base, method);
        for (const m of from.length > 0 ? await answeredBy(tree, from, own, above, method) : above.members) found.add(above, m, depth);
      }
    }
    frontier = next;
  }
  for (const l of tree.fanoutOf(method, { target: file })) {
    if (l.targetSymbol === symbol) found.addFannedOut({ file: l.sourceFile, symbol: l.sourceSymbol, line: l.sourceLine, depth: 1, abstract: true });
  }
  return sortRows(found.all());
}

/**
 * One row per method: two overloads whose ids spell alike (`Get` and `Get<T>`) are two rows, told by their lines, and so
 * are the methods of two classes of one id (types local to one function). The accessors of a property are one, and so are
 * the declarations of one name in a language with no overloads (the clauses of a function).
 */
class Rows {
  private readonly rows = new Map<string, OverrideRow>();
  /** The lines a row stands for: its own, and those of the other declarations it is one with. */
  private readonly named = new Set<string>();

  add(at: Declared, m: Member, depth: number): void {
    const overloads = !m.fn.accessor && !!at.language && !!manifestFor(at.language)?.overloadedMembers;
    const key = `${at.id}|${m.symbol}${overloads ? `:${m.fn.line}` : ""}`;
    const row: OverrideRow = { file: at.file, symbol: m.symbol, line: m.fn.line, depth, ...(m.abstract ? { abstract: true } : {}) };
    // Twins a build condition picks between (Rust `#[cfg]`) stay told apart where a link names each: no accessors, no redefinition.
    const one = !!m.fn.accessor || at.redefines;
    if (one) for (const twin of at.members) if (twin.symbol === m.symbol) this.named.add(lineOf({ ...row, line: twin.fn.line }));
    if (this.rows.has(key)) return;
    this.rows.set(key, row);
    this.named.add(lineOf(row));
  }

  /** The row of a fan-out edge whose line no row stands for yet. */
  addFannedOut(row: OverrideRow): void {
    const at = lineOf(row);
    if (!this.named.has(at)) this.rows.set(at, row);
    this.named.add(at);
  }

  all(): OverrideRow[] {
    return [...this.rows.values()];
  }
}

const lineOf = (r: OverrideRow): string => `${r.file}::${r.symbol}:${r.line}`;

/**
 * The subclasses of a class (down) and the bases and interfaces it extends (up), for a type with no
 * method named: what `direction=overrides` lists for `Car`.
 */
export async function relatives(index: InheritanceIndex, file: string, name: string, way: "up" | "down", classesOf: ClassesOf): Promise<OverrideRow[]> {
  const edges = way === "up" ? index.parents : index.children;
  const tree = new Hierarchy(index, [], classesOf);
  const out: OverrideRow[] = [];
  const seen = new Set([classId(file, name)]);
  let frontier = [classId(file, name)];
  for (let depth = 1; depth <= MAX_DEPTH && frontier.length; depth++) {
    const next: ClassId[] = [];
    for (const id of frontier) {
      for (const other of edges.get(id) ?? []) {
        if (seen.has(other)) continue;
        seen.add(other);
        next.push(other);
        const { file: f, name: n } = splitId(other);
        const cls = (await tree.classAt(other))?.parts[0];
        out.push({ file: f, symbol: n, line: cls?.line ?? 0, depth, ...(cls?.kind === "interface" ? { abstract: true } : {}) });
      }
    }
    frontier = next;
  }
  return sortRows(out);
}

function sortRows(rows: OverrideRow[]): OverrideRow[] {
  return rows.sort((a, b) => a.depth - b.depth || byOrdinal(a.file, b.file) || a.line - b.line);
}

/**
 * The overrides below every method the given files declare, keyed `${file}::${Class.method}` — what
 * `signatureChanges` judges a changed method's overrides by. Only classes something extends or
 * implements, or whose methods the linker fanned out, are walked.
 */
export async function overridesOfMethods(
  graph: ClassGraph | undefined,
  links: readonly SymbolLink[],
  files: ReadonlyMap<string, Pick<FileAnalysis, "classes">>,
  classesOf: ClassesOf,
): Promise<Map<string, OverrideRow[]>> {
  const index = inheritanceIndex(graph);
  const tree = new Hierarchy(index, links, classesOf);
  const fannedOut = new Set(links.filter((l) => l.relation === "implements").map((l) => `${l.sourceFile}::${l.sourceSymbol}`));
  const out = new Map<string, OverrideRow[]>();
  for (const [file, a] of files) {
    const ix = idsOf(a);
    for (const cls of a.classes ?? []) {
      const owner = ix.classSymbol(cls.name, cls.line);
      const hasBelow = index.children.has(classId(file, owner));
      for (const m of cls.methods ?? []) {
        // The id links name it by (`Cup.League.Table.rank`), the key `symbolsInHunks` asks with.
        const symbol = ix.functionSymbol(`${cls.name}.${m.name}`, m.line);
        if (!hasBelow && !fannedOut.has(`${file}::${symbol}`)) continue;
        const rows = await belowIn(tree, file, symbol);
        if (rows.length) out.set(`${file}::${symbol}`, rows);
      }
    }
  }
  return out;
}
