import type { FileAnalysis, SymbolLink } from "../types/analysis.js";
import { applyPatches, type AnalysisPatch } from "./analysis-patches.js";
import type { ChainInput, ChainOutput } from "./linker-boundary.js";
import { checkNativeVersion, nativeCalls, nativeInstance, nativeModule, type AnsweringExports, type NativeCalls, type TextCall } from "./native-module.js";
import { languagesOf, pluginFactsTable } from "./plugin-facts.js";

/** The crate's `VERSION` (`native/linker/src/lib.rs`): what the two sides hand each other. */
const LINKER_VERSION = 4;
const LINKER = "linker";

interface LinkerExports extends AnsweringExports {
  linker_version(): number;
  linker_open(): number;
  begin(linker: number, pass: number): number;
  take(linker: number, part: number, ptr: number, len: number): number;
  finish(linker: number): number;
  next_piece(linker: number): number;
}

/** The passes, by their numbers (`PASSES` in `native/linker/src/pass.rs`). */
const PASSES = { linker: 0, edges: 1, communities: 2, topology: 3, blastRadius: 4 };

/** A part of the input of a pass: a list, each value of which goes over as a line of JSON, or what writes a list of whole numbers. */
type PassPart = Iterable<unknown> | Parameters<NativeCalls["handNumbers"]>[0];

/**
 * Runs a pass: its parts in the order of their numbers, and its output as `T`, its lists by name. A part is read when its
 * turn comes, so what the others fill while they are written stands behind them.
 */
export type RunPass = <T>(pass: keyof typeof PASSES, parts: readonly PassPart[]) => T;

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
  /** Runs a pass on them. */
  readonly run: RunPass;
  close(): void;
}

let compiled: WebAssembly.Module | undefined;

/** A new instance of the module, which runs passes on one project, one after the other. */
export function linkerPasses(): RunPass {
  const instance = nativeInstance<LinkerExports>(LINKER, (compiled ??= nativeModule(LINKER)));
  const { exports: x } = instance;
  checkNativeVersion(LINKER, x.linker_version(), LINKER_VERSION);
  const linker = x.linker_open();
  const calls = nativeCalls(instance, linker);
  return <T>(pass: keyof typeof PASSES, parts: readonly PassPart[]): T => {
    calls.ask(() => x.begin(linker, PASSES[pass]));
    parts.forEach((values, part) => {
      const take: TextCall = (ptr, length) => x.take(linker, part, ptr, length);
      if (typeof values === "function") calls.handNumbers(values, take);
      else calls.hand(values, take);
    });
    calls.ask(() => x.finish(linker));
    return calls.lists(() => x.next_piece(linker)) as T;
  };
}

/**
 * Does what `linkChain` does with the linker in Rust: one instance of the module takes the input in pieces, links, and
 * hands the output back in pieces. The files have to be in path order: the module takes them in no other. Nothing is written
 * into `input` before the whole output is here, and only then `keep` gets the session.
 */
export function linkWithModule(input: ChainInput, keep?: (session: LinkerSession) => void): ChainOutput {
  const run = linkerPasses();
  const output = applied(input, linked(run, input));
  keep?.(sessionOf(run, input.analyses, output.links));
  return output;
}

/** Its parts are those of `Part` in `native/linker/src/input.rs`. */
function linked(run: RunPass, { analyses, pendingLinks, ...rest }: ChainInput): LinkedParts {
  const facts = [pluginFactsTable(languagesOf(analyses))];
  return run<LinkedParts>("linker", [analyses.map((a) => a.filePath), analyses, facts, [{ ...rest, analyses: [] }], pendingLinks]);
}

function sessionOf(run: RunPass, analyses: readonly FileAnalysis[], links: readonly SymbolLink[]): LinkerSession {
  let open: RunPass | undefined = run;
  return {
    analyses,
    links,
    run(pass, parts) {
      if (!open) throw new Error("the session of the linker is closed");
      return open(pass, parts);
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
