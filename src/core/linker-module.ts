import type { SymbolLink } from "../types/analysis.js";
import { applyPatches, type AnalysisPatch } from "./analysis-patches.js";
import type { ChainInput, ChainOutput } from "./linker-boundary.js";
import { checkNativeVersion, nativeCalls, nativeInstance, nativeModule, type AnsweringExports, type NativeCalls } from "./native-module.js";
import { languagesOf, pluginFactsTable } from "./plugin-facts.js";

/** The crate's `VERSION` (`native/linker/src/lib.rs`): what the two sides hand each other. */
const LINKER_VERSION = 2;
const LINKER = "linker";

interface LinkerExports extends AnsweringExports {
  linker_version(): number;
  linker_open(): number;
  take(linker: number, part: number, ptr: number, len: number): number;
  finish(linker: number): number;
  take_graph(linker: number, part: number, ptr: number, len: number): number;
  graph_step(linker: number, step: number): number;
  next_piece(linker: number): number;
}

/** The parts of the input, in the order they go in (`Part` in `native/linker/src/input.rs`). */
const PARTS = { paths: 0, analyses: 1, pluginFacts: 2, rest: 3, pendingLinks: 4 };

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

let compiled: WebAssembly.Module | undefined;

/** A linker of its own in a new instance of the module, and the calls of it. */
export function openLinker(): { exports: LinkerExports; linker: number; calls: NativeCalls } {
  const instance = nativeInstance<LinkerExports>(LINKER, (compiled ??= nativeModule(LINKER)));
  const { exports } = instance;
  checkNativeVersion(LINKER, exports.linker_version(), LINKER_VERSION);
  const linker = exports.linker_open();
  return { exports, linker, calls: nativeCalls(instance, linker) };
}

/**
 * Does what `linkChain` does with the linker in Rust: one instance of the module takes the input in pieces, links, and
 * hands the output back in pieces. The files have to be in path order: the module takes them in no other. Nothing is written
 * into `input` before the whole output is here.
 */
export function linkWithModule(input: ChainInput): ChainOutput {
  return applied(input, run(input));
}

function run({ analyses, pendingLinks, ...rest }: ChainInput): LinkedParts {
  const { exports: x, linker, calls } = openLinker();
  const hand = (part: number, values: Iterable<unknown>): void => calls.hand(values, (ptr, length) => x.take(linker, part, ptr, length));
  hand(PARTS.paths, analyses.map((a) => a.filePath));
  hand(PARTS.analyses, analyses);
  hand(PARTS.pluginFacts, [pluginFactsTable(languagesOf(analyses))]);
  hand(PARTS.rest, [{ ...rest, analyses: [] }]);
  hand(PARTS.pendingLinks, pendingLinks);
  calls.ask(() => x.finish(linker));
  return calls.lists(() => x.next_piece(linker)) as unknown as LinkedParts;
}

/** Writes into the analyses and the pending links what linking changes in them, and gives what `linkChain` returns. */
function applied({ analyses, pendingLinks: pending }: ChainInput, parts: LinkedParts): ChainOutput {
  applyPatches(analyses, parts.patches);
  const dropped = new Set(parts.droppedRoutes.map(([file, route]) => analyses[file]!.routes[route]!));
  for (const a of new Set(parts.droppedRoutes.map(([file]) => analyses[file]!))) a.routes = a.routes.filter((route) => !dropped.has(route));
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
