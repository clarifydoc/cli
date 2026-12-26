import type { FileAnalysis, HandedNeed, SubProject, SymbolLink } from "../types/analysis.js";
import type { AnalysisPatch } from "./analysis-patches.js";
import type { LibraryTypeNames } from "./library-type-names.js";
import type { MemberLookup } from "./member-lookup.js";
import type { PackageNames } from "./outside-packages.js";
import type { AttributeWriteSite } from "./symbol-linker.js";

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

/** What looks on while the linker works: a recording (linker-recording.ts), a timer, or a run held against a recorded one. It changes nothing; what it throws ends the run. */
export interface LinkerWatch {
  /** The run is over. */
  output?(output: LinkerOutput): void;
}
