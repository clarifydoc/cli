import { insideRoot } from "../../../core/inside-root.js";
import { readTextFile } from "../../../core/read-text-file.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { resolveAsmInclude } from "./includes.js";
import { makesCall, readMacroCalls, type MacroCall } from "./read.js";
import { readSource, type AsmSource, type MacroText } from "./source.js";

/**
 * What the macros a file uses call. A macro is known by where it is defined: the file itself, else the files it includes,
 * at any depth. Two of them that define it differently decide nothing: which stands last depends on the build.
 */

/** The definitions of a file by the macro's lower-cased name. */
type Definitions = ReadonlyMap<string, readonly MacroText[]>;

/** How many includes deep a macro is looked for. */
const INCLUDE_DEPTH = 6;

function definitionsOf(source: AsmSource): Definitions {
  const out = new Map<string, MacroText[]>();
  for (const macro of source.macros) {
    const list = out.get(macro.key);
    if (list) list.push(macro);
    else out.set(macro.key, [macro]);
  }
  return out;
}

const sameText = (a: readonly MacroText[], b: readonly MacroText[]): boolean => a.length === b.length && a.every((m, i) => m.params === b[i]!.params && m.body.join("\n") === b[i]!.body.join("\n"));

/** Answers for one analysis at a time, from its source on disk: a use of a macro is written in no analysis, being an instruction like any other. */
export function macroCallLookup(projectRoot: string, byPath: ReadonlyMap<string, FileAnalysis>): (caller: FileAnalysis) => Promise<MacroCall[]> {
  const paths = new Set(byPath.keys());
  const defined = new Map<string, Promise<Definitions>>();
  const holding = new Map<MacroText, boolean>();
  const calls = (macro: MacroText): boolean => {
    let answer = holding.get(macro);
    if (answer === undefined) holding.set(macro, (answer = makesCall(macro)));
    return answer;
  };
  const sourceOf = async (file: string): Promise<AsmSource> => {
    const path = insideRoot(projectRoot, file);
    return readSource(((path && (await readTextFile(path).catch(() => ""))) || "").split(/\r?\n/));
  };
  const definitionsIn = (file: string): Promise<Definitions> => {
    let found = defined.get(file);
    if (!found) defined.set(file, (found = sourceOf(file).then(definitionsOf)));
    return found;
  };
  return async (caller) => {
    if (caller.functions.length === 0) return [];
    const source = await sourceOf(caller.filePath);
    const own = definitionsOf(source);
    const visible = new Map<string, readonly MacroText[] | null>();
    const seen = new Set([caller.filePath]);
    let level = [caller];
    for (let depth = 0; depth < INCLUDE_DEPTH && level.length > 0; depth++) {
      const next: FileAnalysis[] = [];
      for (const from of level) {
        for (const { source: written } of from.imports) {
          const file = resolveAsmInclude(from.filePath, written, paths);
          if (!file || seen.has(file)) continue;
          seen.add(file);
          next.push(byPath.get(file)!);
          for (const [key, macros] of await definitionsIn(file)) {
            const other = visible.get(key);
            visible.set(key, other === undefined || (other && sameText(other, macros)) ? macros : null);
          }
        }
      }
      level = next;
    }
    for (const [key, macros] of own) visible.set(key, macros);
    const calling = new Map([...visible].map(([key, macros]) => [key, (macros ?? []).filter(calls)] as const).filter(([, macros]) => macros.length > 0));
    return calling.size > 0 ? readMacroCalls(source, calling) : [];
  };
}
