/**
 * Objective-C manifest facts. `externalModulePrefixes` (`Foundation`, `UIKit`, …) and `externalNamespaceRoots` (`NS`,
 * `UI`, `CG`, `CA`, `CF`) keep SDK names off project classes (an external import never binds a project file); package
 * ecosystems are `swiftpm` and `cocoapods`. One type spans files (`typesSpanFiles: true`): categories and the
 * `@implementation` file add to a class declared elsewhere. `#import "Club.h"` puts the C functions `Club.h` declares in
 * scope (`importsShareScope`, `declarationExtensions: [".h"]`); `Club.m` holds their bodies. Test files are `*Test.m`,
 * `*Tests.m` and the `.mm` forms (`testFilePatterns`). `.m`/`.mm` read their own function-like `#define`s as C does
 * (`extractMacros` on the spec).
 */
import type { LanguagePluginManifest } from "../../../types/language-plugin.js";
import { C_STYLE_DOCS } from "../../shared/doc-comment-specs.js";

/**
 * Static tier of this plugin — the cheap pure data the registry aggregates
 * EAGERLY (extensions, grammar location, framework rules, …). The heavy
 * body (meta.ts and everything it imports) is loaded lazily per language;
 * this module must stay a leaf: types, frameworks.ts and package-manifests.ts only.
 */
export const objcManifest: LanguagePluginManifest = {
  docComments: C_STYLE_DOCS,
  memberJoints: [".", "->", "::"],
  language: "objc",
  family: "cfam",
  packageEcosystems: ["swiftpm", "cocoapods"],
  parsing: "regex",
  // Read by the `tree-sitter:objc` front end only (meta.treeSitter).
  grammar: { variants: { objc: { pkg: "tree-sitter-objc", wasm: "tree-sitter-objc.wasm" } } },
  extensions: [".m", ".mm"],
  // One type spans files here: categories and the `@implementation` file add to a class declared elsewhere.
  typesSpanFiles: true,
  // `@interface UILabel (Badge)` adds to a library's class: `[UILabel new]` builds the library's, never the category.
  partsExtendLibraryTypes: true,
  // `[club sign:p]` is no send of `sign:fee:`: the whole selector names the method. Swift calls it by the name it imports it under.
  bindingLabels: "own",
  // `[[Club alloc] init]` / `[Club new]` on a class declaring no `init` of its own construct it: the link is to the class,
  // as a Java `new Club()` without a declared constructor is.
  constructorCalls: ["init", "new"],
  // The class name called builds nothing.
  classCallConverts: true,
  // `#import "Club.h"` puts the C functions `Club.h` declares in scope; `Club.m` holds their bodies.
  importsShareScope: true,
  declarationExtensions: [".h"],
  testFilePatterns: [/Tests?\.mm?$/],
  externalModulePrefixes: ["Foundation", "UIKit", "AppKit", "CoreData", "CoreGraphics", "CoreFoundation", "QuartzCore", "AVFoundation", "MapKit", "WebKit", "Security"],
  externalNamespaceRoots: ["NS", "UI", "CG", "CA", "CF"],
};
