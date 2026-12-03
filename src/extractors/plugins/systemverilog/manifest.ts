import type { LanguagePluginManifest } from "../../../types/language-plugin.js";
import { C_STYLE_DOCS } from "../../shared/doc-comment-specs.js";
import { resolveSystemVerilogImport } from "./resolve.js";

/**
 * Static tier of this plugin — the cheap pure data the registry aggregates EAGERLY. The heavy body (meta.ts and
 * everything it imports) is loaded lazily; this module must stay a leaf: types and resolve.ts only.
 * `.v` (Verilog) belongs to the V language's plugin, which claims it first.
 */
export const systemverilogManifest: LanguagePluginManifest = {
  docComments: C_STYLE_DOCS,
  language: "systemverilog",
  family: "systemverilog",
  parsing: "regex",
  extensions: [".sv", ".svh"],
  resolveImport: resolveSystemVerilogImport,
  testFilePatterns: [/(?:^|\/)tb_[^/]*\.sv$/, /_tb\.sv$/, /(?:^|\/)(?:test|tests|tb|testbench)\//],
};
