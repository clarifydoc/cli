import { collectionElementText } from "../../shared/collection-element.js";
import type { LanguagePluginManifest } from "../../../types/language-plugin.js";
import { dartFrameworkRules } from "./frameworks.js";
import { dartImportedFile, pubPackageManager } from "./package-manifests.js";
import { C_STYLE_DOCS } from "../../shared/doc-comment-specs.js";
import { dartTestCommand } from "./test-command.js";
import { dartProjectCommands } from "./project-commands.js";

/**
 * Static tier of this plugin — the cheap pure data the registry aggregates
 * EAGERLY (extensions, grammar location, framework rules, …). The heavy
 * body (meta.ts and everything it imports) is loaded lazily per language;
 * this module must stay a leaf: types, frameworks.ts and package-manifests.ts only.
 */
export const dartManifest: LanguagePluginManifest = {
  // Bare stdlib names this language predeclares; every other bare noise name is read against the project.
  predeclaredCalls: ["print", "String", "Set"],
  docComments: C_STYLE_DOCS,
  testCommand: dartTestCommand,
  projectCommands: dartProjectCommands,
  // `sleep(…)` of dart:io and the synchronous file calls on a `File(…)`/`Directory(…)` written in place (the call reads `File.readAsStringSync`), inside an `async` function. A call on a variable (`f.readAsStringSync()`) is not listed: a project method may carry the name.
  blockingCalls: /^(?:sleep|(?:File|Directory|Link)\.(?:\w+\.)*\w+Sync|Process\.runSync)$/,
  language: "dart",
  callPathsFromHead: true,
  collectionElementOf: collectionElementText,
  family: "dart",
  packageManagers: [pubPackageManager],
  packageEcosystems: ["pub"],
  // `package:<name>/x.dart` is that package's `lib/x.dart`; any other URI is relative to the file.
  importedFile: dartImportedFile,
  // No package or directory scope: another file's class is named only through an import, export or `part`.
  typesOnlyThroughImports: true,
  parsing: "regex",
  // Read by the `tree-sitter:dart` front end only (meta.treeSitter): the wasm `npm run setup` builds.
  grammar: { variants: { dart: { pkg: "tree-sitter-dart", wasm: "tree-sitter-dart.wasm" } } },
  extensions: [".dart"],
  // `await repo.find(1)` yields what the `Future<Club>` the callee declares holds.
  asyncResultTypes: ["Future", "FutureOr"],
  // One type spans files here: `part` files and `extension`s add to a type from other files.
  typesSpanFiles: true,
  // A class another directory declares is reached by import (member effects look it up beyond the writer's directory).
  typesBeyondDirectory: true,
  // Flutter: `integration_test/` and `test_driver/` beside `test/`.
  testFilePatterns: [/_test\.dart$/, /(^|[\\/])(?:integration_test|test_driver)[\\/]/],
  testSubjectAffixes: { suffixes: ["_test"] },
  // build_runner output: json_serializable, freezed, riverpod, injectable.
  generatedFilePatterns: [/\.g\.dart$/, /\.freezed\.dart$/, /\.gr\.dart$/, /\.config\.dart$/],
  externalNamespaceRoots: ["dart", "package"],
  frameworkImportHints: { "package:flutter": "flutter", "package:go_router": "go_router", "package:http": "http", "package:dio": "dio", "package:cloud_firestore": "firestore", "package:sqflite": "sqflite", "package:supabase_flutter": "supabase", "package:shelf": "shelf", "package:shelf_router": "shelf" },
  frameworkRules: dartFrameworkRules,
  activationFiles: ["pubspec.yaml"],
  // Files that mark a sub-project root (core's project detector); a lower `priority` wins a directory holding several kinds.
  projectMarkers: [
    { pattern: "**/pubspec.yaml", kind: "dart", priority: 40 },
  ],
};
