import type { CallInfo, FileAnalysis, HandedNeed, SubProject, SymbolLink } from "../types/analysis.js";
import type { AnalysisPatch } from "./analysis-patches.js";
import type { LibraryTypeNames } from "./library-type-names.js";
import type { MemberLookup } from "./member-lookup.js";
import type { PackageNames } from "./outside-packages.js";
import type { AnonymousInstances, AttributeWriteSite } from "./symbol-linker.js";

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

/**
 * What looks on while the linker works: a recording (linker-recording.ts), a timer, or a run held against a recorded one.
 * What it throws ends the run.
 */
export interface LinkerWatch {
  /** The indexes are built, no call is resolved yet. */
  ready?(state: LinkerState): void;
  /** A step is over. Later steps change the links and the list in place. */
  list?(step: LinkStep, links: SymbolLink[], state: LinkerState, results?: StepResults): void;
  /** How long the list is once this function has done its part of a step. */
  within?(part: string, length: number): void;
  /** The run is over. */
  output?(output: LinkerOutput): void;
}
