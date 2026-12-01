import { stemIndex, uniqueOther } from "../shared/stem-index.js";

/** The COBOL files the plugin claims (its manifest's extensions): the only ones indexed. */
const COBOL_FILE = /\.(?:cpy|cbl|cob|dcl)$/i;
/** Extensions a `COPY` operand may spell after the stem; `.copy` is only ever a spelling (no file of it is claimed). */
const COPYBOOK_EXTENSION = /\.(?:cpy|cbl|cob|dcl|copy)$/i;

/**
 * The file a `COPY` names: the one COBOL file whose stem is the name, in any case (`COPY KIT.` and `COPY 'KIT.CPY'.`
 * are `kit.cpy` and `KIT.CPY`). A name two files answer to, or none, is no file — the copybook of another
 * environment is not guessed. A path (`COPY 'copy/KIT.CPY'`) is read by its last segment.
 */
export function resolveCopybook(importingFile: string, source: string, files: ReadonlySet<string>): string | null {
  const name = source.replace(/\\/g, "/").split("/").pop()!.replace(COPYBOOK_EXTENSION, "").toUpperCase();
  if (!name) return null;
  return uniqueOther(stemIndex(files, COBOL_FILE).get(name), importingFile);
}
