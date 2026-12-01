import type { FunctionInfo, ScreenComponentInfo, ScreenInfo } from "../../../types/analysis.js";
import { splitTopLevel } from "../../shared/split-top-level.js";

/**
 * The BMS reader: the mapsets, maps and fields of one normalized file (`source.ts`: comments gone, a continued
 * statement on its first line).
 *
 *  - `SQUAD DFHMSD TYPE=&SYSPARM,…` opens mapset `SQUAD` (`DFHMSD TYPE=FINAL` ends it).
 *  - `PITCH DFHMDI SIZE=(24,80),…` is a map of the open mapset, an EXPORTED function named `SQUAD/PITCH` (what
 *    `CallInfo.entryScope` of a COBOL `SEND MAP` names). A map outside any mapset is an unexported function: no
 *    program can name its mapset.
 *  - `LINEUP DFHMDF POS=(5,10),LENGTH=12,ATTRB=(UNPROT,FSET),INITIAL='…'` is a field of the map above it: not a call.
 *    A map is also the screen the terminal shows: one `ScreenInfo` per map, its fields the components.
 *
 * Every name is upper-cased (assembler names are, and COBOL spells them in any case).
 */

/** `[label] DFHMSD|DFHMDI|DFHMDF [operands [remarks]]`, the label starting in column 1. */
const MACRO = /^(\S*)[ \t]+(DFHMSD|DFHMDI|DFHMDF)(?:[ \t]+(.*))?$/i;

interface Field {
  name: string;
  line: number;
  keys: Map<string, string>;
}

export interface BmsMap {
  mapset: string | null;
  name: string;
  line: number;
  endLine: number;
  keys: Map<string, string>;
  fields: Field[];
  /** The same `SET/MAP` an earlier map of the file already is: kept, unexported, under a name that carries its line. */
  duplicate?: true;
}

export interface BmsRead {
  maps: BmsMap[];
}

const memo = new WeakMap<readonly string[], BmsRead>();

/** The operand field: the text up to the first blank outside a quote and outside parentheses (the rest is remarks). */
function operandField(rest: string): string {
  let quote = false;
  let depth = 0;
  for (let i = 0; i < rest.length; i++) {
    const c = rest[i]!;
    if (c === "'") quote = !quote;
    else if (quote) continue;
    else if (c === "(") depth++;
    else if (c === ")") depth--;
    else if ((c === " " || c === "\t") && depth <= 0) return rest.slice(0, i);
  }
  return rest;
}

/** `KEY=value,KEY=(a,b),FLAG` → the upper-cased key → its value text (`''` for a bare word). */
function operands(rest: string | undefined): Map<string, string> {
  const keys = new Map<string, string>();
  if (!rest) return keys;
  for (const part of splitTopLevel(operandField(rest), { quotes: "'", brackets: "()", trim: true, tail: "blank" })) {
    const eq = part.indexOf("=");
    const key = (eq < 0 ? part : part.slice(0, eq)).trim().toUpperCase();
    if (key && !keys.has(key)) keys.set(key, eq < 0 ? "" : part.slice(eq + 1).trim());
  }
  return keys;
}

/** The read of `lines`, the NORMALIZED text (the preprocess has run), once per array. */
export function readBms(lines: readonly string[]): BmsRead {
  const known = memo.get(lines);
  if (known) return known;
  const maps: BmsMap[] = [];
  let mapset: string | null = null;
  let map: BmsMap | null = null;
  let lastText = lines.length;
  while (lastText > 1 && lines[lastText - 1]!.trim() === "") lastText--;
  const close = (before: number): void => {
    if (map) map.endLine = Math.max(map.line, before);
    map = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const m = MACRO.exec(lines[i]!);
    if (!m) continue;
    const label = m[1]!.toUpperCase();
    const macro = m[2]!.toUpperCase();
    const keys = operands(m[3]);
    if (macro === "DFHMSD") {
      close(i);
      mapset = keys.get("TYPE")?.toUpperCase() === "FINAL" || !label ? null : label;
    } else if (macro === "DFHMDI") {
      close(i);
      if (!label) continue;
      map = { mapset, name: label, line: i + 1, endLine: lastText, keys, fields: [] };
      if (maps.some((x) => x.mapset === mapset && x.name === label && !x.duplicate)) map.duplicate = true;
      maps.push(map);
    } else if (map) {
      map.fields.push({ name: label, line: i + 1, keys });
    }
  }
  close(lastText);
  const read = { maps };
  memo.set(lines, read);
  return read;
}

/** The name a map is known by: `SQUAD/PITCH` inside a mapset, the bare map name outside one. */
export const mapKey = (map: BmsMap): string => (map.mapset ? `${map.mapset}/${map.name}` : map.name) + (map.duplicate ? `#${map.line}` : "");

export function bmsFunctions(lines: readonly string[]): FunctionInfo[] {
  return readBms(lines).maps.map((map) => ({
    name: mapKey(map),
    params: [],
    returnType: null,
    isAsync: false,
    isExported: map.mapset !== null && !map.duplicate,
    decorators: [],
    calls: [],
    line: map.line,
    endLine: map.endLine,
  }));
}

/** `(5,10)` → [5, 10]. */
function pair(value: string | undefined): [number, number] | null {
  const m = value ? /^\(\s*(\d+)\s*,\s*(\d+)\s*\)$/.exec(value) : null;
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** The attribute words of `ATTRB=(ASKIP,NORM)` or `ATTRB=PROT`. */
function attributes(value: string | undefined): Set<string> {
  const words = (value ?? "").replace(/^\(|\)$/g, "").split(",");
  return new Set(words.map((w) => w.trim().toUpperCase()).filter(Boolean));
}

/** The text of an `INITIAL='…'` literal (`''` is one apostrophe), or null. */
function initial(value: string | undefined): string | null {
  const m = value ? /^'(.*)'$/.exec(value) : null;
  return m ? m[1]!.replace(/''/g, "'") : null;
}

function component(field: Field): ScreenComponentInfo {
  const attrs = attributes(field.keys.get("ATTRB"));
  const pos = pair(field.keys.get("POS"));
  const caption = initial(field.keys.get("INITIAL"));
  // LENGTH defaults to the length of the INITIAL text; an explicit `LENGTH=0` is an attribute byte only.
  const written = field.keys.get("LENGTH");
  const length = written === undefined ? (caption?.length ?? 0) : Number(written);
  // The attribute defaults to ASKIP: a field is open for input only when it says UNPROT (NUM implies it).
  const readOnly = !(attrs.has("UNPROT") || attrs.has("NUM"));
  const known = Number.isInteger(length) && length > 0;
  return {
    name: field.name || (pos ? `R${pos[0]}C${pos[1]}` : `line${field.line}`),
    componentType: "DFHMDF",
    category: readOnly ? "display" : "input",
    caption,
    position: pos && known ? { left: pos[1], top: pos[0], width: length, height: 1 } : null,
    align: null,
    visible: !attrs.has("DRK"),
    children: [],
    events: [],
    dataBindings: [],
    ...(pos && !known ? { origin: { left: pos[1], top: pos[0] } } : {}),
    constraints: { ...(known ? { maxLength: length } : {}), ...(readOnly ? { readOnly: true } : {}) },
    line: field.line,
  };
}

export function bmsScreens(lines: readonly string[], filePath: string): ScreenInfo[] {
  return readBms(lines).maps.map((map) => {
    const size = pair(map.keys.get("SIZE"));
    return {
      name: mapKey(map),
      formType: "BMSMap",
      caption: null,
      dimensions: size ? { width: size[1], height: size[0] } : null,
      components: map.fields.map(component),
      filePath,
      routePath: null,
      navigatesTo: [],
    };
  });
}
