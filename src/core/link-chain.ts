import { resolveProjectDispatch } from "../extractors/dispatch/index.js";
import { applyPatches } from "./analysis-patches.js";
import { engineOf, runUnit } from "./engine-switch.js";
import type { ChainInput, ChainOutput, LinkerAnswers, LinkerWatch } from "./linker-boundary.js";
import { linkWithModule, requireLinkerModule } from "./linker-module.js";
import { dropUncalledRegistrarRoutes } from "./route-liveness.js";
import { messageOf } from "./seam-recorder.js";
import { dedupSymbolLinks, dedupSymbolLinksAppend } from "./symbol-dedup.js";
import { linkProject } from "./symbol-linker.js";
import { withProjectTestDirectories } from "./test-file-detector.js";

/**
 * The symbol links of a project as the rest of the analysis reads them, from the facts of its files: the linker, then the
 * links it does not make itself. One function with data in and data out, so an implementation in Rust can take the whole
 * of it over in one call: what the linker knows and data cannot say (`LinkerAnswers`) is asked for inside, and which
 * folders hold test code every step takes from `input`, whatever the process has declared.
 *
 * It writes into `analyses`: what the linker found out about their records, and routes nothing reaches are gone. A
 * repeated link is folded into its first one, those of `pendingLinks` as well.
 *
 * It is the unit `linker` of engine-switch.ts: `CLARIFYDOC_ENGINE` makes the module in Rust link (linker-module.ts), or
 * both. Where the module fails, `warn` gets one line and TypeScript links; where the two are compared, that is a
 * difference. A `watch` looks at the steps of the TypeScript, so a run with one is linked by TypeScript alone, whatever
 * the variable says.
 */
export function linkChain(input: ChainInput, watch?: LinkerWatch, warn: (message: string) => void = console.warn): ChainOutput {
  const ts = (own: ChainInput): ChainOutput => withProjectTestDirectories(own.testDirectories, () => linkSteps(own, watch));
  if (watch) return ts(input);
  const engine = engineOf("linker");
  if (engine !== "ts") requireLinkerModule();
  const rust = (own: ChainInput): ChainOutput => {
    try {
      return linkWithModule(own);
    } catch (error) {
      if (engine === "both") throw error;
      warn(`The linker in Rust failed, so TypeScript links this project: ${messageOf(error)}`);
      return ts(own);
    }
  };
  return runUnit("linker", input, { ts, rust });
}

function linkSteps(input: ChainInput, watch?: LinkerWatch): ChainOutput {
  const { analyses, pendingLinks } = input;
  const linkerAnswers: LinkerAnswers = {};
  const { links: rows, patches, ...rest } = linkProject(input, linkerAnswers, watch);
  applyPatches(analyses, patches);
  let links = dedupSymbolLinks(rows);
  if (pendingLinks.length > 0) links = dedupSymbolLinksAppend(links, pendingLinks);
  watch?.chain?.("14-merged", links);

  // Routes declared or mounted in a named function nothing in the scan calls
  // (no link, no call name, not an entry). Plugins may keep a library export
  // or an app factory another process invokes. Dropped `route:` links go too.
  const liveness = dropUncalledRegistrarRoutes(analyses, links);
  links = liveness.symbolLinks;
  watch?.chain?.("15-live", links, { droppedRoutes: liveness.dropped });

  // Resolve dispatch indirection (mediator / command-bus) the generic linker
  // can't see: a controller's `Send(new XQuery())` has no call edge to the
  // handler's Handle method. Language plugins contribute these links; core stays
  // framework-agnostic. Added before LSP + graph enrichment so they flow into
  // the component/link graphs and any LSP pass treats them as existing links.
  const dispatchLinks = resolveProjectDispatch(analyses, linkerAnswers.lookup);
  watch?.dispatch?.(dispatchLinks);
  if (dispatchLinks.length > 0) links = dedupSymbolLinksAppend(links, dispatchLinks);
  watch?.chain?.("16-dispatch", links);
  return { ...rest, links, droppedRoutes: liveness.dropped.length, dispatchLinks: dispatchLinks.length };
}
