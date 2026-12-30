import type { LanguagePluginMeta } from "../../../types/language-plugin.js";
import { deriveExportsFromFnClasses } from "../shared/regex-base.js";
import { asmSpec } from "./index.js";
import { asmLinkedNamesPass } from "./linked-names.js";
import { asmManifest } from "./manifest.js";

export const asmMeta: LanguagePluginMeta = {
  ...asmManifest,
  regexSpec: asmSpec,
  projectPasses: [asmLinkedNamesPass],
  preprocess(rawSource) {
    return {
      sourceText: rawSource,
      language: "asm",
      // What a file hands out is stated by its `PUBLIC` lines, which no declaration line shows: read off the finished functions.
      postExtract(analysis) {
        analysis.exports = deriveExportsFromFnClasses(analysis.functions, analysis.classes);
      },
    };
  },
};
