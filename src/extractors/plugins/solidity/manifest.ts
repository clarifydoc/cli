import type { LanguagePluginManifest } from "../../../types/language-plugin.js";
import { C_STYLE_DOCS } from "../../shared/doc-comment-specs.js";

/**
 * Static tier of this plugin — the cheap pure data the registry aggregates
 * EAGERLY. The heavy body (meta.ts and everything it imports) is loaded lazily;
 * this module must stay a leaf: types only.
 */
export const solidityManifest: LanguagePluginManifest = {
  docComments: C_STYLE_DOCS,
  language: "solidity",
  family: "solidity",
  parsing: "regex",
  // No project marker: a Foundry or Hardhat project sits beside the frontend that calls it, whose own manifest roots it.
  extensions: [".sol"],
  // Foundry tests (`Club.t.sol`), scripts (`Deploy.s.sol`) and the `test/` and `script/` folders.
  testFilePatterns: [/\.t\.sol$/, /(?:^|\/)tests?\//],
  testSubjectAffixes: { suffixes: [".t"] },
  // `contract C is A, B`: bases are contracts, and the right-most one that declares a member answers it.
  multipleInheritance: true,
  rightmostBaseFirst: true,
};
