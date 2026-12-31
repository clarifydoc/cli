import { isTestFile } from "../../../core/test-file-detector.js";
import type { CallInfo, FileAnalysis, FunctionInfo, SymbolLink } from "../../../types/analysis.js";
import type { ProjectPass } from "../../../types/language-plugin.js";
import { folderOf, sharedFolders } from "../shared/path-utils.js";
import { resolveAsmInclude } from "./includes.js";
import { macroCallLookup } from "./macro-uses.js";
import { programLookup, type Program } from "./module-definitions.js";
import { NEAR_MARKER, SERVICE_MARKER } from "./read.js";

/**
 * The calls the object linker binds by name: assembler to assembler in another file, assembler to C and C to assembler.
 * No import states them (`extrn passBall:far` names no file, a C prototype stands in a header that defines nothing), so
 * the name is all there is, and only what a file hands out answers to it: a `PUBLIC` procedure, a C function not `static`.
 *
 *  - A name the calling file or a file it includes defines is that one: the linker's scopes answer it.
 *  - A program is linked on its own. Where a module definition file says which program a definition belongs to, a caller
 *    outside it reaches what it exports and nothing else; a VxD service is reached from every VxD. A `NEAR` procedure is
 *    not reached from another program, whether its own has a definition file or not.
 *  - The spelling written wins over one in another letter case (`PUBLIC` names are folded by default, C's `pascal` too).
 *  - Of several, the one sharing the most folders with the caller: a tree often holds the same routine per product or
 *    build. Two equally near decide nothing.
 *  - What a use of a macro calls is known here first, since the macro stands in an included file: such a call is linked by
 *    this pass also where its own file or an included one answers it, always `INFERRED` or weaker, and names the macro.
 *  - A call from C to C is never touched, also where an assembler procedure of the name lies further away.
 */

/** A file that takes part: where it is, and the program it is linked into. */
interface Caller {
  analysis: FileAnalysis;
  folder: string;
  program: Program | null;
  isTest: boolean;
}

interface Definition extends Caller {
  fn: FunctionInfo;
}

const isAsm = (a: FileAnalysis): boolean => a.language === "asm";
const takesPart = (a: FileAnalysis): boolean => isAsm(a) || a.language === "c" || a.language === "cpp";

/** Every function another object file can name, by lower-cased name. */
function publicFunctions(files: readonly Caller[]): Map<string, Definition[]> {
  const out = new Map<string, Definition[]>();
  for (const file of files) {
    for (const fn of file.analysis.functions) {
      if (!fn.isExported || fn.localTo || fn.namespace) continue;
      const key = fn.name.toLowerCase();
      const list = out.get(key);
      if (list) list.push({ ...file, fn });
      else out.set(key, [{ ...file, fn }]);
    }
  }
  return out;
}

/**
 * Whether code of `caller` can be linked to a definition: `stated` where the folder, the program, its exports or a
 * service declaration says so, `open` where nothing says which program either belongs to.
 */
function reach(caller: Caller, d: Definition): "stated" | "open" | null {
  if (caller.folder === d.folder) return "stated";
  if (d.fn.markers?.includes(SERVICE_MARKER)) return isAsm(caller.analysis) ? "stated" : null;
  if (d.program) return d.program === caller.program || d.program.exports.has(d.fn.name.toLowerCase()) ? "stated" : null;
  // A folder of no program is a library more than one links, or the project has no definition files at all.
  const near = d.fn.markers?.includes(NEAR_MARKER);
  return caller.program && near ? null : "open";
}

/** The definition a call of `name` from `caller` means, with how sure that is. */
function definitionFor(name: string, caller: Caller, published: ReadonlyMap<string, Definition[]>): { definition: Definition; sure: boolean } | null {
  const { projectId } = caller.analysis;
  let named = (published.get(name.toLowerCase()) ?? []).filter(
    (d) => d.analysis.projectId === projectId && (caller.isTest || !d.isTest) && reach(caller, d) !== null,
  );
  const spelled = named.filter((d) => d.fn.name === name);
  if (spelled.length > 0) named = spelled;
  let best = -1;
  let nearest: Definition[] = [];
  for (const d of named) {
    const near = d.folder === caller.folder ? Number.MAX_SAFE_INTEGER : sharedFolders(caller.folder, d.folder);
    if (near > best) {
      best = near;
      nearest = [d];
    } else if (near === best) nearest.push(d);
  }
  if (nearest.length !== 1) return null;
  const [definition] = nearest as [Definition];
  if (definition.folder === caller.folder) return { definition, sure: true };
  const guessed = reach(caller, definition) === "open" && (caller.program !== null || !!definition.fn.markers?.includes(NEAR_MARKER));
  return { definition, sure: named.length === 1 && !guessed };
}

/** Whether the call writes a plain name no nearer scope binds. */
function namesLinkedCode(call: CallInfo, caller: FileAnalysis, fn: Pick<FunctionInfo, "params" | "localTypes">): boolean {
  if (call.kind !== "internal" && call.kind !== "cross-file") return false;
  if (isAsm(caller)) return true;
  // A name C hands on may be any variable; only a call says it is code.
  if (call.passed || call.boundLocally || call.callbackParam || !/^\w+$/.test(call.name)) return false;
  return !fn.params.some((p) => p.name === call.name) && !fn.localTypes?.some((l) => l.name === call.name);
}

export const asmLinkedNamesPass: ProjectPass = {
  label: "Assembler and C calls bound by name",
  async run(analyses, ctx) {
    if (!analyses.some(isAsm)) return 0;
    const programOf = programLookup(ctx.projectRoot);
    const files: Caller[] = [];
    for (const analysis of analyses) {
      if (!takesPart(analysis)) continue;
      const folder = folderOf(analysis.filePath);
      files.push({ analysis, folder, program: await programOf(folder), isTest: isTestFile(analysis.filePath, analysis.language) });
    }
    const published = publicFunctions(files);
    const byPath = new Map(files.map((f) => [f.analysis.filePath, f.analysis]));
    const paths = new Set(byPath.keys());
    const macroCallsOf = macroCallLookup(ctx.projectRoot, byPath);
    const links: SymbolLink[] = [];
    for (const file of files) {
      const caller = file.analysis;
      const fold = (name: string): string => (isAsm(caller) ? name.toLowerCase() : name);
      // The names in scope: the file's own and, for an assembler file, those of the files it pastes in.
      const scope = new Set([...caller.functions.map((f) => f.name), ...caller.classes.map((c) => c.name)].map(fold));
      const included = new Map<string, Definition[]>();
      if (isAsm(caller)) {
        for (const i of caller.imports) {
          const path = resolveAsmInclude(caller.filePath, i.source, paths);
          const analysis = path ? byPath.get(path) : undefined;
          for (const fn of analysis?.functions ?? []) {
            scope.add(fold(fn.name));
            included.set(fold(fn.name), [...(included.get(fold(fn.name)) ?? []), { ...file, analysis: analysis!, fn }]);
          }
        }
      }
      /** What a call a macro makes means outside the caller's file: the one procedure an included file defines, else what the object linker binds. */
      const outside = (call: CallInfo): ReturnType<typeof definitionFor> => {
        const names = call.fallbackName ? [call.name, call.fallbackName] : [call.name];
        for (const name of names) {
          const pasted = included.get(fold(name));
          if (pasted) return pasted.length === 1 ? { definition: pasted[0]!, sure: true } : null;
        }
        if (names.some((n) => scope.has(fold(n)))) return null;
        return definitionFor(names[0]!, file, published) ?? (names[1] ? definitionFor(names[1], file, published) : null);
      };
      const read = (fn: FunctionInfo, symbol: string, members?: ReadonlySet<string>): void => {
        const seen = new Set<string>();
        for (const call of fn.calls) {
          if (!namesLinkedCode(call, caller, fn)) continue;
          const names = call.fallbackName ? [call.name, call.fallbackName] : [call.name];
          if (names.some((n) => scope.has(fold(n)) || members?.has(n))) continue;
          const found = definitionFor(names[0]!, file, published) ?? (names[1] ? definitionFor(names[1], file, published) : null);
          if (!found) continue;
          const { analysis, fn: target } = found.definition;
          if (analysis === caller || !(isAsm(caller) || isAsm(analysis))) continue;
          const key = `${analysis.filePath}\0${target.name}\0${call.passed ? 1 : 0}`;
          if (seen.has(key)) continue;
          seen.add(key);
          links.push({
            sourceFile: caller.filePath,
            sourceSymbol: symbol,
            sourceLine: call.line,
            callName: call.name,
            targetFile: analysis.filePath,
            targetSymbol: target.name,
            targetLine: target.line,
            confidence: found.sure ? "INFERRED" : "AMBIGUOUS",
            strategy: "unique-global",
            relation: call.passed ? "passes" : "calls",
            ...(call.jump ? { jump: true as const } : {}),
          });
        }
      };
      for (const fn of caller.functions) read(fn, fn.name);
      if (isAsm(caller)) {
        const seen = new Set<string>();
        for (const { symbol, macro, call, target } of await macroCallsOf(caller)) {
          const found = target ? { definition: { ...file, fn: target }, sure: true } : outside(call);
          if (!found) continue;
          const { analysis, fn } = found.definition;
          const key = `${symbol}\0${analysis.filePath}\0${fn.name}`;
          if (seen.has(key)) continue;
          seen.add(key);
          links.push({
            sourceFile: caller.filePath,
            sourceSymbol: symbol,
            sourceLine: call.line,
            callName: call.name,
            targetFile: analysis.filePath,
            targetSymbol: fn.name,
            targetLine: fn.line,
            viaMacro: macro,
            confidence: found.sure ? "INFERRED" : "AMBIGUOUS",
            strategy: "unique-global",
            relation: "calls",
          });
        }
      }
      for (const cls of caller.classes) {
        const members = new Set(cls.methods.map((m) => m.name));
        for (const m of cls.methods) read(m, `${cls.name}.${m.name}`, members);
      }
    }
    ctx.pendingLinks?.push(...links);
    return links.length;
  },
};
