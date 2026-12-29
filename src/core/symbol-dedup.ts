import type { CallInfo, FileAnalysis, SymbolLink, UsageSite } from "../types/analysis.js";
import { BEST_RANK as CONFIDENCE_RANK } from "../extractors/shared/confidence.js";

/**
 * Lightweight entity dedup for SymbolLinks.
 *
 * The symbol-linker already dedupes on the literal key
 * `sourceFile::sourceSymbol::targetFile::targetSymbol::callName`. This pass
 * adds one more layer: collapse links whose `callName` differs only in case
 * or punctuation (e.g. `user_service.find` vs `userService.find`) once they
 * already point at the same `(sourceFile, targetFile, targetSymbol)` triple.
 *
 * Ported from graphify-7's `deduplicate_by_label` (the simpler exact-norm
 * path — we deliberately skip its MinHash + Jaro-Winkler upgrade, which is
 * overkill at our scale).
 */

/** A call name as the dedupe compares it: `v?.note` and `v!!.note` are one. */
export function normalizedCallName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/**
 * A reverse-reference edge (an import naming a symbol), not a call.
 *
 * Prefers the typed `relation`, falling back to the `"(reference)"` sentinel
 * for links that predate the field — links deserialized from an artifact
 * written before it existed, and the many tests that build links by hand. The
 * sentinel remains the wire representation of `sourceSymbol`; this is only
 * about not asking every consumer to know that.
 */
export function isReferenceLink(l: SymbolLink): boolean {
  if (l.relation !== undefined) return l.relation === "reference";
  return l.sourceSymbol === "(reference)";
}

/**
 * A link whose `sourceLine` spells its `callName`: neither a reverse reference nor a call a macro's body makes
 * (`viaMacro` — its line is the macro's use). The rows a resolved-call-site set is built from.
 */
export function isSpelledCallSite(l: Pick<SymbolLink, "relation" | "sourceSymbol" | "viaMacro">): boolean {
  return l.relation !== "reference" && l.relation !== "decorates" && l.sourceSymbol !== "(reference)" && !l.viaMacro;
}

/**
 * A row the source reads like a value (`CallInfo.read`, or a `CallInfo.syntax` member with a plain name, Ruby
 * `x = club.rank`): a call only where it resolved. Unresolved, it was an attribute, and no count of calls that did not
 * resolve includes it.
 */
export function readsLikeValue(c: CallInfo): boolean {
  return !!c.read || (!!c.syntax && /[A-Za-z_]\w*[?!]?$/.test(c.name));
}

/** Whether `link`, a link of the call's caller and name, is that very call's: on its line, at its column where it states them (`SymbolLink.callColumns`). */
export function linkStandsFor(link: Pick<SymbolLink, "sourceLine" | "callColumns">, call: Pick<CallInfo, "line" | "column">): boolean {
  if (link.sourceLine !== call.line) return false;
  return !link.callColumns || call.column === undefined || link.callColumns.includes(call.column);
}

/** What a call row claims beyond its name and place: rows alike in it resolve alike. */
function callClaim(c: CallInfo): string {
  return [c.target ?? "", c.key ?? "", c.boundLocally ? 1 : 0, c.callbackParam ? 1 : 0, c.passed ?? "", c.receiverType ?? "", c.receiverQualifier ?? "", c.receiverUntyped ? 1 : 0, c.receiverFrom ? JSON.stringify(c.receiverFrom) : "", c.mapMember ? 1 : 0, c.withMember && c.withSubjects ? `.${c.withSubjects.join("|")}` : ""].join("\0");
}

/**
 * The call rows of one caller its links resolved. The linker keeps one link per caller, name and target, at the
 * earliest line, so a row is resolved when a link spells its name at its line (`linkedAt`), and so is a row written
 * the same way (same name and claim: target, key, local binding, receiver) on another line — the call again, as a
 * module run top to bottom lists it once per line. A row claiming otherwise (a lambda parameter of the same name) is
 * not. Readers that ask "did this call resolve?" (MCP notes, layer-2 queries) go through here.
 */
export function resolvedCallRows(calls: readonly CallInfo[], linkedAt: (line: number, name: string) => boolean): Set<CallInfo> {
  const out = new Set<CallInfo>();
  const linkedClaims = new Set<string>();
  for (const c of calls) {
    if (!linkedAt(c.line, c.name)) continue;
    out.add(c);
    linkedClaims.add(`${c.name}\0${callClaim(c)}`);
  }
  if (linkedClaims.size === 0) return out;
  for (const c of calls) if (!out.has(c) && linkedClaims.has(`${c.name}\0${callClaim(c)}`)) out.add(c);
  return out;
}

/** The `Class.method` in another file a reference link names: only that form is a strong signal of an artifact. */
function qualifiedReference(l: SymbolLink): string | undefined {
  if (!isReferenceLink(l) || l.sourceFile === l.targetFile) return undefined;
  // C++ header ↔ definition joins are intentional two-way references, not import artifacts.
  if (l.strategy === "header-pair") return undefined;
  const symbol = l.targetSymbol || l.callName;
  return symbol.includes(".") ? symbol : undefined;
}

/**
 * Drop reverse-reference links (see {@link isReferenceLink}) that are
 * artifacts of polymorphism / name collisions rather than real dependencies.
 * Both fool reference resolution into producing *wrong-direction* edges that
 * fabricate circular dependencies and inflate coupling:
 *
 *   1. Same-name definition collision — several files define an identical
 *      qualified symbol (three microservices each with
 *      `class InternalsController { Ping() }`). LSP `references` (or a name-keyed
 *      text scan) reports each replica's own definition as a "reference" to the
 *      others → fully-connected clique → bogus cycle. Signature: the *source*
 *      file already defines the exact qualified symbol the reference points at.
 *
 *   2. Base→derived virtual dispatch — a base class's virtual/abstract method
 *      call resolves (via `references`) to every subclass override, so the base
 *      "references" each subclass (`BaseConsumerBroker` → `RoleConsumerBroker`…).
 *      A base does not depend on its subclasses. Signature: the *target*'s class
 *      transitively extends a class defined in the *source* file.
 *
 * Both are gated on the qualified `Class.method` form and only applied to
 * `(reference)` links, so real call/definition edges are untouched.
 */
export function dropNameCollisionReferences(
  links: SymbolLink[],
  analyses: FileAnalysis[],
): SymbolLink[] {
  if (!links.some((l) => qualifiedReference(l) !== undefined)) return [...links];
  const definedByFile = new Map<string, Set<string>>();
  const parentOf = new Map<string, string>(); // className → its base/parent class name
  const filesDefiningClass = new Map<string, Set<string>>(); // className → files that declare it
  for (const a of analyses) {
    const names = new Set<string>();
    for (const fn of a.functions ?? []) names.add(fn.name);
    for (const cls of a.classes ?? []) {
      names.add(cls.name);
      for (const m of cls.methods ?? []) names.add(`${cls.name}.${m.name}`);
      if (cls.extends) parentOf.set(cls.name, bareTypeName(cls.extends));
      let set = filesDefiningClass.get(cls.name);
      if (!set) filesDefiningClass.set(cls.name, (set = new Set()));
      set.add(a.filePath);
    }
    definedByFile.set(a.filePath, names);
  }

  /** Walk `className`'s ancestry; true if any ancestor class is declared in `file`. */
  const ancestorDefinedIn = (className: string, file: string): boolean => {
    const seen = new Set<string>();
    let cur = parentOf.get(className);
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      if (filesDefiningClass.get(cur)?.has(file)) return true;
      cur = parentOf.get(cur);
    }
    return false;
  };

  return links.filter((l) => {
    const symbol = qualifiedReference(l);
    if (symbol === undefined) return true;
    // (1) source defines the exact same qualified symbol → name collision.
    if (definedByFile.get(l.sourceFile)?.has(symbol)) return false;
    // (2) target's class derives from a class in the source file → base→derived
    //     virtual-dispatch back-edge.
    const targetClass = symbol.slice(0, symbol.indexOf("."));
    if (targetClass && ancestorDefinedIn(targetClass, l.sourceFile)) return false;
    return true;
  });
}

/** Strip generics/namespace from a base-type reference (`Foo.Bar<T>` → `Bar`). */
function bareTypeName(type: string): string {
  let t = type.trim().replace(/<.*$/, "");
  const dot = t.lastIndexOf(".");
  if (dot >= 0) t = t.slice(dot + 1);
  return t.trim();
}

/** Mark a link whose `targetLine` tells which overload of its target it reaches: two calls from one caller reaching two overloads stay two edges. */
export function markOverloadLink(link: SymbolLink): void {
  link.overload = true;
}

/**
 * Mark a link whose caller is one of several same-named functions of its file; `id` is the caller's final id
 * (the id it gets in the last pass): both twins reaching one callee are two edges. The mark is a field, so a copy
 * made by a spread carries it; `qualifyNestedSymbols` deletes it.
 */
export function markTwinCaller(link: SymbolLink, id: string): void {
  link.twin = id;
}

/** Whether the row that stands for two still names the one overload: neither merely rests on it, its siblings as likely (`SymbolLink.chosen`). */
export function sameOverload(a: SymbolLink, b: SymbolLink): boolean {
  return [a, b].every((l) => l.chosen || l.overloadsFit !== undefined);
}

/** Keep on `kept` the place of a row folded into it, with the places that row stood for itself (`SymbolLink.alsoAt`). */
export function foldInto(kept: SymbolLink, folded: SymbolLink): void {
  if (kept === folded) return;
  const places = kept.alsoAt ?? [];
  if (folded.sourceLine !== kept.sourceLine || folded.sourceColumn !== kept.sourceColumn) {
    places.push({ line: folded.sourceLine, ...(folded.sourceColumn !== undefined ? { column: folded.sourceColumn } : {}), confidence: folded.confidence });
  }
  // A copy of `folded` holds its list already.
  if (folded.alsoAt && folded.alsoAt !== places) for (const place of folded.alsoAt) places.push(place);
  if (places.length > 0) kept.alsoAt = places;
}

/**
 * Collapse duplicate symbol links: the same caller, target symbol and
 * (normalized) call name keep one edge (one per overload reached). The higher-confidence duplicate wins;
 * on a tie a row whose line spells the call beats one a macro's body makes (`viaMacro`), then the earliest
 * source line does, so the report points at the first occurrence.
 *
 * @param links - Links in discovery order
 * @returns A new array; the survivors keep their first-seen position
 */
export function dedupSymbolLinks(links: SymbolLink[]): SymbolLink[] {
  return remembered(dedupInto([], new Map(), links, symbolLinkKey));
}

/** The key map of each array `dedupSymbolLinks` returned, so links appended to it are deduped without re-keying it. */
const SEEN = new WeakMap<SymbolLink[], { length: number; seen: Map<string, number> }>();

/**
 * `dedupSymbolLinks([...deduped, ...extra])`, where `deduped` is what an earlier
 * call returned: the earlier keys are reused rather than rebuilt (the analyzer
 * appends dispatch, API and queue links to tens of thousands of call links).
 */
export function dedupSymbolLinksAppend(deduped: SymbolLink[], extra: readonly SymbolLink[]): SymbolLink[] {
  const memo = SEEN.get(deduped);
  if (!memo || memo.length !== deduped.length) return dedupSymbolLinks([...deduped, ...extra]);
  return remembered(dedupInto(deduped.slice(), new Map(memo.seen), extra, symbolLinkKey));
}

/** Registers a `symbolLinkKey` dedupe's result in `SEEN`, so later appends reuse its keys. */
function remembered({ result, seen }: { result: SymbolLink[]; seen: Map<string, number> }): SymbolLink[] {
  SEEN.set(result, { length: result.length, seen });
  return result;
}

/**
 * The dedupe key of a link: caller, target, normalized call name, and the marks that keep two calls apart (the
 * overload or the twin of a line reached, the twin caller, the inherited class). The one key every dedupe of finished links uses.
 */
export function symbolLinkKey(link: SymbolLink): string {
  return [
    link.sourceFile,
    link.sourceSymbol,
    link.targetFile,
    link.targetSymbol,
    normalizedCallName(link.callName),
    link.overload ? link.targetLine : "",
    link.targetColumn ?? "",
    link.twin ?? "",
    // An inherited method reached on two classes is two calls, each moved onto its class's member later.
    link.viaType ? `${link.viaTypeFile ?? ""}:${link.viaType}` : "",
  ].join("::");
}

/**
 * `dedupSymbolLinks` that keeps two calls apart unless they are exact copies: the same link key AND the same
 * source line, raw call name and target line. For links whose `viaType` was dropped (it kept two call sites apart);
 * the returned array is not a base for `dedupSymbolLinksAppend`.
 */
export function dedupExactSymbolLinks(links: SymbolLink[]): SymbolLink[] {
  return dedupInto([], new Map(), links, (l) => `${symbolLinkKey(l)}::${l.sourceLine}::${l.callName}::${l.targetLine}`).result;
}

function dedupInto(
  result: SymbolLink[],
  seen: Map<string, number>,
  links: readonly SymbolLink[],
  keyFor: (l: SymbolLink) => string,
): { result: SymbolLink[]; seen: Map<string, number> } {
  for (const link of links) {
    // Include sourceSymbol so distinct callers (e.g. route handler vs.
    // helper function in the same file) don't get collapsed into one edge.
    // The normalization on callName is the only loosening over the upstream
    // dedup — it catches case/punctuation variants pointing at the same
    // target symbol from the same caller.
    const key = keyFor(link);

    const existingIdx = seen.get(key);
    if (existingIdx === undefined) {
      seen.set(key, result.length);
      result.push(link);
      continue;
    }

    const existing = result[existingIdx]!;
    const existingRank = existing.confidence ? CONFIDENCE_RANK[existing.confidence] : 0;
    const newRank = link.confidence ? CONFIDENCE_RANK[link.confidence] : 0;
    let kept = existing;
    if (newRank > existingRank) {
      kept = link;
    } else if (newRank === existingRank && (!existing.viaMacro === !link.viaMacro ? link.sourceLine < existing.sourceLine : !link.viaMacro)) {
      // Tiebreak: a line that spells the call beats a macro use whose body makes it (rename plans and caret facts
      // read the row's line as the call's site), then the earliest source line, so the report points at the first
      // occurrence rather than a later duplicate.
      kept = link;
    }
    const folded = kept === link ? existing : link;
    // One line's calls stand in the one row left (`v!!.note(kit)` and `v?.note(kit)`).
    if (existing.callColumns && link.callColumns && existing.sourceLine === link.sourceLine) {
      const callColumns = [...new Set([...existing.callColumns, ...link.callColumns])].sort((a, b) => a - b);
      if (callColumns.length > kept.callColumns!.length) kept = { ...kept, callColumns };
    }
    // The edge returns to the binding sites of both, and to any entry when either states none.
    if (existing.viaUsage || link.viaUsage) {
      const viaUsage = existing.viaUsage && link.viaUsage ? mergeUsages(existing.viaUsage, link.viaUsage) : undefined;
      const { viaUsage: _drop, ...rest } = kept;
      kept = viaUsage ? { ...rest, viaUsage } : rest;
    }
    foldInto(kept, folded);
    if (kept.chosen && !sameOverload(existing, link)) kept = { ...kept, chosen: undefined };
    result[existingIdx] = kept;
  }
  return { result, seen };
}

/** Whether two binding sites are one: the same tag, reached through the same chain of drilled sites. */
export function sameUsage(a: UsageSite, b: UsageSite): boolean {
  if (a.file !== b.file || a.line !== b.line) return false;
  const ta = a.through ?? [], tb = b.through ?? [];
  return ta.length === tb.length && ta.every((t, i) => t.file === tb[i]!.file && t.line === tb[i]!.line);
}

/** Both lists of binding sites, each once, in order. */
function mergeUsages(a: NonNullable<SymbolLink["viaUsage"]>, b: NonNullable<SymbolLink["viaUsage"]>): NonNullable<SymbolLink["viaUsage"]> {
  const out = [...a];
  for (const u of b) if (!out.some((x) => sameUsage(x, u))) out.push(u);
  return out;
}
