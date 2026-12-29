import type { FileAnalysis, SymbolLink } from "../types/analysis.js";
import { applyPatches, type AnalysisPatch } from "./analysis-patches.js";
import type { ChainInput, ChainOutput } from "./linker-boundary.js";
import { checkNativeVersion, nativeCalls, nativeInstance, nativeModule, type AnsweringExports, type NativeCalls } from "./native-module.js";
import { languagesOf, pluginFactsTable } from "./plugin-facts.js";

/** The crate's `VERSION` (`native/linker/src/lib.rs`): what the two sides hand each other. */
const LINKER_VERSION = 3;
const LINKER = "linker";

interface LinkerExports extends AnsweringExports {
  linker_version(): number;
  linker_open(): number;
  begin(linker: number, pass: number): number;
  take(linker: number, part: number, ptr: number, len: number): number;
  finish(linker: number): number;
  take_graph(linker: number, part: number, ptr: number, len: number): number;
  graph_step(linker: number, step: number): number;
  next_piece(linker: number): number;
}

/** The passes, by their numbers (`pass` in `native/linker/src/exports.rs`). Each has parts of its own. */
const PASSES = { linker: 0, edges: 1 };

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

/**
 * What the linker in Rust leaves for the passes behind it: the instance of the module, which holds the facts with its
 * patches, the links it gave and its tables. It is large, and stays until `close`.
 */
export interface LinkerSession {
  /** The files whose facts it holds, by their numbers. */
  readonly analyses: readonly FileAnalysis[];
  /** The links it holds, by their places. */
  readonly links: readonly SymbolLink[];
  /** Runs a pass on them: its input as a list for each part, in the order of their numbers, and its output by name. */
  run(pass: Exclude<keyof typeof PASSES, "linker">, parts: PassInput): Record<string, unknown[]>;
  close(): void;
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
 * into `input` before the whole output is here, and only then `keep` gets the session.
 */
export function linkWithModule(input: ChainInput, keep?: (session: LinkerSession) => void): ChainOutput {
  const run = passes();
  const output = applied(input, linked(run, input));
  keep?.(sessionOf(run, input.analyses, output.links));
  return output;
}

/** The parts of a pass, by their numbers: a list each, a value of it goes over as a line. */
type PassInput = ReadonlyArray<Iterable<unknown>>;
type RunPass = (pass: number, parts: PassInput) => Record<string, unknown[]>;

/** A new instance of the module, which runs passes on one project, one after the other. */
function passes(): RunPass {
  const { exports: x, linker, calls } = openLinker();
  return (pass, parts) => {
    calls.ask(() => x.begin(linker, pass));
    parts.forEach((values, part) => calls.hand(values, (ptr, length) => x.take(linker, part, ptr, length)));
    calls.ask(() => x.finish(linker));
    return calls.lists(() => x.next_piece(linker));
  };
}

/** Its parts are those of `Part` in `native/linker/src/input.rs`. */
function linked(run: RunPass, { analyses, pendingLinks, ...rest }: ChainInput): LinkedParts {
  const facts = [pluginFactsTable(languagesOf(analyses))];
  return run(PASSES.linker, [analyses.map((a) => a.filePath), analyses, facts, [{ ...rest, analyses: [] }], pendingLinks]) as unknown as LinkedParts;
}

function sessionOf(run: RunPass, analyses: readonly FileAnalysis[], links: readonly SymbolLink[]): LinkerSession {
  let open: RunPass | undefined = run;
  return {
    analyses,
    links,
    run(pass, parts) {
      if (!open) throw new Error("the session of the linker is closed");
      return open(PASSES[pass], parts);
    },
    close: () => void (open = undefined),
  };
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
