import type { LanguagePluginMeta } from "../../../types/language-plugin.js";
import { COMMON_PRIMITIVES } from "../../shared/builtin-types.js";
import { nixSpec } from "./index.js";
import { nixManifest } from "./manifest.js";

export const nixMeta: LanguagePluginMeta = {
  ...nixManifest,
  regexSpec: nixSpec,
  builtinTypes: new Set([...COMMON_PRIMITIVES]),
  complexity: {
    branchNodes: new Set(["if", "assert"]),
    logicalOps: new Set(["&&", "||"]),
  },
};
