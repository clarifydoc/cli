import type { LanguagePluginMeta } from "../../../types/language-plugin.js";
import { splitLines } from "../../shared/source-lines.js";
import { jclSpec } from "./index.js";
import { jclManifest } from "./manifest.js";
import { normalizeJcl } from "./source.js";

/** A line that opens a statement: `//` then a name, a blank or an operation (not the `//*` comment). */
const STATEMENT = /^\/\/(?!\*)\S*[ \t]+[A-Za-z]/m;

export const jclMeta: LanguagePluginMeta = {
  ...jclManifest,
  regexSpec: jclSpec,
  // Statements are joined and in-stream data is dropped (see source.ts). A `.prc` that holds no `//` statement (a
  // stored procedure of a database, a palm resource) is no JCL and is refused.
  preprocess(rawSource) {
    if (!STATEMENT.test(rawSource)) return { skip: "not JCL" };
    return { sourceText: normalizeJcl(splitLines(rawSource)).join("\n"), language: "jcl" };
  },
};
