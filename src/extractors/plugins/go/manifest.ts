import { goCollectionElement } from "./collection-element.js";
import { goComposedType } from "./composed-type.js";
import { goMigrationFiles } from "./migration-files.js";
import { goProjectCommands } from "./project-commands.js";
import { goTestCommand } from "./test-command.js";
import type { LanguagePluginManifest } from "../../../types/language-plugin.js";
import { goFrameworkRules } from "./frameworks.js";
import { goPackageManager } from "./package-manifests.js";
import { goImportBindingNames, goPackageDirectory } from "./package-directory.js";
import { goStructuralMatch } from "./structural-match.js";
import { goServiceConfig } from "./service-config.js";
import { C_STYLE_DOCS } from "../../shared/doc-comment-specs.js";

/**
 * Static tier of this plugin — the cheap pure data the registry aggregates
 * EAGERLY (extensions, grammar location, framework rules, …). The heavy
 * body (meta.ts and everything it imports) is loaded lazily per language;
 * this module must stay a leaf: types, frameworks.ts, package-manifests.ts and leaf rules only.
 */
export const goManifest: LanguagePluginManifest = {
  // Bare stdlib names this language predeclares; every other bare noise name is read against the project.
  predeclaredCalls: ["len", "print", "println", "make", "new", "delete", "close", "append"],
  docComments: C_STYLE_DOCS,
  migrationFiles: goMigrationFiles,
  testCommand: goTestCommand,
  projectCommands: goProjectCommands,
  language: "go",
  collectionElementOf: goCollectionElement,
  composedTypeOf: goComposedType,
  family: "go",
  // A package is its directory: a bare call reaches the function a sibling file declares.
  directoryScope: true,
  valuePathsNameNoType: true,
  importsNameDirectories: true,
  // An import path is the go.mod module path, then the package's directory under it.
  packageDirectory: goPackageDirectory,
  importBindingNames: goImportBindingNames,
  packageManagers: [goPackageManager],
  packageEcosystems: ["go"],
  parsing: "regex",
  readInRust: "file-go",
  // Read by the taint reader only (meta.regexTaint): our copy of tree-sitter-go (grammars/).
  grammar: { variants: { go: { pkg: "tree-sitter-go", wasm: "tree-sitter-go.wasm" } } },
  extensions: [".go"],
  // One type spans files here: a type's methods sit in any file of its package directory.
  typesSpanFiles: true,
  // A same-named type of another package directory is another type, never a part of this one.
  typePartsInDirectory: true,
  // `save` of one package and `save` of another are two names; only an upper-case one is exported.
  directoryMemberName: (name) => !/^\p{Lu}/u.test(name),
  // A package variable is seen by every file of its directory.
  directoryNamesShared: true,
  structuralMatch: goStructuralMatch,
  testFilePatterns: [/_test\.go$/],
  testSubjectAffixes: { suffixes: ["_test"] },
  // protoc and protoc-gen-grpc-gateway output.
  generatedFilePatterns: [/\.pb\.go$/, /\.pb\.gw\.go$/],
  externalModulePrefixes: ["fmt", "net/", "os", "io", "context", "strings", "strconv", "errors", "encoding/", "crypto/", "database/", "log", "sync", "time", "testing"],
  frameworkImportHints: { "gorm.io/gorm": "gorm", "github.com/jmoiron/sqlx": "sqlx", "entgo.io/ent": "ent", "github.com/beego/beego": "beego-orm", "github.com/astaxie/beego": "beego-orm", "github.com/Masterminds/squirrel": "squirrel" },
  frameworkRules: goFrameworkRules,
  activationFiles: ["go.mod"],
  // An address read from the environment (`os.Getenv("ORDERS_ADDR")`), valued from the deployment.
  serviceConfig: goServiceConfig,
  // Files that mark a sub-project root (core's project detector); a lower `priority` wins a directory holding several kinds.
  projectMarkers: [
    { pattern: "**/go.mod", kind: "go", priority: 100 },
  ],
};
