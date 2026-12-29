import type { ComponentLaunch, FileAnalysis, ForeignBindingRule, LinkInfo, LinkProximity, SymbolLink } from "../types/analysis.js";
import { ownValue } from "../extractors/shared/own-value.js";
import { buildComponentLaunches, buildFormLaunches } from "./component-launches.js";
import { addFileEdges, embeddedFiles } from "./embedded-file-edges.js";
import { agreeBetween, engineOf, runUnit } from "./engine-switch.js";
import { foreignBindingLinks, withForeignBindingLinks } from "./foreign-bindings.js";
import { enrichGraphFromSymbolLinks, enrichLinkGraphFromComponentGraph } from "./graph-enrichment.js";
import { enrichGraphFromInheritance } from "./inheritance-edges.js";
import type { LinkerSession } from "./linker-module.js";
import { SYMBOL_LINK_SHAPE } from "./linker-shapes.js";
import { inOrdinalOrder } from "./ordinal.js";
import { dropNameCollisionReferences } from "./symbol-dedup.js";

/** What the steps read, and what they tell while they run. */
export interface EdgesFromLinks {
  analyses: FileAnalysis[];
  links: SymbolLink[];
  /** What the linker in Rust left. It is closed at the end, whatever the end is. */
  session?: LinkerSession | undefined;
  /** The generated bridges of the project, as their configuration states them. */
  rules: () => ForeignBindingRule[];
  classes: Parameters<typeof enrichGraphFromInheritance>[2];
  /** Both graphs get their new edges in place. */
  componentGraph: Record<string, string[]>;
  linkGraph: LinkInfo[];
  onDisk: (file: string) => Promise<boolean>;
  /** Makes other links of those that are there, the bridges included (LSP). The session does not hold them, so TypeScript goes on. */
  enhanced?: (links: SymbolLink[]) => Promise<SymbolLink[]>;
  /** The calls through generated bindings are linked, so many of them. */
  bridged: (count: number) => void;
  /** The links are final, and the graphs come next. */
  joining: () => void;
  /** Rust is asked for and there is no session it can run on. */
  inTypeScript: (why: string) => void;
  warn: (message: string) => void;
}

/** What the later steps read, beside the new edges in the two graphs. */
export interface EdgesJoined {
  /** The final links: those that stay are the same objects. */
  links: SymbolLink[];
  /** The graph of the components before the links joined it: what each file imports. */
  importsOnly: Record<string, string[]>;
  launches: ComponentLaunch[];
}

/** The input of the unit `edges`. The analyses, the links and the class index are no part of it: the session holds its own. */
interface JoinInput {
  rules: ForeignBindingRule[];
  componentGraph: Record<string, string[]>;
  linkGraph: LinkInfo[];
  embedded: Array<[file: string, embedded: string]>;
}

/** Its output, beside the edges in the two graphs. */
export interface JoinedEdges {
  links: SymbolLink[];
  /** How many of them are calls through generated bindings. */
  bridges: number;
  launches: ComponentLaunch[];
}

/**
 * What the final symbol links say to the graphs, behind the linker: the calls through generated bindings join them, the
 * links that only a shared name makes go, and the graph of the components gets the edges of the links, of the supertypes
 * and of the embedded files. The graph of the links gets those of them that it lacks, and what opens a component or a form
 * is read off the links.
 *
 * It is the unit `edges` of engine-switch.ts. The one in Rust runs on the session of the linker; without one TypeScript
 * does the work, and `inTypeScript` is told. The same holds where the analyses are not in path order, as with an API description
 * from outside the project behind them: the session has them in that order, and the first or the last of several files
 * decides in many of its tables. Nothing between the linker and this function may change the analyses or
 * the links, which is checked under `both`. The disk is asked before the unit runs.
 */
export async function edgesFromLinks(input: EdgesFromLinks): Promise<EdgesJoined> {
  const { analyses, componentGraph, linkGraph, enhanced } = input;
  const sorted = inOrdinalOrder(analyses, (a) => a.filePath) === analyses;
  const session = enhanced || !sorted ? undefined : input.session;
  // Without a use for the session its memory goes before the servers start.
  if (!session) input.session?.close();
  try {
    const rules = input.rules();
    const importsOnly = Object.fromEntries(Object.entries(componentGraph).map(([file, deps]) => [file, [...deps]]));
    const embedded = await embeddedFiles(analyses, input.onDisk);
    const given: JoinInput = { rules, componentGraph, linkGraph, embedded };

    if (session) {
      if (engineOf("edges") === "both") checkSession(session, input);
      const ts = (own: JoinInput): JoinedEdges => {
        const { links, bridges } = withBridges(input, own.rules);
        return { ...joined(input, links, own), bridges };
      };
      const rust = (own: JoinInput): JoinedEdges => joinedOn(session, own);
      const { links, bridges, launches } = runUnit("edges", given, { ts, rust }, (why) => input.warn(`The edges of the links in Rust failed, so TypeScript works them out: ${why}`));
      input.bridged(bridges);
      input.joining();
      return { links, importsOnly, launches };
    }

    if (engineOf("edges") !== "ts") input.inTypeScript(enhanced ? "LSP may change the links" : sorted ? "the linker left no session" : "the files are not in the order of their paths");
    const { links, bridges } = withBridges(input, rules);
    input.bridged(bridges);
    const final = enhanced ? await enhanced(links) : links;
    input.joining();
    return { ...joined(input, final, given), importsOnly };
  } finally {
    session?.close();
  }
}

/** The two implementations start from what their own linker left. */
function checkSession(session: LinkerSession, { analyses, links }: EdgesFromLinks): void {
  const where = 'unit "edges"';
  agreeBetween(where, "the analyses it starts from", analyses, session.analyses);
  agreeBetween(where, "the links it starts from", links, session.links, { kind: "array", items: SYMBOL_LINK_SHAPE });
}

function withBridges({ analyses, links }: EdgesFromLinks, rules: readonly ForeignBindingRule[]): { links: SymbolLink[]; bridges: number } {
  const bridges = foreignBindingLinks(analyses, rules);
  return { links: withForeignBindingLinks(links, bridges), bridges: bridges.length };
}

function joined({ analyses, classes }: EdgesFromLinks, known: SymbolLink[], { componentGraph, linkGraph, embedded }: JoinInput): Omit<JoinedEdges, "bridges"> {
  // Three services that each define `RefereesController.Ping` do not use one another: such links would close cycles.
  const links = dropNameCollisionReferences(known, analyses);
  // What import resolution missed: packages of Java, absolute imports of Python, usings of C#.
  enrichGraphFromSymbolLinks(componentGraph, links);
  // What no import names (one namespace or package), so an interface's dependents include its implementations.
  enrichGraphFromInheritance(componentGraph, analyses, classes);
  addFileEdges(componentGraph, embedded);
  // What `buildLinkGraph` missed: a package import of Go names a folder.
  enrichLinkGraphFromComponentGraph(linkGraph, componentGraph);
  // Delphi navigates by constructing a form's class and imports nothing for it: those come from the registry of the forms.
  return { links, launches: [...buildComponentLaunches(links), ...buildFormLaunches(analyses, links)] };
}

/** The lists that the pass gives (`edges` in `native/linker/src/edges.rs`). An empty one is left out. */
interface EdgeParts {
  gone?: number[];
  bridge?: SymbolLink[];
  edges?: Array<[source: number, targets: number[]]>;
  linkPairs?: Array<[source: number, target: number]>;
  launches?: ComponentLaunch[];
}

/** The same on the session of the linker. The graphs change once the whole output is here. */
function joinedOn(session: LinkerSession, { rules, componentGraph, linkGraph, embedded }: JoinInput): JoinedEdges {
  // A path goes over as its number: that of a file of the session, and behind those the others that the graphs name.
  const paths = session.analyses.map((a) => a.filePath);
  const files = paths.length;
  const numbers = new Map(paths.map((path, number) => [path, number]));
  const number = (path: string): number => {
    const known = numbers.get(path);
    if (known !== undefined) return known;
    numbers.set(path, paths.length);
    return paths.push(path) - 1;
  };
  const rows = Object.entries(componentGraph).map(([source, targets]) => [number(source), targets.map(number)]);
  const pairs = linkGraph.map(({ source, target }) => [number(source), number(target)]);
  const builtIn = embedded.map((pair) => pair.map(number));
  const parts: EdgeParts = session.run("edges", [paths.slice(files), rows, pairs, builtIn, rules]);

  for (const [source, targets] of parts.edges ?? []) {
    const file = paths[source]!;
    const deps = ownValue(componentGraph, file) ?? (componentGraph[file] = []);
    for (const target of targets) deps.push(paths[target]!);
  }
  for (const [source, target] of parts.linkPairs ?? []) {
    linkGraph.push({ source: paths[source]!, target: paths[target]!, proximity: 3 as LinkProximity, reason: "import dependency", calls: [] });
  }
  const gone = new Set(parts.gone);
  const bridges = parts.bridge ?? [];
  return { links: [...session.links.filter((_, at) => !gone.has(at)), ...bridges], bridges: bridges.length, launches: parts.launches ?? [] };
}
