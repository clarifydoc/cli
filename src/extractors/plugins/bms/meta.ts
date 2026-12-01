import type { LanguagePluginMeta } from "../../../types/language-plugin.js";
import { splitLines } from "../../shared/source-lines.js";
import { bmsSpec } from "./index.js";
import { bmsManifest } from "./manifest.js";
import { normalizeBms } from "./source.js";

export const bmsMeta: LanguagePluginMeta = {
  ...bmsManifest,
  regexSpec: bmsSpec,
  // Comments are gone and a continued statement is on its first line (see source.ts), every line keeping its number.
  preprocess(rawSource) {
    return { sourceText: normalizeBms(splitLines(rawSource)).join("\n"), language: "bms" };
  },
};
