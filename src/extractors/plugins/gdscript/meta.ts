import type { LanguagePluginMeta } from "../../../types/language-plugin.js";
import { COMMON_PRIMITIVES } from "../../shared/builtin-types.js";
import { gdscriptSpec } from "./index.js";
import { gdscriptManifest } from "./manifest.js";

export const gdscriptMeta: LanguagePluginMeta = {
  ...gdscriptManifest,
  regexSpec: gdscriptSpec,
  builtinTypes: new Set([...COMMON_PRIMITIVES, "int", "float", "bool", "String", "Array", "Dictionary", "Variant", "Vector2", "Vector3", "Color", "Node", "Object", "Reference", "Resource", "void"]),
  complexity: {
    branchNodes: new Set(["if", "elif", "match", "for", "while"]),
    logicalOps: new Set(["and", "or", "&&", "||"]),
  },
};
