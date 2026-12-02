import type { LanguagePluginMeta } from "../../../types/language-plugin.js";
import { COMMON_PRIMITIVES } from "../../shared/builtin-types.js";
import { elmSpec } from "./index.js";
import { elmManifest } from "./manifest.js";

export const elmMeta: LanguagePluginMeta = {
  ...elmManifest,
  regexSpec: elmSpec,
  builtinTypes: new Set([
    ...COMMON_PRIMITIVES, "Int", "Float", "Bool", "String", "Char", "List", "Maybe", "Result", "Dict", "Set", "Array", "Cmd", "Sub",
    "Html", "Msg", "Never", "Order", "Task", "Program", "Value", "Decoder",
  ]),
  complexity: {
    branchNodes: new Set(["if", "case"]),
    logicalOps: new Set(["&&", "||"]),
  },
};
