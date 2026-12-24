import type { FileAnalysis, FunctionInfo, ParamInfo } from "../../../types/analysis.js";
import { stripAngleGroups } from "../shared/path-utils.js";

/** A routine's header as one build reads it. */
interface Header {
  /** `class.routine`, or a unit routine's name, in lower case. */
  key: string;
  params: ParamInfo[];
}

/**
 * What a header's owner is read from: a type that opens a body (`TBay = class(TBase)`; no forward declaration, no `class of`), a
 * record written in place, the `end` that closes one, the implementation part, or a routine's name with the `(` of its list.
 */
const HEADER_WORD = /\b(\w+)(?:<[\w\s,:]*>)?\s*=\s*(?:packed\s+)?(?:class|record|interface|object)\b(?!\s*(?:of\b|;|\([^)]*\)\s*;))|:\s*(?:packed\s+)?(record)\b|\b(end|implementation)\b|\b(?:procedure|function|constructor|destructor)\s+(\w+(?:(?:<[\w\s,:]*>)?\.\w+)*)(?:<[\w\s,:]*>)?\s*(\()?/gi;

/** A parameter list from its `(` on, a string or comment in it read whole. */
const PARAMETER_LIST = /\((?:[^()'{]|'[^'\n]*'|\{[^}]*\}|\([^()]*\))*\)/y;

function parametersIn(list: string): ParamInfo[] {
  const code = list.slice(1, -1).replace(/\{[^}]*\}|\(\*(?:(?!\*\))[\s\S])*\*\)/g, " ").replace(/'[^'\n]*'/g, (s) => s.replace(/[;:,=]/g, "_"));
  return code.split(";").filter((group) => group.trim() !== "").flatMap((group) => {
    const equals = group.indexOf("=");
    const defaultValue = equals < 0 ? null : group.slice(equals + 1).trim();
    const [names, type] = (equals < 0 ? group : group.slice(0, equals)).split(":") as [string, string | undefined];
    return names.replace(/\[[^\]]*\]/g, " ").replace(/\b(?:const|var|out|constref)\s/gi, " ").split(",")
      .map((name) => ({ name: name.trim(), type: type?.trim() ?? null, defaultValue }));
  });
}

/** Every routine header `text` writes, in order, in a type's body or outside one. */
function headersOf(text: string): Header[] {
  const headers: Header[] = [];
  const owners: string[] = [];
  for (const m of text.matchAll(HEADER_WORD)) {
    if (m[1] || m[2]) owners.push(m[1] ?? "");
    else if (m[3]) {
      if (m[3].toLowerCase() === "end") owners.pop();
      else owners.length = 0;
    } else {
      const path = stripAngleGroups(m[4]!).split(".");
      const owner = path.length > 1 ? path.at(-2) : owners.at(-1);
      let params: ParamInfo[] = [];
      if (m[5]) {
        PARAMETER_LIST.lastIndex = m.index + m[0].length - 1;
        const list = PARAMETER_LIST.exec(text)?.[0];
        if (!list) continue;
        params = parametersIn(list);
      }
      headers.push({ key: `${owner ? `${owner}.` : ""}${path.at(-1)}`.toLowerCase(), params });
    }
  }
  return headers;
}

const spelled = (params: readonly ParamInfo[]): string => params.map((p) => `${p.name}:${p.type ?? ""}=${p.defaultValue ?? ""}`).join(";").replace(/\s+/g, "").toLowerCase();
const named = (params: readonly ParamInfo[]): string => params.map((p) => p.name).join(",").toLowerCase();

/** `own` with what `other` writes otherwise: a parameter one of the two does not have, or gives a default, is one a call may leave out. */
function joined(own: readonly ParamInfo[], other: readonly ParamInfo[]): ParamInfo[] {
  return Array.from({ length: Math.max(own.length, other.length) }, (_, i) => {
    const param = own[i] ?? other[i]!;
    const needed = own[i] && other[i] && (other[i]!.defaultValue === null || param.defaultValue !== null);
    return needed ? param : { ...param, optional: true };
  });
}

/**
 * A routine whose header stands in two branches of a compiler directive (`{$IFDEF FULL} procedure Tow(Car: Integer; Far:
 * Boolean); {$ELSE} procedure Tow(Car: Integer); {$ENDIF}`, or a parameter group that does) is read by the first one. The
 * header the other build has (`alternates`: the source with the other branch kept) says which of its parameters a call may leave
 * out and which it may add, so a call written for that build still fits. The headers only one reading has are paired in order.
 */
export function joinAlternateHeaders(analysis: FileAnalysis, kept: string, alternates: readonly string[]): void {
  const read = headersOf(kept);
  /** The file's routines by key, each with its parameters' names as `kept` writes them. */
  const byKey = new Map<string, Array<{ fn: FunctionInfo; names: string }>>();
  const add = (key: string, fn: FunctionInfo): void => {
    const same = byKey.get(key.toLowerCase());
    const entry = { fn, names: named(fn.params) };
    if (same) same.push(entry);
    else byKey.set(key.toLowerCase(), [entry]);
  };
  for (const alternate of alternates) {
    /** Per routine, the headers only one of the two readings has. */
    const apart = new Map<string, { own: Map<string, ParamInfo[]>; other: Map<string, ParamInfo[]> }>();
    for (const [side, headers] of [["own", read], ["other", headersOf(alternate)]] as const) {
      for (const h of headers) {
        const at = apart.get(h.key) ?? { own: new Map(), other: new Map() };
        apart.set(h.key, at);
        at[side].set(spelled(h.params), h.params);
      }
    }
    for (const [key, { own, other }] of apart) {
      const ownOnly = [...own].filter(([s]) => !other.has(s)).map(([, params]) => params);
      const otherOnly = [...other].filter(([s]) => !own.has(s)).map(([, params]) => params);
      if (ownOnly.length === 0 || otherOnly.length === 0) continue;
      if (byKey.size === 0) {
        for (const fn of analysis.functions) add(fn.name, fn);
        for (const cls of analysis.classes) for (const m of cls.methods) add(`${cls.name}.${m.name === "constructor" ? "create" : m.name}`, m);
      }
      ownOnly.slice(0, otherOnly.length).forEach((params, i) => {
        for (const { fn, names } of byKey.get(key) ?? []) if (names === named(params)) fn.params = joined(fn.params, otherOnly[i]!);
      });
    }
  }
}
