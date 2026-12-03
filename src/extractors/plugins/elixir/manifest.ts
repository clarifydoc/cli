import type { LanguagePluginManifest } from "../../../types/language-plugin.js";
import { ELIXIR_DOCS } from "../../shared/doc-comment-specs.js";
import { hexPackageManager } from "./package-manifests.js";
import { elixirTestCommand } from "./test-command.js";
import { elixirProjectCommands } from "./project-commands.js";
import { resolveElixirModule } from "./module-imports.js";

/**
 * Static tier of this plugin — the cheap pure data the registry aggregates
 * EAGERLY (extensions, grammar location, framework rules, …). The heavy
 * body (meta.ts and everything it imports) is loaded lazily per language;
 * this module must stay a leaf: types and leaf modules (package-manifests.ts, module-imports.ts) only.
 */
export const elixirManifest: LanguagePluginManifest = {
  docComments: ELIXIR_DOCS,
  testCommand: elixirTestCommand,
  projectCommands: elixirProjectCommands,
  language: "elixir",
  family: "elixir",
  packageManagers: [hexPackageManager],
  packageEcosystems: ["hex"],
  parsing: "regex",
  // Read by the `tree-sitter:elixir` front end only (meta.treeSitter).
  grammar: { variants: { elixir: { pkg: "tree-sitter-elixir", wasm: "tree-sitter-elixir.wasm" } } },
  libraryFolders: ["deps"],
  extensions: [".ex", ".exs"],
  // A module is named whole (`File.Error`, an alias expanded): never a project module sharing its last segment.
  wholeTypeNames: true,
  // An alias/import/use/require names a module by its whole declared name, never a path or a last segment.
  resolveImport: resolveElixirModule,
  importsNameDeclarations: true,
  testFilePatterns: [/_test\.exs$/],
  testSubjectAffixes: { suffixes: ["_test"] },
  externalModulePrefixes: ["Enum", "Map", "List", "String", "Kernel", "IO", "File", "Path", "Logger", "GenServer", "Supervisor", "Application", "Process", "Agent", "Task", "Stream", "Ecto", "Phoenix", "Plug", "Jason"],
  frameworkImportHints: { Phoenix: "phoenix", "Phoenix.Controller": "phoenix", "Phoenix.Router": "phoenix", "Phoenix.LiveView": "phoenix_live_view", Ecto: "ecto", "Ecto.Schema": "ecto", Plug: "plug", Absinthe: "absinthe" },
  // Files that mark a sub-project root (core's project detector); a lower `priority` wins a directory holding several kinds.
  projectMarkers: [
    { pattern: "**/mix.exs", kind: "elixir", priority: 50 },
  ],
};
