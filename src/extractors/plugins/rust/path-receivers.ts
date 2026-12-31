import type { CallInfo, FunctionInfo } from "../../../types/analysis.js";
import { heldCallsOf, holdNoiseCall } from "../../shared/call-graph.js";
import { lineOfOffset } from "../shared/text-scan.js";

/** The first name of a path: `self` of `self.league.club`. */
export const headOf = (path: string): string => path.split(".", 1)[0]!;

/**
 * The value a receiver's name is read from: `self` before `.kit.wash()`, `self.league` before `.club.play()`. Empty where the
 * name stands alone, null where a call, an index or a type gives the value.
 */
export function ownerBefore(code: string, at: number): string | null {
  const parts: string[] = [];
  let end = at;
  for (;;) {
    while (/\s/.test(code[end - 1] ?? "")) end--;
    // `0..kits.len()` is a range.
    if (code[end - 1] !== "." || code[end - 2] === ".") return parts.join(".");
    end--;
    while (/\s/.test(code[end - 1] ?? "")) end--;
    const stop = end;
    while (/\w/.test(code[end - 1] ?? "")) end--;
    if (end === stop || code[end - 1] === ":") return null;
    parts.unshift(code.slice(end, stop));
  }
}

/**
 * A call is named by the last two names of its receiver's path (`self.kit.wash()` and `kit.wash()` alike). Where the function
 * has a parameter or a local of the first name, that one's type would be taken for the field's: says of each such call which
 * value it is on (`receiverFrom`), and adds the one that was left out as a repeated name. Where nothing says what the path
 * begins with, the call stays as it is: a local often goes into a field of its own name. `code` is the body without comments
 * and strings, line for line, `starts` where each line begins.
 */
export function addPathReceivers(fn: FunctionInfo, code: string, starts: number[]): void {
  const known = [...fn.params, ...(fn.localTypes ?? [])];
  const names = new Set(known.map((n) => n.name));
  // A name whose type is only the one of what a call gives: the linker may not find it.
  const typed = new Set(["self", ...known.filter((n) => n.type).map((n) => n.name)]);
  const held = new Set(heldCallsOf(fn.calls));
  const clashing = new Map<string, CallInfo[]>();
  for (const call of [...fn.calls, ...held]) {
    const dot = call.name.indexOf(".");
    if (dot > 0 && names.has(call.name.slice(0, dot)) && !/[.(:]/.test(call.name.slice(dot + 1))) (clashing.get(call.name) ?? clashing.set(call.name, []).get(call.name)!).push(call);
  }
  if (clashing.size === 0) return;
  const sites = new Map<string, Array<{ line: number; column: number; owner: string | null }>>();
  for (const m of code.matchAll(/\b([A-Za-z_]\w*)\s*\.\s*([A-Za-z_]\w*)\s*(?:\(|::\s*<)/g)) {
    const name = `${m[1]}.${m[2]}`;
    if (!clashing.has(name)) continue;
    const row = lineOfOffset(starts, m.index) - 1;
    const owner = ownerBefore(code, m.index);
    const head = headOf(owner ?? "");
    const isKnown = !head || head === "self" || names.has(head);
    (sites.get(name) ?? sites.set(name, []).get(name)!).push({ line: fn.line + row, column: m.index - starts[row]!, owner: isKnown ? owner : null });
  }
  for (const [name, found] of sites) {
    if (!found.some((s) => s.owner)) continue;
    const calls = clashing.get(name)!;
    const told = new Set<string | null>();
    for (const call of calls) {
      const site = found.find((s) => s.line === call.line && s.column === call.column);
      if (!site) continue;
      told.add(site.owner);
      if (site.owner) stateOwner(call, site.owner, typed);
    }
    if (told.size === 0) continue;
    for (const { line, column, owner } of found) {
      if (owner === null || told.has(owner)) continue;
      told.add(owner);
      const call: CallInfo = { name, kind: "internal", target: null, line, column };
      if (owner) {
        if (owner !== "self") call.receiverCut = true;
        stateOwner(call, owner, typed);
      }
      if (held.has(calls[0]!)) holdNoiseCall(fn.calls, call);
      else fn.calls.push(call);
    }
  }
}

/** Says what `call` is made on, where its name does not say all of it. */
function stateOwner(call: CallInfo, owner: string, typed: ReadonlySet<string>): void {
  delete call.receiverType;
  delete call.receiverFrom;
  if (typed.has(headOf(owner))) call.receiverUntyped = true;
  call.receiverFrom = { from: `${owner}.${headOf(call.name)}`, member: true };
}
