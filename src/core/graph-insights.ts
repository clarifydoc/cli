import type { BlastRadiusInfo, FileReference, LinkInfo, SymbolLink } from "../types/analysis.js";
import { analyzeBlastRadius } from "./blast-radius.js";
import { detectCommunities, groupCommunities, type CommunityResult } from "./community-detector.js";
import { runUnit } from "./engine-switch.js";
import { insightsWithModule } from "./graph-module.js";
import { withReferenceEdges } from "./infra-references.js";
import { findGodNodes, findSurprisingConnections, suggestQuestions, type GodNode, type SuggestedQuestion, type SurprisingConnection } from "./topology-analyzer.js";

/** What the insights are read from: plain data, none of which is changed. */
export interface GraphInput {
  /** Every analyzed file, each once, in the order of the analyses. */
  files: readonly { path: string; lineCount?: number | undefined }[];
  linkGraph: LinkInfo[];
  componentGraph: Record<string, string[]>;
  fileReferences?: Record<string, readonly FileReference[]> | undefined;
  symbolLinks: SymbolLink[];
}

/** What the graphs of a project say of its files. */
export interface GraphInsights extends CommunityResult {
  /** Community id → group id (`groupCommunities`). */
  communityGroups: Record<string, string>;
  godNodes: GodNode[];
  surprisingConnections: SurprisingConnection[];
  suggestedQuestions: SuggestedQuestion[];
  blastRadius: BlastRadiusInfo[];
}

/** How many of each the insights name. */
export const INSIGHT_LIMITS = { godNodes: 10, surprisingConnections: 5, suggestedQuestions: 7 };

/** What is said when each of the steps begins. */
const STEPS = ["Detecting communities...", "Computing topology insights...", "Computing blast radius and health score..."] as const;

/** Says that a step begins, by its number. */
export type StepBegins = (step: 0 | 1 | 2) => void;

/**
 * The communities, the topology insights and the blast radius of a project, from its two graphs and its links.
 *
 * It is the unit `graph` of engine-switch.ts: `CLARIFYDOC_ENGINE` makes the module in Rust work them out
 * (graph-module.ts), or both. Where the module fails, `warn` gets one line and TypeScript does it. `status` hears of
 * each step once, whoever takes it.
 */
export function graphInsights(input: GraphInput, status: (message: string) => void = () => {}, warn: (message: string) => void = console.warn): GraphInsights {
  let said = 0;
  const begins: StepBegins = (step) => {
    for (; said <= step; said++) status(STEPS[said]!);
  };
  return runUnit(
    "graph",
    input,
    { ts: (own) => insightSteps(own, begins), rust: (own) => insightsWithModule(own, begins) },
    (why) => warn(`The graph insights in Rust failed, so TypeScript works them out for this project: ${why}`),
  );
}

/** The steps in TypeScript. */
export function insightSteps({ files, linkGraph, componentGraph, fileReferences, symbolLinks }: GraphInput, begins: StepBegins): GraphInsights {
  begins(0);
  const fileList = files.map((file) => file.path);
  const { communities, cohesion } = detectCommunities(linkGraph, fileList);
  const communityGroups = groupCommunities(linkGraph, communities);

  begins(1);
  const godNodes = findGodNodes(componentGraph, fileList, INSIGHT_LIMITS.godNodes);
  const surprisingConnections = findSurprisingConnections(linkGraph, communities, componentGraph, INSIGHT_LIMITS.surprisingConnections);
  const suggestedQuestions = suggestQuestions(linkGraph, communities, cohesion, componentGraph, fileList, INSIGHT_LIMITS.suggestedQuestions);

  begins(2);
  const lineCounts = new Map<string, number>();
  for (const { path, lineCount } of files) if (lineCount !== undefined) lineCounts.set(path, lineCount);
  const blastRadius = analyzeBlastRadius(withReferenceEdges(componentGraph, fileReferences), symbolLinks, files.length, { lineCounts, codeFiles: new Set(fileList) });
  return { communities, cohesion, communityGroups, godNodes, surprisingConnections, suggestedQuestions, blastRadius };
}
