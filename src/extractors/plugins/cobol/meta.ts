import type { LanguagePluginMeta } from "../../../types/language-plugin.js";
import { splitLines } from "../../shared/source-lines.js";
import { cobolSpec } from "./index.js";
import { CobolTableEntities } from "./entities.js";
import { cobolManifest } from "./manifest.js";
import { normalizeCobol } from "./source.js";

/** Names COBOL gives its data: the picture clauses and usages a type could be read from. */
const COBOL_BUILTINS: ReadonlySet<string> = new Set<string>([
  "PIC", "PICTURE", "COMP", "COMP-1", "COMP-2", "COMP-3", "COMP-4", "COMP-5", "BINARY", "PACKED-DECIMAL", "DISPLAY", "INDEX",
  "POINTER", "FILLER",
]);

export const cobolMeta: LanguagePluginMeta = {
  ...cobolManifest,
  regexSpec: cobolSpec,
  // A DCLGEN member's table is the data model's only when no schema script states it (entities.ts).
  entities: new CobolTableEntities(),
  builtinTypes: COBOL_BUILTINS,
  // Columns 1–6, the indicator, columns 73–80 and the comments are gone; continuation lines are joined onto their
  // statement (see source.ts). A `.cbl` that is no COBOL (a reading list in XML) is refused.
  preprocess(rawSource) {
    if (/^\s*<(?:\?xml|!--|[A-Za-z])/.test(rawSource.slice(0, 200))) return { skip: "not COBOL source" };
    return { sourceText: normalizeCobol(splitLines(rawSource)).join("\n"), language: "cobol" };
  },
};
