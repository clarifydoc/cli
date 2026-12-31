import { rustServiceConfig } from "./service-config.js";
import { rustCollectionElement, rustFunctionTypeParameters } from "./collection-element.js";
import { rustMigrationFiles } from "./migration-files.js";
import { rustProjectCommands } from "./project-commands.js";
import { resolveRustImport, rustChildModules, rustImportConfinement, rustImportedItemName } from "./module-resolver.js";
import { seesRestrictedRustMember } from "./module-privacy.js";
import { rustTestCommand } from "./test-command.js";
import type { LanguagePluginManifest } from "../../../types/language-plugin.js";
import { rustFrameworkRules } from "./frameworks.js";
import { cargoPackageManager } from "./package-manifests.js";
import { C_STYLE_DOCS } from "../../shared/doc-comment-specs.js";
import { rustHarnessDirectories } from "./harness-crates.js";
import { rustForeignBindings } from "./foreign-bindings.js";

/**
 * Static tier of this plugin — the cheap pure data the registry aggregates
 * EAGERLY (extensions, grammar location, framework rules, …). The heavy
 * body (meta.ts and everything it imports) is loaded lazily per language;
 * this module must stay a leaf: types, frameworks.ts and package-manifests.ts only.
 */
export const rustManifest: LanguagePluginManifest = {
  // Bare stdlib names this language predeclares; every other bare noise name is read against the project.
  predeclaredCalls: ["Ok", "Err", "Some", "None", "Box", "Arc", "Rc", "vec", "print", "println"],
  libraryNamespaces: ["std"],
  docComments: C_STYLE_DOCS,
  testDirectories: rustHarnessDirectories,
  migrationFiles: rustMigrationFiles,
  serviceConfig: rustServiceConfig,
  resolveImport: resolveRustImport,
  childModules: rustChildModules,
  importConfinement: rustImportConfinement,
  importedTypesShadow: true,
  importedItemName: rustImportedItemName,
  seesRestrictedMember: seesRestrictedRustMember,
  testCommand: rustTestCommand,
  // Spelled out as `std::fs::…` / `thread::sleep`: a bare `fs::read` may be tokio's, imported under that name.
  blockingCalls: /^(?:(?:std::)?thread::sleep|std::fs::[\w:]+)$/,
  projectCommands: rustProjectCommands,
  // flutter_rust_bridge and wasm-pack configurations: generated Dart / JS modules bound to Rust functions.
  foreignBindings: rustForeignBindings,
  language: "rust",
  directoryIndexStems: ["mod"],
  collectionElementOf: rustCollectionElement,
  functionTypeParameters: rustFunctionTypeParameters,
  family: "rust",
  // Each file in `src/bin/` is a binary crate root; the default `**/bin/**`
  // ignore (a .NET build-output directory) would otherwise skip them.
  sourceDirs: [{ dir: "src/bin", marker: "Cargo.toml" }],
  importsNameDirectories: true,
  packageManagers: [cargoPackageManager],
  packageEcosystems: ["cargo"],
  parsing: "regex",
  readInRust: "file-rust",
  // Read by the taint reader only (meta.regexTaint): our copy of tree-sitter-rust (grammars/).
  grammar: { variants: { rust: { pkg: "tree-sitter-rust", wasm: "tree-sitter-rust.wasm" } } },
  extensions: [".rs"],
  // One type spans files here: `impl` blocks for a type can live in other files of its module.
  typesSpanFiles: true,
  typesBeyondDirectory: true,
  relativeTypeQualifiers: ["crate", "self", "super"],
  // `Self::default()` of a type deriving it is not the one hand-written `impl Default` of the file.
  memberBlocks: { self: "self", selfType: "Self" },
  // `Garage::park()` binds through a `use`, a written `crate::garage::` path, `Self` or the same file — never a namesake elsewhere.
  pathCallTypesNeedScope: { separator: "::", selfTypes: ["Self"], typeSegment: /^[A-Z]/, parentModule: "super", ownModule: "self" },
  // `impl Badge for String` adds `crest()` to a `String` only where `Badge` is in scope (a trait's methods need it).
  libraryPartsNeedInterfaceInScope: true,
  // `let m = upgrade_manager(x)?;` holds the `Ok` value: `?`/`.unwrap()` unwrap these
  // as an await unwraps a task (`*Result` = a project alias such as `FlowyResult<T>`).
  asyncResultTypes: ["Result", "Option", "*Result", "Weak"],
  // The standard library's iterator, Option/Result and process-status members: a
  // project method merely sharing the name (`PropertyMap::iter`) is a coincidence.
  builtinMembers: ["iter", "iter_mut", "into_iter", "success", "is_some", "is_none", "is_ok", "is_err", "unwrap_or_default", "map_err", "ok_or", "ok_or_else", "and_then", "as_str", "to_owned", "as_ref", "as_mut", "take", "borrow", "borrow_mut", "unwrap_or_else", "cloned", "copied"],
  externalModulePrefixes: ["std::", "core::", "alloc::", "serde", "tokio", "actix", "rocket", "hyper", "reqwest", "diesel", "sqlx"],
  frameworkImportHints: { diesel: "diesel", sea_orm: "sea-orm", sqlx: "rust-sqlx" },
  frameworkRules: rustFrameworkRules,
  activationFiles: ["Cargo.toml"],
  // Files that mark a sub-project root (core's project detector); a lower `priority` wins a directory holding several kinds.
  projectMarkers: [
    { pattern: "**/Cargo.toml", kind: "rust", priority: 90 },
  ],
};
