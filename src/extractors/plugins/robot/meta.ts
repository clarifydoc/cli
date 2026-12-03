import type { LanguagePluginMeta } from "../../../types/language-plugin.js";
import { COMMON_PRIMITIVES } from "../../shared/builtin-types.js";
import { robotSpec } from "./index.js";
import { robotManifest } from "./manifest.js";

export const robotMeta: LanguagePluginMeta = {
  ...robotManifest,
  regexSpec: robotSpec,
  builtinTypes: new Set([...COMMON_PRIMITIVES]),
  complexity: {
    branchNodes: new Set(["IF", "ELSE IF", "FOR", "WHILE", "TRY", "EXCEPT"]),
    logicalOps: new Set(["AND", "OR"]),
  },
};
