import type { FileAnalysis, SymbolLink } from "../types/analysis.js";
import { applyPatches, type AnalysisPatch } from "./analysis-patches.js";
import type { ChainInput, ChainOutput } from "./linker-boundary.js";
import { checkNativeVersion, hasNativeModule, nativeInstance, nativeModule, type NativeExports, type NativeInstance } from "./native-module.js";
import { byOrdinalKey } from "./ordinal.js";
import { pluginFactsTable } from "./plugin-facts.js";

/** The crate's `VERSION` (`native/linker/src/lib.rs`): what the two sides hand each other. */
const LINKER_VERSION = 1;
const LINKER = "linker";

interface LinkerExports extends NativeExports {
  linker_version(): number;
  linker_open(): number;
  take(linker: number, part: number, ptr: number, len: number): number;
  finish(linker: number): number;
  next_piece(linker: number): number;
  result_ptr(linker: number): number;
  result_len(linker: number): number;
}

/** The parts of the input, in the order they go in (`Part` in `native/linker/src/input.rs`). */
const PARTS = { paths: 0, analyses: 1, pluginFacts: 2, rest: 3, pendingLinks: 4 };
/** What a call of the module answers. */
const [DONE, PIECE] = [0, 1];
/** A piece of the input is cut behind the line that makes it longer than this: the whole of it can be longer than any string. */
const PIECE_LENGTH = 1 << 20;

/** The output as the module gives it: its lists by name. A link is one, or the place of the pending link that stands there itself. */
interface LinkedParts {
  patches: AnalysisPatch[];
  droppedRoutes: Array<[file: number, route: number]>;
  pending: Array<[link: number, alsoAt: NonNullable<SymbolLink["alsoAt"]>]>;
  links: Array<SymbolLink | number>;
  needs: ChainOutput["needs"];
  attributeWrites?: ChainOutput["attributeWrites"];
  libraryTypes?: ChainOutput["libraryTypes"];
  dispatchLinks: [number];
}

/** Whether there is a module to link with. */
export const hasLinkerModule = (): boolean => hasNativeModule(LINKER);

/** Ends a run that asks for the module where there is none. */
export function requireLinkerModule(): void {
  if (!hasLinkerModule()) {
    throw new Error("CLARIFYDOC_ENGINE asks for the linker in Rust, and native/linker.wasm is not built: run `node scripts/build-linker.mjs`, then build the CLI, or unset the variable");
  }
}

let compiled: WebAssembly.Module | undefined;

/**
 * Does what `linkChain` does with the linker in Rust: one instance of the module takes the input in pieces, links, and
 * hands the output back in pieces. Nothing is written into `input` before the whole output is here, so a run that ends
 * with an error has changed nothing.
 */
export function linkWithModule(input: ChainInput): ChainOutput {
  const { analyses } = input;
  const inPathOrder = byOrdinalKey<FileAnalysis>((a) => a.filePath);
  // The dispatch resolvers of the TypeScript take the files as they come, those of the module by their paths.
  if (analyses.some((a, at) => at > 0 && inPathOrder(analyses[at - 1]!, a) >= 0)) throw new Error("the analyses are not in the order of their paths");
  const instance = nativeInstance<LinkerExports>(LINKER, (compiled ??= nativeModule(LINKER)));
  return applied(analyses, input.pendingLinks, run(instance, input, analyses));
}

function run({ exports: x, said }: NativeInstance<LinkerExports>, input: ChainInput, analyses: readonly FileAnalysis[]): LinkedParts {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  checkNativeVersion(LINKER, x.linker_version(), LINKER_VERSION);

  /** A call of the module: its status, or an error with what the module says of it. */
  const ask = (call: () => number): number => {
    let status: number;
    try {
      status = call();
    } catch (error) {
      // A panic writes its message before it traps, in two lines.
      throw new Error(said().trim().replace(/\s*\n\s*/g, " ") || (error as Error).message);
    }
    if (status !== DONE && status !== PIECE) throw new Error(result());
    return status;
  };
  const linker = x.linker_open();
  const result = (): string => decoder.decode(new Uint8Array(x.memory.buffer, x.result_ptr(linker), x.result_len(linker)));

  const take = (part: number, text: string): void => {
    const bytes = encoder.encode(text);
    const ptr = x.alloc(bytes.length);
    new Uint8Array(x.memory.buffer, ptr, bytes.length).set(bytes);
    ask(() => x.take(linker, part, ptr, bytes.length));
    x.dealloc(ptr, bytes.length);
  };
  const write = (part: number, values: Iterable<unknown>): void => {
    let text = "";
    for (const value of values) {
      text += `${JSON.stringify(value)}\n`;
      if (text.length < PIECE_LENGTH) continue;
      take(part, text);
      text = "";
    }
    if (text) take(part, text);
  };
  write(PARTS.paths, analyses.map((a) => a.filePath));
  write(PARTS.analyses, analyses);
  write(PARTS.pluginFacts, [pluginFactsTable([...new Set(analyses.map((a) => a.language))].sort())]);
  const { analyses: _files, pendingLinks, ...rest } = input;
  write(PARTS.rest, [{ ...rest, analyses: [] }]);
  write(PARTS.pendingLinks, pendingLinks);

  ask(() => x.finish(linker));
  const parts: Record<string, unknown[]> = Object.create(null);
  while (ask(() => x.next_piece(linker)) === PIECE) {
    const { part, items } = JSON.parse(result()) as { part: string; items: unknown[] };
    const list = (parts[part] ??= []);
    for (const item of items) list.push(item);
  }
  return parts as unknown as LinkedParts;
}

/** Writes into the analyses and the pending links what linking changes in them, and gives what `linkChain` returns. */
function applied(analyses: readonly FileAnalysis[], pending: readonly SymbolLink[], parts: LinkedParts): ChainOutput {
  applyPatches(analyses, parts.patches);
  const dropped = new Map<number, Set<number>>();
  for (const [file, route] of parts.droppedRoutes) dropped.set(file, (dropped.get(file) ?? new Set()).add(route));
  for (const [file, routes] of dropped) {
    const a = analyses[file]!;
    a.routes = a.routes.filter((_, at) => !routes.has(at));
  }
  for (const [link, alsoAt] of parts.pending) pending[link]!.alsoAt = alsoAt;
  return {
    links: parts.links.map((link) => (typeof link === "number" ? pending[link]! : link)),
    needs: parts.needs,
    ...(parts.attributeWrites ? { attributeWrites: parts.attributeWrites } : {}),
    ...(parts.libraryTypes ? { libraryTypes: parts.libraryTypes } : {}),
    droppedRoutes: parts.droppedRoutes.length,
    dispatchLinks: parts.dispatchLinks[0],
  };
}
