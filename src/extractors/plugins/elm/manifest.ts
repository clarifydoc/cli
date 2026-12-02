import type { LanguagePluginManifest } from "../../../types/language-plugin.js";
import { DASH_DOCS } from "../../shared/doc-comment-specs.js";

/**
 * Static tier of this plugin — the cheap pure data the registry aggregates
 * EAGERLY. The heavy body (meta.ts and everything it imports) is loaded lazily;
 * this module must stay a leaf: types only.
 */
export const elmManifest: LanguagePluginManifest = {
  docComments: DASH_DOCS,
  language: "elm",
  // Elm runs in the browser: none of its functions serves an endpoint.
  clientOnly: true,
  family: "elm",
  parsing: "regex",
  // No project marker: `elm.json` sits beside the source folders it names, and a web client is usually a folder of
  // a larger repository whose backend's manifest already roots the project.
  extensions: [".elm"],
  testFilePatterns: [/(?:^|\/)tests?\//],
  // Modules of the compiler's packages that no project names a sub-module of (`Time.Zone`, `Task.Queue` and `File.Upload` are
  // project modules, so those prefixes are left out): an import of one never names a project file.
  externalModulePrefixes: [
    "Basics", "Debug", "Bitwise", "Platform", "Process", "Json.Decode", "Json.Encode", "Html.Attributes", "Html.Events",
    "Html.Keyed", "Html.Lazy", "Browser.Navigation", "Browser.Events", "Browser.Dom", "Url.Builder", "Url.Parser", "File.Select",
    "File.Download",
  ],
};
