import type { LanguagePluginManifest } from "../../../types/language-plugin.js";
import { groovyFrameworkRules } from "./frameworks.js";
import { GROOVY_DEFAULT_IMPORTED_CLASSES } from "./default-imports.js";
import { C_STYLE_DOCS } from "../../shared/doc-comment-specs.js";

/**
 * Static tier of this plugin — the cheap pure data the registry aggregates
 * EAGERLY (extensions, grammar location, framework rules, …). The heavy
 * body (meta.ts and everything it imports) is loaded lazily per language;
 * this module must stay a leaf: types, frameworks.ts, default-imports.ts and package-manifests.ts only.
 */
export const groovyManifest: LanguagePluginManifest = {
  docComments: C_STYLE_DOCS,
  language: "groovy",
  family: "jvm",
  // Gradle declares Groovy's dependencies (read by java-kotlin's gradle manager).
  packageEcosystems: ["maven"],
  // `import org.thirdparty.Club` names a declared package, as Java's does (see java-kotlin's manifest).
  importsDeclaredPackages: true,
  // `java.io.File`, `java.util.Date`, `groovy.lang.Closure`, … need no import (see default-imports.ts).
  defaultImportedClasses: GROOVY_DEFAULT_IMPORTED_CLASSES,
  // `file.absoluteFile` runs `getAbsoluteFile()` (`isAbsoluteFile()` for a boolean) where the class declares no such field.
  beanPropertyReads: (name) => (name ? [`get${name[0]!.toUpperCase()}${name.slice(1)}`, `is${name[0]!.toUpperCase()}${name.slice(1)}`] : []),
  parsing: "regex",
  extensions: [".groovy", ".gvy", ".gy", ".gsh"],
  // Gradle/Maven source sets: below `src/<set>/groovy/` every directory is a package.
  packageRoots: [/(?:^|\/)src\/[^/]+\/groovy\//],
  // The main source set builds without `src/test`.
  mainSourceRoots: [/(?:^|\/)src\/main\//],
  // A Jenkins pipeline is a Groovy script with no extension.
  namedFiles: ["Jenkinsfile"],
  testFilePatterns: [/Spec\.groovy$/, /Tests?\.groovy$/, /(?:^|\/)src\/(?:test|integration-test)\//],
  testSubjectAffixes: { suffixes: ["Spec", "Tests", "Test"] },
  externalModulePrefixes: ["groovy.", "java.", "javax.", "jakarta.", "org.springframework.", "grails.", "org.grails.", "spock.", "io.micronaut.", "org.codehaus.groovy."],
  frameworkImportHints: { grails: "grails", "org.grails": "grails", "io.micronaut": "micronaut", "org.springframework.web": "spring-web" },
  frameworkRules: groovyFrameworkRules,
  markerCandidates: ["grails-app"],
};
