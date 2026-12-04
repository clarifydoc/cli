import type { LanguagePluginManifest } from "../../../types/language-plugin.js";
import { HASH_DOCS } from "../../shared/doc-comment-specs.js";

/**
 * Static tier of this plugin — the cheap pure data the registry aggregates EAGERLY. The heavy body (meta.ts and
 * everything it imports) is loaded lazily; this module must stay a leaf: types only.
 */
export const robotManifest: LanguagePluginManifest = {
  docComments: HASH_DOCS,
  language: "robot",
  family: "robot",
  parsing: "regex",
  extensions: [".robot", ".resource"],
  // Every Robot file is test code: suites run, resources hold the keywords they share.
  testFilePatterns: [/\.(?:robot|resource)$/],
  // A keyword of an imported resource or library is called by its bare name, as a Robot suite does.
  importsShareScope: true,
  caseInsensitiveNames: true,
  // A test is run by Robot, never called: a keyword of the same title must not resolve to it.
  testCasesAreNoLinkTarget: true,
};
