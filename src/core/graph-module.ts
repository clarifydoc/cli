import type { BlastRadiusInfo, Confidence } from "../types/analysis.js";
import type { GraphInput, GraphInsights, StepBegins } from "./graph-insights.js";
import { openLinker } from "./linker-module.js";
import type { SuggestedQuestion } from "./topology-analyzer.js";

/** The parts of the input (`GraphPart` in `native/linker/src/graph.rs`). */
const PARTS = { names: 0, texts: 1, lines: 2, fileLinks: 3, imports: 4, references: 5, symbolUses: 6 };
/** The numbers of the confidences (`CONFIDENCE` there). */
const CONFIDENCE = { EXTRACTED: 1, INFERRED: 2, AMBIGUOUS: 3 } as const satisfies Record<Confidence, number>;

/** What the module gives of each step: its lists by name. A file is its number, and so is a symbol and a link between files. */
interface CommunityParts {
  communities: Array<[files: number[], cohesion: number]>;
  groups: number[];
}
interface TopologyParts {
  godNodes: Array<[file: number, degree: number]>;
  surprises: Array<[link: number, score: number, reason: string]>;
  questions: Array<[kind: SuggestedQuestion["type"], question: string, why: string]>;
}
interface BlastParts {
  blastRadius: Array<
    [
      file: number,
      direct: number,
      transitive: number,
      impact: number,
      centrality: number,
      level: BlastRadiusInfo["level"],
      affected: number[],
      further: number[],
      dependsOn: number[],
      /** The symbol, how often it is used, and then a file and a line for each caller. */
      symbols: Array<[symbol: number, usedBy: number, ...callers: number[]]>,
      risk: BlastRadiusInfo["changeRisk"],
      depth: number,
      infra: boolean,
      burdenFiles: number,
      burdenLines: number | null,
      burdenTokens: number | null,
    ]
  >;
}

/** Gives each text a number, in the order in which they come. */
class Numbered {
  readonly texts: string[] = [];
  readonly #numbers = new Map<string, number>();

  of(text: string): number {
    let number = this.#numbers.get(text);
    if (number === undefined) {
      number = this.texts.push(text) - 1;
      this.#numbers.set(text, number);
    }
    return number;
  }
}

/** Does what `insightSteps` does, with the module of the linker. Nothing of the input is changed. */
export function insightsWithModule({ files, linkGraph, componentGraph, fileReferences, symbolLinks }: GraphInput, begins: StepBegins): GraphInsights {
  begins(0);
  const { exports: x, linker, calls } = openLinker();
  const taken = (part: number) => (ptr: number, length: number) => x.take_graph(linker, part, ptr, length);
  const [names, texts] = [new Numbered(), new Numbered()];

  // The analyzed files come first, so a number says whether a file is one of them.
  for (const { path } of files) names.of(path);
  if (names.texts.length !== files.length) throw new Error("a file is there twice");
  calls.handNumbers((add) => files.forEach(({ lineCount }) => add(lineCount ?? -1)), taken(PARTS.lines));
  calls.handNumbers((add) => {
    for (const { source, target, proximity, confidence, reason } of linkGraph) {
      add(names.of(source));
      add(names.of(target));
      add(proximity);
      add(confidence === undefined ? 0 : CONFIDENCE[confidence]);
      add(texts.of(reason));
    }
  }, taken(PARTS.fileLinks));
  calls.handNumbers((add) => {
    for (const [source, targets] of Object.entries(componentGraph)) {
      add(names.of(source));
      add(targets.length);
      for (const target of targets) add(names.of(target));
    }
  }, taken(PARTS.imports));
  calls.handNumbers((add) => {
    for (const [source, references] of Object.entries(fileReferences ?? {})) {
      add(names.of(source));
      add(references.length);
      for (const { to, resolved, construct } of references) {
        add(names.of(to));
        add((resolved ? 1 : 0) + (construct === "prerequisite" ? 2 : 0));
      }
    }
  }, taken(PARTS.references));
  calls.handNumbers((add) => {
    for (const { sourceFile, sourceLine, targetFile, targetSymbol, navigational } of symbolLinks) {
      if (sourceFile === targetFile) continue;
      add(names.of(sourceFile));
      add(sourceLine);
      add(names.of(targetFile));
      add(texts.of(targetSymbol));
      add(navigational ? 1 : 0);
    }
  }, taken(PARTS.symbolUses));
  calls.hand(names.texts, taken(PARTS.names));
  calls.hand(texts.texts, taken(PARTS.texts));

  const step = <T>(number: 0 | 1 | 2): T => {
    calls.ask(() => x.graph_step(linker, number));
    return calls.lists(() => x.next_piece(linker)) as T;
  };
  const path = (file: number): string => names.texts[file]!;
  const paths = (list: number[]): string[] => list.map(path);

  const found = step<CommunityParts>(0);
  begins(1);
  const topology = step<TopologyParts>(1);
  begins(2);
  const { blastRadius } = step<BlastParts>(2);
  return {
    communities: Object.fromEntries(found.communities.map(([members], id) => [id, paths(members)])),
    cohesion: Object.fromEntries(found.communities.map(([, cohesion], id) => [id, cohesion])),
    communityGroups: Object.fromEntries(found.groups.map((group, id) => [id, String(group)])),
    godNodes: topology.godNodes.map(([file, degree]) => ({ file: path(file), degree })),
    surprisingConnections: topology.surprises.map(([link, score, why]) => {
      const { source, target, confidence, reason: relation } = linkGraph[link]!;
      return { source, target, confidence, relation, score, reason: why };
    }),
    suggestedQuestions: topology.questions.map(([type, question, why]) => ({ type, question, why })),
    blastRadius: blastRadius.map(
      ([file, direct, transitive, impact, centrality, level, affected, further, dependsOn, symbols, changeRisk, maxDepth, infra, burdenFiles, lines, tokens]) => ({
        filePath: path(file),
        directDependents: direct,
        transitiveDependents: transitive,
        impactScore: impact,
        centrality,
        level,
        affectedFiles: paths(affected),
        transitiveFiles: paths(further),
        dependsOn: paths(dependsOn),
        exportedSymbols: symbols.map(([symbol, usedByCount, ...callers]) => ({
          name: texts.texts[symbol]!,
          usedByCount,
          callers: Array.from({ length: callers.length / 2 }, (_, at) => ({ file: path(callers[at * 2]!), line: callers[at * 2 + 1]! })),
        })),
        changeRisk,
        maxDepth,
        ...(infra ? { kind: "infra" as const } : {}),
        contextBurden: { files: burdenFiles, lines, estimatedTokens: tokens },
      }),
    ),
  };
}
