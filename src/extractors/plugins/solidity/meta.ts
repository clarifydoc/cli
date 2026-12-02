import type { LanguagePluginMeta } from "../../../types/language-plugin.js";
import { solidityBlank, soliditySpec } from "./index.js";
import { solidityManifest } from "./manifest.js";

/** Value types and the globals a contract reads without declaring: never a project type. */
const SOLIDITY_BUILTINS: ReadonlySet<string> = new Set([
  "address", "bool", "string", "bytes", "uint", "int", "byte", "payable", "mapping", "msg", "block", "tx", "abi", "this",
  "super", "type", "now", "ecrecover", "keccak256", "sha256", "ripemd160", "selfdestruct", "require", "assert", "revert",
  ...Array.from({ length: 32 }, (_, i) => `bytes${i + 1}`),
  ...Array.from({ length: 32 }, (_, i) => `uint${(i + 1) * 8}`),
  ...Array.from({ length: 32 }, (_, i) => `int${(i + 1) * 8}`),
]);

export const solidityMeta: LanguagePluginMeta = {
  ...solidityManifest,
  regexSpec: soliditySpec,
  builtinTypes: SOLIDITY_BUILTINS,
  complexity: {
    branchNodes: new Set(["if", "for", "while", "catch"]),
    logicalOps: new Set(["&&", "||"]),
  },
  // Comments are blanked before any reading; strings stay (an import path is one).
  preprocess(rawSource) {
    return { sourceText: solidityBlank(rawSource), language: "solidity" };
  },
};
