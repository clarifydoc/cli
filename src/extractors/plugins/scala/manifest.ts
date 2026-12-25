import type { LanguagePluginManifest } from "../../../types/language-plugin.js";
import { sbtPackageManager } from "./package-manifests.js";
import { SCALA_DEFAULT_IMPORTED_CLASSES } from "./default-imports.js";
import { C_STYLE_DOCS } from "../../shared/doc-comment-specs.js";
import { scalaTestCommand } from "./test-command.js";
import { scalaProjectCommands } from "./project-commands.js";
import { notSbtMetaBuild } from "./project-markers.js";
import { scalaCollectionElement } from "./collection-element.js";
import { JVM_UNTYPED_RECEIVER_MEMBERS } from "../shared/jvm-untyped-receiver-members.js";

/**
 * Static tier of this plugin — the cheap pure data the registry aggregates
 * EAGERLY (extensions, grammar location, framework rules, …). The heavy
 * body (meta.ts and everything it imports) is loaded lazily per language;
 * this module must stay a leaf: types, frameworks.ts and package-manifests.ts only.
 */
export const scalaManifest: LanguagePluginManifest = {
  // Bare stdlib names this language predeclares; every other bare noise name is read against the project.
  predeclaredCalls: ["print", "println", "printf", "String", "Int", "Float", "Array", "Set", "Some", "None", "require"],
  // A generator's `res <- league.update(club)` takes the type inside the effect the callee declares (`F[TransferResult]`).
  asyncResultTypes: ["F", "Future", "IO", "Task"],
  collectionElementOf: scalaCollectionElement,
  docComments: C_STYLE_DOCS,
  language: "scala",
  overloadedMembers: true,
  // `class RClub` and `object RClub` are one type to a field lookup.
  companionPairs: true,
  // Two objects of a file may each nest a `case class Entry`: each is told apart by its object, and a bare `Entry` is the nearest one.
  twinClassesByOwner: true,
  // A type or a value written through its object (`e: HomeTable.Entry`) is the class that object nests, never the file's own `Entry`.
  ownerPathTypes: true,
  testCommand: scalaTestCommand,
  projectCommands: scalaProjectCommands,
  callPathsFromHead: true,
  family: "jvm",
  packageManagers: [sbtPackageManager],
  packageEcosystems: ["maven"],
  // `import league.clubs.Club` names a package, which any directory may declare.
  importsNamePackages: true,
  // `import org.http4s.headers.Location` binds `Location` over a project class of that name in the file's own package.
  singleTypeImportsShadowPackage: true,
  // `import model.Club` in `package a.b` may be `a.b.model.Club`.
  importsRelativeToPackage: true,
  // `val Checks = support.Checks` in a package object, `import components.Clubs` of a parameter.
  valuesRenameTypes: true,
  // `Option`, `Some`, `Either`, the collections, `Predef` and `java.lang` need no import (see default-imports.ts).
  defaultImportedClasses: SCALA_DEFAULT_IMPORTED_CLASSES,
  // A value is named for its type more often than not (`gameRepo`, `api` of a `ClubApi`).
  typeNamedByReceiver: (receiver) => (/^[a-z][A-Za-z\d]+$/.test(receiver) ? receiver[0]!.toUpperCase() + receiver.slice(1) : null),
  // Mockito's `groupCaptor.capture`, the class loader's resources and JGit's `resolve` on an untyped receiver are the library's, never a project method of that name.
  untypedReceiverMembers: JVM_UNTYPED_RECEIVER_MEMBERS,
  parsing: "regex",
  // Read by the `tree-sitter:scala` front end only (meta.treeSitter): the wasm `npm run setup` builds.
  grammar: { variants: { scala: { pkg: "tree-sitter-scala", wasm: "tree-sitter-scala.wasm" } } },
  // `.sc`: Scala CLI / Ammonite scripts, worksheets and Mill's `build.sc`
  // (SuperCollider also writes `.sc` — meta.ts skips those).
  extensions: [".scala", ".sc"],
  // sbt/Maven/Gradle source sets: below `src/<set>/scala/` every directory is a package.
  packageRoots: [/(?:^|\/)src\/[^/]+\/scala\//],
  // The main source set builds without `src/test`.
  mainSourceRoots: [/(?:^|\/)src\/main\//],
  testFilePatterns: [/Spec\.scala$/, /Test\.scala$/, /\/src\/test\//],
  testSubjectAffixes: { suffixes: ["Spec", "Test"] },
  // Without these an sbt module is not a sub-project, so every Scala file in a
  // multi-module build lands in the enclosing repo's bucket.
  activationFiles: ["build.sbt", "build.sc"],
  // Play's routes table has no extension; the route extractor dispatches on its basename.
  namedFiles: ["routes"],
  externalModulePrefixes: ["scala.", "java.", "javax.", "akka.", "cats.", "zio.", "play.", "org.apache.", "io.circe", "doobie.", "slick."],
  frameworkImportHints: { "slick.": "slick", "doobie.": "doobie", "io.getquill": "quill" },
  // Files that mark a sub-project root (core's project detector); a lower `priority` wins a directory holding several kinds.
  projectMarkers: [
    { pattern: "**/build.sbt", kind: "sbt", priority: 60, isProjectRoot: notSbtMetaBuild },
  ],
};
