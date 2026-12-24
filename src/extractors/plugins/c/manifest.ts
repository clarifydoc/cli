import type { LanguagePluginManifest } from "../../../types/language-plugin.js";
import { C_FAMILY_LIBRARY_BANNERS, C_LIBRARY_PREDECLARED_CALLS } from "../shared/c-family-libraries.js";
import { parseCompileCommands } from "../shared/compile-commands.js";
import { C_STYLE_DOCS } from "../../shared/doc-comment-specs.js";
import { cmakeProjectCommands, ctestCommand } from "../shared/cmake-commands.js";

/**
 * Static tier of this plugin — the cheap pure data the registry aggregates
 * EAGERLY (extensions, grammar location, framework rules, …). The heavy
 * body (meta.ts and everything it imports) is loaded lazily per language;
 * this module must stay a leaf: types, frameworks.ts and package-manifests.ts only.
 */
export const cManifest: LanguagePluginManifest = {
  docComments: C_STYLE_DOCS,
  memberJoints: [".", "->", "::"],
  language: "c",
  testCommand: ctestCommand,
  projectCommands: cmakeProjectCommands,
  family: "cfam",
  packageEcosystems: ["vcpkg", "conan"],
  parsing: "regex",
  libraryFolders: ["deps"],
  extensions: [".c"],
  vendoredBanners: C_FAMILY_LIBRARY_BANNERS,
  predeclaredCalls: C_LIBRARY_PREDECLARED_CALLS,
  // `#include "helpers.h"` puts what `helpers.h` declares in scope; `helpers.c` holds the bodies.
  // `compile_commands.json`: per file the include directories an `#include` searches and the `-D` macros.
  compilationDatabase: { files: ["compile_commands.json", "build/compile_commands.json"], parse: parseCompileCommands },
  importsShareScope: true,
  declarationExtensions: [".h"],
  // `list_test.c` beside `list.c`, in a folder of its own. A name at the repository's top, with no folder, is not read as a
  // test: a production `tree_test.c` there is a program of the library (a path is all the verdict has). Never `test_*.c`.
  testFilePatterns: [/\/[^/]*_(?:test|unittest)\.c$/],
};
