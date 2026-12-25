import type { CallInfo, FileAnalysis, SymbolLink } from "../types/analysis.js";
import { escapeRegex } from "../extractors/plugins/shared/path-utils.js";
import { functionIds } from "./owner-paths.js";
import { routeSymbolOf } from "./route-symbol.js";
import type { FileSource } from "./sequence-frames.js";
import { callSitesIn, leafName, LONGEST_CHAIN, plainLeaf, withoutArguments, withoutTypeArguments, type CallSite } from "./sequence-order.js";
import { normalizedCallName, resolvedCallRows } from "./symbol-dedup.js";

/**
 * Which link each call site of a body draws. The recorder keeps one row per name and the linker one link per caller and
 * callee, so a link stands for more sites than its own. A site the analysis has a call row for is that row's call and
 * nothing else: it draws the link standing for the row or none (`keeper.goals()` linked, `stranger.goals()` not), see
 * `recordedCalls`. A site neither a row nor a line speaks of draws the link written as it is, see `linksByWriting`; its
 * name alone says nothing.
 */

/** Text offsets as one number: a line holds fewer columns than this. */
const POS = 100000;

/** A function (or route handler) of a file as the analysis has it: its link symbol, its span and the calls recorded in it. */
export interface RecordedBody {
  symbol: string;
  /** The name its declaration writes before the parameters; none for a route, a file's own code and a test titled with a sentence. */
  name?: string;
  line: number;
  endLine: number;
  calls: readonly CallInfo[];
}

/** The functions, methods and routes of a file's analysis, each named as its links name it. */
export function recordedBodies(a: FileAnalysis): RecordedBody[] {
  return [
    ...functionIds(a).map(({ symbol, fn }) => ({ symbol, ...(/^<|\s/.test(fn.name) ? {} : { name: plainLeaf(fn.name) }), line: fn.line, endLine: fn.endLine, calls: fn.calls ?? [] })),
    ...(a.routes ?? []).map((r) => ({ symbol: routeSymbolOf(r), line: r.line, endLine: r.handlerEndLine ?? r.line, calls: r.calls ?? [] })),
  ];
}

/** One call as drawn: `pos` where its name stands, `key` where it finishes (the order it runs in). */
export interface DrawnCall {
  link: SymbolLink;
  pos: number;
  key: number;
  awaited: boolean;
}

/** Each call at its link's own line, for a body whose source is not read. */
export function callsByLine(links: readonly SymbolLink[]): DrawnCall[] {
  return links.map((link) => ({ link, pos: link.sourceLine * POS, key: link.sourceLine * POS, awaited: false }));
}

/** A function's calls in run order with every site of each, read off its source; a link no site draws keeps its line. */
export function callsInRunOrder(src: FileSource, range: { line: number; endLine: number }, symbol: string, links: readonly SymbolLink[]): DrawnCall[] {
  const sites = callSitesIn(src.lines, range.line, range.endLine, src.blank, src.joints);
  const byLeaf = grouped(links, (l) => leafName(l.callName));
  const leafOf = new Map([...byLeaf].flatMap(([leaf, ls]) => ls.map((l) => [l, leaf] as const)));
  const rows = src.bodies && recordedCalls(src.lines, src.bodies, range, symbol, links, sites);
  // Per site, the column of the name's site before it on the line.
  const nameBefore = new Map<CallSite, number>();
  for (const same of grouped([...sites].sort((a, b) => a.column - b.column), (s) => `${s.line}\0${s.name}`).values()) {
    same.forEach((site, i) => nameBefore.set(site, i > 0 ? same[i - 1]!.column : -1));
  }
  const valueOf = remembered(handedOver);
  const handed = remembered(handedTo);
  /** Whether a site may be the call of `link` by what it is handed: `event(new CardShown())` is no call of `event(GoalScored)`, `event($shown, [])` may be. */
  const isHanded = (site: CallSite, link: SymbolLink): boolean => {
    const value = valueOf(link);
    if (!value) return true;
    const { names, message, constant } = handed(site);
    return names.has(value.name) || !(value.constant ? constant : message);
  };
  const out: DrawnCall[] = [];
  const sitesOf = new Map<SymbolLink, CallSite[]>();
  /** The calls drawn in the chain their link's row states. */
  const inChain: DrawnCall[] = [];
  const draw = (site: CallSite, link: SymbolLink): void => {
    const call = { link, pos: site.line * POS + site.column, key: site.endLine * POS + site.endColumn, awaited: site.awaited };
    (sitesOf.get(link) ?? sitesOf.set(link, []).get(link)!).push(site);
    out.push(call);
    if (site.startLine <= link.sourceLine && link.sourceLine <= site.line) inChain.push(call);
  };
  const undecided: CallSite[] = [];
  for (const site of sites) {
    const mine = byLeaf.get(site.name);
    if (!mine) continue;
    const before = nameBefore.get(site)!;
    const recorded = rows?.(site, before);
    if (recorded === "none") continue;
    const named = recorded ? [...recorded].filter((l) => leafOf.get(l) === site.name) : mine;
    const given = named.filter((l) => valueOf(l) && isHanded(site, l));
    const own = given.length > 0 ? given : named;
    const link = recorded && own.length === 1 ? own[0] : linkAtSite(own, site, before, sitesOf);
    if (link && (link.sourceLine === site.line || link.sourceLine === site.startLine || isHanded(site, link))) draw(site, link);
    else if (!link && !recorded) undecided.push(site);
  }
  if (undecided.length > 0) {
    const writtenLike = linksByWriting(byLeaf, sitesOf, src.lines);
    for (const site of undecided) {
      const alike = writtenLike(site).filter((l) => isHanded(site, l));
      if (new Set(alike.map(targetOf)).size === 1) draw(site, alike[0]!);
    }
  }
  const drawnOn = grouped(inChain, (c) => `${c.link.sourceLine}`);
  const shapeOf = remembered((l: SymbolLink) => shaped(l.callName));
  for (const link of links) {
    if (sitesOf.has(link)) continue;
    const line = link.sourceLine * POS;
    out.push({ link, pos: line + (/\S/.exec(src.lines[link.sourceLine - 1] ?? "")?.index ?? 0), key: line + POS - 1, awaited: false, ...besideItsChain(link, drawnOn.get(`${link.sourceLine}`) ?? [], shapeOf) });
  }
  return out.sort((a, b) => a.key - b.key);
}

/**
 * Where a call no site shows runs (`Stadium.seats.count(1)`, `squad.keep(1).load<Club>(2)`) by the drawn calls of its line:
 * before the first call made on its result and the calls that one is handed, else right after the last one it is made on; nothing where none is.
 */
function besideItsChain(link: SymbolLink, drawn: readonly DrawnCall[], shapeOf: (link: SymbolLink) => string): { pos: number; key: number } | undefined {
  const name = shapeOf(link);
  const goesOn = (longer: string, start: string) => longer.startsWith(start) && /[ (]/.test(longer[start.length] ?? "");
  // Of several such calls the one with the shorter name runs first.
  const share = 1 / (1 + name.length);
  let next: DrawnCall | undefined;
  let last: DrawnCall | undefined;
  for (const c of drawn) {
    const other = shapeOf(c.link);
    if (goesOn(other, name) && (!next || c.key < next.key)) next = c;
    else if (goesOn(name, other) && (!last || c.key > last.key)) last = c;
  }
  return next ? { pos: next.pos, key: next.pos - share } : last && { pos: last.pos, key: last.key + 1 - share };
}

/**
 * The links a site may be a call of where no row and no line says so: the ones written like it. A link is written by its call
 * name (`squad.find`), and as its call is on its own line, since the name leaves out or resolves the start of a receiver
 * (`this.board.squad.find(id)`, `described_class.new`).
 */
function linksByWriting(byLeaf: ReadonlyMap<string, readonly SymbolLink[]>, sitesOf: ReadonlyMap<SymbolLink, readonly CallSite[]>, lines: readonly string[]): (site: CallSite) => readonly SymbolLink[] {
  // The dedupe of the links keeps one of two letter cases of a receiver (`Keeper{}.goals`, `keeper.goals`).
  const readings = [shaped, written, folded];
  const known = new Map<string, Set<SymbolLink>>();
  const keyOf = (leaf: string, reading: number, text: string) => `${leaf}\0${reading}\0${readings[reading]!(untyped(text))}`;
  /** The links naming only what their call is handed, where no site shows how that is written. */
  const unsaid = new Map<string, SymbolLink[]>();
  for (const [leaf, links] of byLeaf) {
    unsaid.set(leaf, links.filter((l) => handedOver(l) && !sitesOf.has(l)));
    for (const link of links) {
      const texts = [link.callName, ...(sitesOf.get(link)?.map((s) => s.written()) ?? [pathOn(lines[link.sourceLine - 1] ?? "", leaf)])];
      for (const text of new Set(texts)) {
        if (text === undefined) continue;
        readings.forEach((_, i) => (known.get(keyOf(leaf, i, text)) ?? known.set(keyOf(leaf, i, text), new Set()).get(keyOf(leaf, i, text))!).add(link));
      }
    }
  }
  const alike = new Map<string, readonly SymbolLink[]>();
  return (site) => {
    const links = byLeaf.get(site.name)!;
    const text = site.written();
    // A receiver that is not read says nothing.
    if (text === undefined) return links;
    // `{ goals(n) { … } }` may be a method of an object: with links to two functions it is not told which of them it is, if any.
    if (site.beforeBlock && new Set(links.map(targetOf)).size > 1) return [];
    const key = `${site.name}\0${text}`;
    if (!alike.has(key)) {
      const same = readings.map((_, i) => known.get(keyOf(site.name, i, text))).find((ls) => ls);
      // `this.board.squad.find` for `squad.find`, not `List<Player>.find` for `Player.find`.
      const whole = shaped(untyped(text));
      const endsIn = (l: SymbolLink) => shaped(untyped(l.callName)).includes(" ") && whole.endsWith(` ${shaped(untyped(l.callName))}`);
      alike.set(key, [...(same ?? links.filter(endsIn)), ...unsaid.get(site.name)!]);
    }
    return alike.get(key)!;
  };
}

/** A text without its type arguments, which never choose the member: `Maker<Card>.make` → `Maker.make`. */
function untyped(text: string): string {
  if (text.length > LONGEST_CHAIN) return text;
  const inner = text.split(/(?<=[\w$:])<[^<>()]*>/).join("");
  return inner === text ? text : untyped(inner);
}

/** The path a line writes a name with, where it writes it once (`Goalkeeper.new }`); undefined on a generated line. */
function pathOn(line: string, name: string): string | undefined {
  if (line.length > LONGEST_CHAIN) return undefined;
  const found = [...line.matchAll(new RegExp(`(?<![\\w$])${escapeRegex(name)}(?![\\w$])`, "g"))];
  if (found.length !== 1) return undefined;
  let start = found[0]!.index;
  while (start > 0 && /[\w$.:]/.test(line[start - 1]!)) start--;
  return line.slice(start, found[0]!.index + name.length);
}

/**
 * Of the links of one name, the one of the call at `site`, by the line its name stands on or else the line its chain starts
 * on. Of several there, a call starts at or before its name (`SymbolLink.callColumns`) and after the name of the call written
 * before it (`before`), so the nearest start between the two is its own; a chain broken over lines starts where it does. A
 * link stating no column stands for the calls no start is stated for (`horn.note(p)` after `whistle.note(p); whistle.note(c)`),
 * one after another (`keep(kit.of("a").wash(), kit.of("b").wash())`): none is drawn twice before the others are (`drawn`).
 */
function linkAtSite(named: readonly SymbolLink[], site: CallSite, before: number, drawn: ReadonlyMap<SymbolLink, unknown>): SymbolLink | undefined {
  const here = named.filter((l) => l.sourceLine === site.line);
  if (here.length > 0 || site.startLine === site.line) return linkBetween(here, before, site.column, drawn);
  return linkBetween(named.filter((l) => l.sourceLine === site.startLine), site.startColumn - 1, site.startColumn, drawn);
}

/** What a link names its call to have been handed, where that chose the target: a message by its class (`event(GoalScored)`), or a constant (`run(${Jobs.Clean})`). */
function handedOver(link: SymbolLink): { name: string; constant: boolean } | undefined {
  const m = /\((\$\{)?(?:[\w$]+[.:\\]+)*([\w$]+)\}?\)$/.exec(link.callName);
  return m ? { name: m[2]!, constant: !!m[1] } : undefined;
}

/**
 * What a site is handed: every name in it, and whether its first argument is written as a message (`new CardShown()`,
 * `CardShown::class`) or a constant (`Jobs.Wash`). A variable, a member or a call's result does not say what it holds.
 */
function handedTo(site: CallSite): { names: ReadonlySet<string>; message: boolean; constant: boolean } {
  const text = site.handed().replace(/^[\s(]+/, "");
  return {
    names: new Set(text.split(/[^\w$]+/)),
    message: /^(?:[\w$]+\s*:\s*)?new\s/.test(text) || /^[\w$\\]+(?:\.[\w$]+)*(?:::|\.)class\b/.test(text),
    constant: /^[A-Z][\w$]*(?:(?:\.|::)[\w$]+)+\s*(?:,|$)/.test(text),
  };
}

/** Whether a row was handed a value of the class `name`. */
const isHandedA = (c: CallInfo, name: string): boolean => !!c.argKinds?.some((kind) => classNamed(kind) === name);

/** The class an argument of a row is known to be (`CallInfo.argKinds`): `Play.GoalScored?` → `GoalScored`; undefined for a variable, a result, a member. */
const classNamed = (kind: string): string | undefined => /^(?:[\w$]+(?:\.|::|\\))*([A-Za-z_$][\w$]*)(?:<.*>)?\??$/.exec(kind)?.[1];

/** The link whose call starts nearest to `column`, after `before`; else one stating no start, the first not drawn yet. */
function linkBetween(links: readonly SymbolLink[], before: number, column: number, drawn: ReadonlyMap<SymbolLink, unknown>): SymbolLink | undefined {
  const starts = links.flatMap((l) => l.callColumns ?? []).filter((c) => c > before && c <= column);
  const start = starts.length > 0 ? Math.max(...starts) : undefined;
  const unstated = links.filter((l) => !l.callColumns);
  return links.find((l) => start !== undefined && l.callColumns?.includes(start)) ?? unstated.find((l) => !drawn.has(l)) ?? unstated[0];
}

/** What the recorded calls say of a site: the links standing for its row, `"none"` for a site no link stands for, undefined where they do not say. */
type SiteReading = (site: CallSite, before: number) => ReadonlySet<SymbolLink> | "none" | undefined;

/**
 * Reads a site against the call rows of its caller (functions of one symbol, two tests of one title, share their
 * links, so their rows too; a link taken from an instance built in place brings that member's rows).
 *
 * - A row on the site's line, or on the line its chain starts, spelled as the site, else the one starting where the site
 *   does, is the site's own: the links standing for it, or none. A link written otherwise than every row of its line stands
 *   for each row of its name there.
 * - A link naming the message its call is handed (`send(GoalScored)`) may stand where that was made, on a line without a call
 *   of the name: it is the link of the rows handed a value of that class, and where no row says so, of any.
 * - With no row of its own: the name in a declaration (`save(club) { … }`) is no call; a link on the site's line is the
 *   site's; a site written like rows of which none resolved is that call again; a site no row is written like, inside a
 *   nested function that has a row for it, is that function's call (one the caller makes itself as well stays drawn there:
 *   `load()` again in a callback). Anything else is not said (a front end records no row for a name it takes for a
 *   library's).
 */
function recordedCalls(lines: readonly string[], bodies: readonly RecordedBody[], range: { line: number; endLine: number }, symbol: string, links: readonly SymbolLink[], sites: readonly CallSite[]): SiteReading | undefined {
  const callers = new Set([symbol, ...links.map((l) => l.sourceSymbol)]);
  const rows = bodies.flatMap((b) => (callers.has(b.symbol) ? b.calls : []));
  if (rows.length === 0) return undefined;
  const at = (line: number, name: string) => `${line}\0${name}`;
  // An operator, an index or a computed member (`club.rank.<=>`, `club.self::nameOf(kind)`) is no name a site is written with.
  const spelt = rows.filter((c) => /[\w$][?!]?$/.test(withoutTypeArguments(c.name)));
  // A name ending in type arguments (`store.read<Club>`) is no site's: a site has its `(` right after its name.
  const rowsAt = grouped(spelt.filter((c) => withoutTypeArguments(c.name) === c.name), (c) => at(c.line, plainLeaf(c.name)));
  const spellingOf = remembered((c: CallInfo) => written(c.name));
  const siteSpelling = remembered((s: CallSite) => {
    const text = s.written();
    return text === undefined ? undefined : written(text);
  });
  const siteShape = remembered((s: CallSite) => shaped(s.written() ?? ""));
  const rowsWritten = grouped(spelt, spellingOf);
  const rowsWrittenAt = grouped(spelt, (c) => at(c.line, spellingOf(c)));
  // `ticket.stamp` and `ticket("b").stamp` are written alike but for the arguments: a row calling the same parts of its chain comes first.
  const rowsShaped = grouped(spelt, (c) => shaped(c.name));
  const rowsShapedAt = grouped(spelt, (c) => at(c.line, shaped(c.name)));

  const linksAt = grouped(links, (l) => at(l.sourceLine, l.callName));
  const spelledAt = new Set(rows.map((c) => at(c.line, c.name)));
  const otherwise = grouped(links.filter((l) => !spelledAt.has(at(l.sourceLine, l.callName))), (l) => at(l.sourceLine, plainLeaf(l.callName)));
  // The links on a line without a row of their name: the name called again, reaching what its argument says (`emit(CARD)` after `emit(GOAL)`).
  const leavesAt = new Set(rows.flatMap((c) => (c.passed ? [] : at(c.line, plainLeaf(c.name)))));
  const rowless = links.filter((l) => !leavesAt.has(at(l.sourceLine, plainLeaf(l.callName))));
  const rowlessAt = grouped(rowless, (l) => at(l.sourceLine, leafName(l.callName)));
  const rowlessWritten = grouped(rowless, (l) => written(l.callName));
  const linksOn = (line: number, name: string) => [...(linksAt.get(at(line, name)) ?? []), ...(otherwise.get(at(line, plainLeaf(name))) ?? [])];
  const resolved = resolvedCallRows(rows, (line, name) => linksOn(line, name).length > 0);
  // One row per statement: a generated body repeats a call thousands of times.
  const resolvedNamed = grouped([...new Map([...resolved].map((c) => [`${c.name}\0${bindingOf(c)}\0${c.receiverType ?? ""}\0${c.target ?? ""}`, c])).values()], (c) => c.name);
  const linksNamed = grouped(links, (l) => l.callName);
  const linksDeduped = grouped(links, (l) => folded(l.callName));
  // A bare name recorded where a longer row of it starts is that call by the name its member is bound to: `this.props.lookup`, `lookup`.
  const placeOf = (c: CallInfo, name: string) => `${at(c.line, name)}\0${c.column}`;
  const bare = new Set(rows.flatMap((c) => (c.column !== undefined && c.name === plainLeaf(c.name) ? [placeOf(c, c.name)] : [])));
  const linksBound = new Map(
    rows.flatMap((c) => {
      const leaf = plainLeaf(c.name);
      const bound = bare.has(placeOf(c, leaf)) && c.name !== leaf && !spellingOf(c).startsWith(`${leaf} `) ? linksAt.get(at(c.line, leaf)) : undefined;
      return bound ? [[c.name, bound] as const] : [];
    }),
  );
  const sitesAt = grouped(sites, (s) => at(s.line, s.name));
  /** Per name, the links naming the message their call is handed; `apart`: standing on a line without a row of the name. */
  const messagesOf = grouped(
    links.flatMap((link) => {
      const leaf = leafName(link.callName);
      const here = at(link.sourceLine, leaf);
      const message = handedOver(link);
      return message ? [{ link, leaf, name: message.name, apart: !leavesAt.has(here) }] : [];
    }),
    (m) => m.leaf,
  );
  const linksOfLeaf = grouped(links, (l) => leafName(l.callName));
  /** The row names handed the message of a link standing apart. */
  const handedApart = remembered((m: { leaf: string; name: string }) => new Set(rows.flatMap((c) => (plainLeaf(c.name) === m.leaf && isHandedA(c, m.name) ? [c.name] : []))));
  /** What the messages a name is handed say of a row of it: the links of its own message, none, or nothing. */
  const standingByMessage = (c: CallInfo): readonly SymbolLink[] | "unknown" | undefined => {
    const leaf = plainLeaf(c.name);
    const messages = messagesOf.get(leaf);
    if (!messages) return undefined;
    const own = messages.filter((m) => isHandedA(c, m.name) && (m.apart || spelledAt.has(at(m.link.sourceLine, c.name))));
    if (own.length > 0) return own.map((m) => m.link);
    // A parameter of another class is another message; a local of one may hold a message made as its subclass.
    const handsOnAnother = !!c.argKinds?.[0] && !!classNamed(c.argKinds[0]) && !!c.argOrigins?.some((a) => a.index === 0 && a.origin.kind === "param");
    if (handsOnAnother && messages.length === linksOfLeaf.get(leaf)!.length) return [];
    return messages.some((m) => m.apart && (handedApart(m).size === 0 || handedApart(m).has(c.name))) ? "unknown" : undefined;
  };
  /**
   * The links standing for a row; undefined where the link of another row may be its own too: the linker keeps one link
   * per name and target, so a row that states nothing against a linked row of its name is not known to have none, nor is
   * one whose name a link writes on a line without such a row, or one a link writes in other letter case or with another
   * operator: the dedupe of the links keeps one of those (`normalizedCallName`).
   */
  const standing = remembered((c: CallInfo): readonly SymbolLink[] | undefined => {
    const here = linksOn(c.line, c.name);
    if (here.length > 0) return here;
    const bound = linksBound.get(c.name);
    if (bound) return bound;
    const message = standingByMessage(c);
    if (message) return message === "unknown" ? undefined : message;
    if (resolved.has(c)) return linksNamed.get(c.name);
    if (linksNamed.get(c.name)?.some((l) => !spelledAt.has(at(l.sourceLine, l.callName)))) return undefined;
    if (resolvedNamed.get(c.name)?.some((twin) => !statesOtherwise(c, twin, linksNamed.get(c.name) ?? []))) return undefined;
    return linksDeduped.get(folded(c.name))?.some((l) => l.callName !== c.name) ? undefined : [];
  });
  /** What rows that are all a site's own say of it. */
  const reading = remembered((own: readonly CallInfo[]): ReturnType<SiteReading> => {
    const found = own.map(standing);
    if (found.includes(undefined)) return undefined;
    const stands = new Set(found.flatMap((ls) => ls ?? []));
    return stands.size > 0 ? stands : "none";
  });
  /**
   * What the rows of one spelling, on other lines, say of a site written like them. Where an argument chose the target
   * (`emit(GOAL)`), a link of the name to another one tells that the site may reach neither.
   */
  const readingElsewhere = remembered((same: readonly CallInfo[]): ReturnType<SiteReading> => {
    const found = same.map(standing);
    if (found.every((ls) => ls?.length === 0)) return "none";
    if (found.length !== 1 || !found[0]) return undefined;
    const targets = new Set(found[0].map(targetOf));
    const chosen = found[0].some((l) => targetParts(l).at(-1) !== plainLeaf(l.callName));
    return chosen && rowlessWritten.get(spellingOf(same[0]!))?.some((l) => !targets.has(targetOf(l))) ? undefined : new Set(found[0]);
  });

  const inside = bodies.filter((b) => b.line >= range.line && b.endLine <= range.endLine);
  const sitesNamed = grouped([...sites].sort((a, b) => a.line - b.line || a.column - b.column), (s) => s.name);
  const declarations = new Set([...grouped(inside, (b) => at(b.line, b.name ?? "")).values()].flatMap((bs) => (bs[0]!.name ? declarationsOf(lines, bs[0]!.name, bs, sitesNamed.get(bs[0]!.name) ?? []) : [])));
  /** The spellings of the sites standing or starting on each line: a row spelled like one of them is no other site's (`kit.dye().dye` starts where `kit.dye` does). */
  const spelledSites = new Set(sites.flatMap((s) => [at(s.line, siteSpelling(s) ?? ""), at(s.startLine, siteSpelling(s) ?? "")]));
  /** The innermost nested function with calls of its own around each line, and what it calls. */
  const nestedAt = new Map<number, ReadonlySet<string>>();
  for (const b of inside.filter((b) => !callers.has(b.symbol) && b.calls.length > 0).sort((a, b) => b.endLine - b.line - (a.endLine - a.line))) {
    const calls = new Set(b.calls.flatMap((c) => [written(c.name), at(c.line, plainLeaf(c.name))]));
    for (let line = b.line; line <= b.endLine; line++) nestedAt.set(line, calls);
  }

  return (site, before) => {
    const spelling = siteSpelling(site);
    const rowsOn = (line: number) => (spelling === undefined ? undefined : (rowsShapedAt.get(at(line, siteShape(site))) ?? rowsWrittenAt.get(at(line, spelling))));
    const spelled = rowsOn(site.line) ?? rowsOn(site.startLine);
    // `goals(n) { return n > 0 ? goals(n - 1) : 0; }`: the row of the line is the later call's.
    if (spelled && declarations.has(site) && sitesAt.get(at(site.line, site.name))!.some((s) => s !== site && siteSpelling(s) === spelling)) return "none";
    if (spelled) return reading(spelled);
    const starts = (c: CallInfo) => (c.column === undefined ? sitesAt.get(at(site.line, site.name))!.length === 1 : c.column > before && c.column <= site.column);
    const own = rowsAt.get(at(site.line, site.name))?.filter((c) => !c.passed && starts(c) && !spelledSites.has(at(c.line, spellingOf(c))));
    if (own?.length) {
      const found = reading(own);
      // A row holding less than the site says (`new` for `Stadium.new(post).open`) denies no row spelled as the site.
      const fuller = found === "none" && spelling !== site.name && own.every((c) => spellingOf(c) === site.name) ? rowsShaped.get(siteShape(site)) : undefined;
      return (fuller && readingElsewhere(fuller)) ?? found;
    }
    if (declarations.has(site)) return "none";
    const here = rowlessAt.get(at(site.line, site.name)) ?? rowlessAt.get(at(site.startLine, site.name));
    if (here) return new Set(here);
    const same = spelling === undefined ? undefined : (rowsShaped.get(siteShape(site)) ?? rowsWritten.get(spelling));
    if (!same) return nestedAt.get(site.line)?.has(spelling ?? at(site.line, site.name)) ? "none" : undefined;
    const elsewhere = readingElsewhere(same);
    return site.beforeBlock && elsewhere !== "none" ? undefined : elsewhere;
  };
}

/** What a row says of the name it calls: bound nearer, passed on, the `With` object it stands under. */
const bindingOf = (c: CallInfo): string => `${!!c.boundLocally} ${!!c.receiverRebound} ${c.passed ?? ""} ${c.withSubjects?.[0] ?? ""}`;

/**
 * Whether a row states another callee than a row of its name, which `links` link: a name bound nearer, another `With` object,
 * receiver type or module. That the type of a nearer receiver is not known (`receiverUntyped`) says nothing of the callee.
 */
function statesOtherwise(c: CallInfo, twin: CallInfo, links: readonly SymbolLink[]): boolean {
  return bindingOf(c) !== bindingOf(twin) || (!!c.receiverType && !!twin.receiverType && !sameClass(c.receiverType, twin.receiverType, links)) || (!!c.target && !!twin.target && c.target !== twin.target);
}

/**
 * Whether two receiver types as written may name one class: one path is the end of the other (`Fault`, `error::Fault`), and
 * the type arguments are the same or belong to the class whose member is called (`Box<Keeper>`, `Box<Coach>` for `Box.put`).
 */
function sameClass(a: string, b: string, links: readonly SymbolLink[]): boolean {
  if (a === b) return true;
  const [x, y] = [a, b].map((t) => (/[\w$]+(?:(?:::|[.\\])[\w$]+)*(?=\s*(?:[^\w\s$]|$))/.exec(t)?.[0] ?? t).split(/::|[.\\]/).reverse()) as [string[], string[]];
  if (!x.every((part, i) => i >= y.length || part === y[i])) return false;
  const withoutPaths = (t: string) => t.replace(/[\w$]+(?:::|[.\\])(?=[\w$])/g, "").replace(/^::|[\s?*&]/g, "");
  return withoutPaths(a) === withoutPaths(b) || links.some((l) => targetParts(l).at(-2) === x[0]);
}

const targetOf = (link: SymbolLink): string => `${link.targetFile}\0${link.targetSymbol}`;

/** The parts of the symbol a link reaches, its signature left out: `Keeper.goals(int)` → `Keeper`, `goals`. */
const targetParts = (link: SymbolLink): string[] => link.targetSymbol.replace(/\(.*$/s, "").split(".");

/** A call name as two spellings of it compare: a construction with or without its `new`, whatever operators join the parts. Case counts: `Club(2)` builds what `club(2)` may not. */
const written = (callName: string): string =>
  callName.length > LONGEST_CHAIN
    ? callName
    : withoutArguments(callName)
        .replace(/^\s*new\s+/, "")
        .replace(/\W+/g, " ")
        .trim();

/** `written` with a mark where the chain calls or indexes: `ticket("b").stamp` is `ticket() stamp`, not `ticket stamp`; a receiver in brackets is written in full in both. */
const shaped = (callName: string): string => {
  if (callName.length > LONGEST_CHAIN || !/^\s*[^([{]+[([{]/.test(callName)) return written(callName);
  let depth = 0;
  let out = "";
  for (const ch of callName.replace(/^\s*new\s+/, "")) {
    if (/[([{]/.test(ch)) out += depth++ === 0 ? "()" : "";
    else if (/[)\]}]/.test(ch)) depth = Math.max(0, depth - 1);
    else if (depth === 0) out += ch;
  }
  return out.replace(/[^\w()]+/g, " ").trim();
};

/** `written` as the dedupe of the links compares it (`normalizedCallName`): letter case left out too. */
const folded = (callName: string): string => normalizedCallName(written(callName));

/** A reading worked out once per argument: a generated line holds thousands of sites of one name. */
function remembered<K extends object, V>(read: (key: K) => V): (key: K) => V {
  const known = new Map<K, V>();
  return (key) => {
    if (!known.has(key)) known.set(key, read(key));
    return known.get(key)!;
  };
}

/** What follows a name written before its declaration has parameters: `goals = (n) =>`, `goals: (n) =>`, `goals<T>(n)`, `it("goals", …)`, `def goals` (a type `Goals Goals(n)` goes on otherwise). */
const NAMED_OTHERWISE = /^\s*(?:$|[;=]|:(?!:)|["'`]|do\b|(?:<[^()]*>|\[[^()]*\])\s*\()/;

/** What stands between the two names of `goals = function goals(n)`, handed to calls or not (`goals = memo(function goals(n)`): the second one is the declaration's still. */
const NAMED_TWICE = /^\s*[:=]\s*(?:[\w$.]+(?:<[^()<>]*>)?\(\s*)*(?:[a-z]+[\s*]+)+$/;

/** What follows the arguments of a call and never those of a declaration: `saves(1); function saves(n) {`. */
const CALL_ENDED = /^\s*(?:[;,)\]}.?&|+*/<>]|[-=!][^>\s])/;

/**
 * The sites that are the names in the declarations of the functions `name` starting on one line, of the name's sites in
 * source order. A body has no column, so where the first is a call before a declaration on the line, they are the ones with a
 * block after their parameters.
 */
function declarationsOf(lines: readonly string[], name: string, bodies: readonly RecordedBody[], named: readonly CallSite[]): CallSite[] {
  const from = firstFrom(named, bodies[0]!.line);
  const first = named[from];
  if (!first) return [];
  if (first.line === bodies[0]!.line && (bodies.length > 1 || CALL_ENDED.test(first.after()))) {
    const blocks: CallSite[] = [];
    for (let i = from; named[i]?.line === first.line && blocks.length < bodies.length; i++) if (named[i]!.block) blocks.push(named[i]!);
    if (blocks.length > 0) return blocks;
  }
  const site = declarationOf(lines, name, bodies[0]!, first);
  return site ? [site] : [];
}

/**
 * `site`, the first one of the name from the function's line on, where it is the name in the declaration: not when its
 * receiver is written on another line (a call) or the declaration named the function before it, in a form that is no site.
 * Far along a generated line that is not asked.
 */
function declarationOf(lines: readonly string[], name: string, body: { line: number; endLine: number }, site: CallSite): CallSite | undefined {
  if (site.line > body.endLine || site.startLine !== site.line) return undefined;
  if (site.column > LONGEST_CHAIN) return site;
  const word = new RegExp(`(?<![\\w$])${escapeRegex(name)}(?![\\w$])`, "g");
  for (let at = body.line; at <= site.line; at++) {
    const text = lines[at - 1] ?? "";
    for (const m of (at === site.line ? text.slice(0, site.column) : text.slice(0, LONGEST_CHAIN)).matchAll(word)) {
      const end = m.index + name.length;
      if (at === site.line && NAMED_TWICE.test(text.slice(end, site.column))) return site;
      if (NAMED_OTHERWISE.test(text.slice(end, end + 200))) return undefined;
    }
  }
  return site;
}

/** Where the first site on `line` or below is, of sites in source order. */
function firstFrom(sites: readonly CallSite[], line: number): number {
  let lo = 0;
  let hi = sites.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sites[mid]!.line < line) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function grouped<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    (out.get(k) ?? out.set(k, []).get(k)!).push(item);
  }
  return out;
}
