import type { LanguagePluginManifest } from "../../../types/language-plugin.js";
import { HASH_DOCS } from "../../shared/doc-comment-specs.js";
import { resolveGdscriptImport } from "./resolve.js";

/**
 * Static tier of this plugin — the cheap pure data the registry aggregates EAGERLY. The heavy body (meta.ts and
 * everything it imports) is loaded lazily; this module must stay a leaf: types and resolve.ts only.
 */
export const gdscriptManifest: LanguagePluginManifest = {
  docComments: HASH_DOCS,
  language: "gdscript",
  family: "gdscript",
  parsing: "regex",
  extensions: [".gd"],
  // A Godot project's root is the folder of its `project.godot`; `res://` paths start there.
  projectMarkers: [{ pattern: "**/project.godot", kind: "godot", priority: 175 }],
  resolveImportByFiles: resolveGdscriptImport,
  testFilePatterns: [/(?:^|\/)(?:tests?|addons\/gut)\//, /(?:^|\/)test_[^/]*\.gd$/, /_test\.gd$/],
};
