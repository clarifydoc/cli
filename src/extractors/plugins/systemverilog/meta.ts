import type { LanguagePluginMeta } from "../../../types/language-plugin.js";
import { COMMON_PRIMITIVES } from "../../shared/builtin-types.js";
import { systemverilogSpec } from "./index.js";
import { systemverilogManifest } from "./manifest.js";

export const systemverilogMeta: LanguagePluginMeta = {
  ...systemverilogManifest,
  regexSpec: systemverilogSpec,
  builtinTypes: new Set([...COMMON_PRIMITIVES, "logic", "bit", "byte", "int", "shortint", "longint", "integer", "reg", "wire", "real", "string", "void", "time"]),
  complexity: {
    branchNodes: new Set(["if", "else if", "case", "casez", "casex", "for", "foreach", "while", "repeat"]),
    logicalOps: new Set(["&&", "||"]),
  },
};
