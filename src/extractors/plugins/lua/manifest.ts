import type { LanguagePluginManifest } from "../../../types/language-plugin.js";
import { luarocksPackageManager } from "./package-manifests.js";
import { DASH_DOCS } from "../../shared/doc-comment-specs.js";

/**
 * Static tier of this plugin — the cheap pure data the registry aggregates
 * EAGERLY (extensions, grammar location, framework rules, …). The heavy
 * body (meta.ts and everything it imports) is loaded lazily per language;
 * this module must stay a leaf: types, frameworks.ts and package-manifests.ts only.
 */
export const luaManifest: LanguagePluginManifest = {
  docComments: DASH_DOCS,
  memberJoints: [".", ":"],
  language: "lua",
  family: "lua",
  packageManagers: [luarocksPackageManager],
  packageEcosystems: ["luarocks"],
  parsing: "regex",
  extensions: [".lua", ".luau"],
  // busted: `matcher_spec.lua` beside `matcher.lua` as well as under `spec/`.
  testFilePatterns: [/_spec\.luau?$/],
};
