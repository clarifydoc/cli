import type { LanguagePluginManifest } from "../../../types/language-plugin.js";
import { swiftFrameworkRules } from "./frameworks.js";
import { swiftpmPackageManager, cocoapodsPackageManager } from "./package-manifests.js";
import { elementType, swiftValueOut } from "./collection-types.js";
import { C_STYLE_DOCS } from "../../shared/doc-comment-specs.js";
import { swiftTestCommand } from "./test-command.js";
import { swiftProjectCommands } from "./project-commands.js";

/**
 * Static tier of this plugin — the cheap pure data the registry aggregates
 * EAGERLY (extensions, grammar location, framework rules, …). The heavy
 * body (meta.ts and everything it imports) is loaded lazily per language;
 * this module must stay a leaf: types, frameworks.ts and package-manifests.ts only.
 */
export const swiftManifest: LanguagePluginManifest = {
  // Bare stdlib names this language predeclares; every other bare noise name is read against the project.
  predeclaredCalls: ["print", "String", "Int", "Float", "Bool", "Array", "Set"],
  docComments: C_STYLE_DOCS,
  // SwiftUI views are this language's screens: `SwiftUIPage`, not the web label a screen gets by default.
  screenFormLabel: "SwiftUI",
  testCommand: swiftTestCommand,
  projectCommands: swiftProjectCommands,
  // `Thread.sleep`, `sleep(…)`/`usleep(…)` and the synchronous `FileManager.default.<call>` inside an `async` function. A call on a variable (`semaphore.wait()`) and the `Data(contentsOf:)` initializers are not listed: a project method or type may carry the name.
  blockingCalls: /^(?:Thread\.sleep|u?sleep|FileManager\.default\.\w+)$/,
  language: "swift",
  overloadedMembers: true,
  // `move(by:)` is no call of `move(to:by:)`: labels choose the overload, in order.
  bindingLabels: true,
  // `Self.make(k)` is a call on the type the code is in.
  selfReceivers: ["Self"],
  interfacesGiveClassMembers: true,
  callPathsFromHead: true,
  family: "swift",
  // One module's files share their top-level scope; a directory is the closest evidence.
  directoryScope: true,
  // `import Club` names a module — a SwiftPM target, whatever directories its files sit in.
  importsNamePackages: true,
  // `import Club` in one file makes the members of Club's extensions usable in every file of the target.
  importsReachWholeModule: true,
  packageManagers: [swiftpmPackageManager, cocoapodsPackageManager],
  packageEcosystems: ["swiftpm", "cocoapods"],
  parsing: "regex",
  // Read by the `tree-sitter:swift` front end only (meta.treeSitter): the wasm `npm run setup` builds.
  grammar: { variants: { swift: { pkg: "tree-sitter-swift", wasm: "tree-sitter-swift.wasm" } } },
  extensions: [".swift"],
  // One type spans files here: `extension`s add to a type from other files.
  typesSpanFiles: true,
  // `extension CGSize { … }` adds to a library's type: `CGSize(width: 1, height: 2)` builds the library's, never the extension.
  partsExtendLibraryTypes: true,
  // A type another directory of the module declares is in scope without an import (member effects look it up beyond the writer's directory).
  typesBeyondDirectory: true,
  // `Player(name:)` runs the class's `init`.
  constructorNames: ["init"],
  // `self.init(…)` in an initializer delegates to another initializer of the type, and a tied call in an overload to a sibling.
  overloadsDelegate: true,
  // `for p in squad.list()` over a declared `-> [Player]`.
  collectionElementOf: elementType,
  // `cars[0].start()`, `cars.first?.start()`, `byPlate["a"]?.start()` over a declared `[Car]` / `[String: Car]`.
  valueOut: swiftValueOut,
  frameworkRules: swiftFrameworkRules,
  activationFiles: ["Package.swift"],
  // Files that mark a sub-project root (core's project detector); a lower `priority` wins a directory holding several kinds.
  projectMarkers: [
    { pattern: "**/Package.swift", kind: "swift", priority: 150 },
  ],
};
