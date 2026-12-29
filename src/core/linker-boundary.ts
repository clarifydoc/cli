import type { CallInfo, FileAnalysis, HandedNeed, RouteInfo, SubProject, SymbolLink } from "../types/analysis.js";
import type { PackageKey } from "../types/plugin-facts.js";
import type { AnalysisPatch } from "./analysis-patches.js";
import type { LibraryTypeNames } from "./library-type-names.js";
import type { MemberLookup } from "./member-lookup.js";
import type { PackageNames } from "./outside-packages.js";
import type { AnonymousInstances, AttributeWriteSite, LinkContext } from "./symbol-linker.js";

/** What one run of the symbol linker (`linkProject`) reads. */
export interface LinkerInput {
  /** In any order: the linker takes them in path order. It changes none of them. */
  analyses: readonly FileAnalysis[];
  subProjects?: readonly SubProject[];
  /** What else the output shall hold: nothing is worked out that nobody reads. */
  wants?: { attributeWrites?: boolean; libraryTypes?: boolean };
  /** The folders a manifest makes test code (`ProjectAnalysis.testDirectories`): what is declared otherwise (`setProjectTestDirectories`) counts for nothing. */
  testDirectories: readonly string[];
  /** What tells an import of another package (`outsidePackageImports`); where absent no import is taken for one. */
  packages?: PackageNames;
  /** The key of each package `subProjects` and `packages` name (`packageKeysOf`): one that is missing where it is asked for ends the run. */
  packageKeys: readonly PackageKey[];
  /** The order the per-file loop takes the files in, as positions in path order: the links are the same in every order. */
  loopOrder?: readonly number[];
}

/** What one run of the symbol linker gives back, all of it data. */
export interface LinkerOutput {
  links: SymbolLink[];
  /** Who hands over the functions called through a parameter: what `SymbolLink.handed` numbers. */
  needs: HandedNeed[];
  /** What the linker found out about records of its input; the caller writes them there (`applyPatches`) for the passes after it. */
  patches: AnalysisPatch[];
  /** Each attribute assignment no method serves, with the class its receiver is typed as (`recordAttributeWrite`), where `wants` names them. */
  attributeWrites?: AttributeWriteSite[];
  /** The type names that are a library's, for the class graph and the type blast, where `wants` names them. */
  libraryTypes?: LibraryTypeNames;
}

/** What the linker and the steps after it (`linkChain`) read. */
export interface ChainInput extends LinkerInput {
  /** In path order: the dispatch links come in the order of the files. The steps after the linker write in them. */
  analyses: FileAnalysis[];
  /** Links the passes before the linker found, that it cannot see. A repeat is folded into its first link: they are written into too. */
  pendingLinks: readonly SymbolLink[];
}

/** What they give back; the patches are in the analyses. */
export interface ChainOutput extends Omit<LinkerOutput, "patches"> {
  /** How many routes nothing reaches were taken out of the analyses. */
  droppedRoutes: number;
  /** How many links the dispatch resolvers found. */
  dispatchLinks: number;
}

/** The one live thing a run leaves, beside its output. */
export interface LinkerAnswers {
  /** For the dispatch resolvers, which run next. It holds the linker's indexes: dropped once they are done. */
  lookup?: MemberLookup;
}

/** The steps of a run a list of links stands after, in the order they are taken. */
export type LinkStep =
  | "03-loop" | "04-extra" | "05-reactive" | "06-handlers" | "07-parameters" | "08-fanouts"
  | "09-values" | "10-appended" | "11-references" | "12-overloads" | "13-rows";

/** What the steps of a run share beside the list of links (fields of the linker's context): the live objects, no copies. */
export interface LinkerState {
  /** In path order, with the patches of the run in them. */
  readonly analyses: readonly FileAnalysis[];
  /** The call each link was made for. */
  readonly callOf: WeakMap<SymbolLink, CallInfo>;
  /** The calls told which of two same-named classes they mean. */
  settledTwins?: Set<string>;
  readonly attributeWrites?: readonly AttributeWriteSite[];
}

/** What one step hands the ones after it, live like the rest. */
export interface StepResults {
  /** Of step 08, whose list is the links from an interface's methods: those from an abstract class's. Both join the list at step 10. */
  overrides?: SymbolLink[];
  /** Of step 08. */
  instances?: AnonymousInstances;
  /** Of step 12: the links of overloaded methods. */
  overloaded?: Set<SymbolLink>;
}

/** The steps after the linker, numbered on. */
export type ChainStep = "14-merged" | "15-live" | "16-dispatch";

/** What a step after the linker did, beside the list. */
export interface ChainResults {
  /** Of step 15: the routes it took out, records of the input. */
  droppedRoutes?: RouteInfo[];
}

/** One call resolved from scratch (`resolveCallToDefinitionBody`), with the calls resolved on its way in it. */
export interface LinkerRun {
  /** Its number, from 0 in the order the runs start: the same for the same input and loop order. */
  n: number;
  file: string;
  symbol: string;
  /** Of the input, or made by the linker: one call of the source can be asked as written, then in another form. */
  call: CallInfo;
  /** The name refers to a callable, it calls none. */
  reference: boolean;
  /** What the run reads of what goes on around it: two fields of the linker's context and the guard keys of the calls being resolved (`resolvingPackageCalls`). */
  tailHead?: string;
  receiverWrittenIn?: string;
  resolving?: string[];
  /** It reads more than that: what is said here is not enough to run it again. */
  unrepeatable: boolean;
  /** How many links it kept beside its own (`LinkContext.extraLinks`). */
  extra: number;
  /** The answer as the run gave it: what asked for the run can still replace or drop it. */
  link: SymbolLink | null;
}

/**
 * What looks on while the linker works: a recording (linker-recording.ts), a timer, or a run held against a recorded one.
 * What it throws ends the run.
 */
export interface LinkerWatch {
  /** The indexes are built, no call is resolved yet. `again` repeats a run of another time from what it says. */
  ready?(context: LinkContext, again: (run: LinkerRun) => Pick<LinkerRun, "link" | "extra">): void;
  /** A run starts. */
  runStarts?(n: number): void;
  /** A run has its answer; one that throws has none. */
  run?(run: LinkerRun): void;
  /** A step is over. Later steps change the links and the list in place. */
  list?(step: LinkStep, links: SymbolLink[], state: LinkerState, results?: StepResults): void;
  /** How long the list is once this function has done its part of a step. */
  within?(part: string, length: number): void;
  /** The linker is done. */
  output?(output: LinkerOutput): void;
  /** The dispatch resolvers have found these links; step 16 joins them to the list, which folds a repeat into its first link. */
  dispatch?(links: readonly SymbolLink[]): void;
  /** A step after the linker is over. */
  chain?(step: ChainStep, links: SymbolLink[], results?: ChainResults): void;
}
