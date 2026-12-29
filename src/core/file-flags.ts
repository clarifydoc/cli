import type { FileAnalysis, Language } from "../types/analysis.js";
import { isGeneratedSource, vendoredLibraryOf } from "./generated-file-detector.js";
import { isMinifiedSource, isVendoredSource } from "./security-scanner.js";

/** What the text as a whole says of a file. The detectors of the project leave such files out. */
export interface FileFlags {
  minified: boolean;
  vendored: boolean;
  /** A library that is one file (the SQLite amalgamation), told by its banner wherever it lies. */
  vendoredLibrary?: string | undefined;
  generated: boolean;
}

export function flagsOf(source: string, language: Language): FileFlags {
  const vendoredLibrary = vendoredLibraryOf(source, language);
  return { minified: isMinifiedSource(source), vendored: vendoredLibrary !== undefined || isVendoredSource(source), vendoredLibrary, generated: isGeneratedSource(source) };
}

/** States the flags that hold. */
export function stampFlags(analysis: FileAnalysis, flags: FileFlags): void {
  if (flags.minified) analysis.minified = true;
  if (flags.vendored) analysis.vendored = true;
  if (flags.vendoredLibrary) analysis.vendoredLibrary = flags.vendoredLibrary;
  if (flags.generated) analysis.generated = true;
}
