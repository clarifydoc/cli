import type { LanguagePluginManifest } from "../../../types/language-plugin.js";
import { HASH_DOCS } from "../../shared/doc-comment-specs.js";

/**
 * Static tier of this plugin — the cheap pure data the registry aggregates
 * EAGERLY. The heavy body (meta.ts and everything it imports) is loaded lazily;
 * this module must stay a leaf: types only.
 */
export const nixManifest: LanguagePluginManifest = {
  docComments: HASH_DOCS,
  language: "nix",
  family: "nix",
  parsing: "regex",
  // No project marker: a `flake.nix` or `default.nix` sits beside the code it packages (the package manifest of the
  // language it builds already roots that project), so a marker here would cut the application in two.
  extensions: [".nix"],
  testFilePatterns: [/(?:^|\/)tests?\//],
};
