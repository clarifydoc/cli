import { collectionElementText } from "../../shared/collection-element.js";
import { tupleElementsText } from "./tuple-elements.js";
import { jsMigrationFiles } from "./migration-files.js";
import { jsProjectCommands } from "./project-commands.js";
import { STORY_FILE, jsTestCommand } from "./test-command.js";
import type { LanguagePluginManifest } from "../../../types/language-plugin.js";
import { NOISE_CALLS } from "../../shared/call-graph.js";
import { javascriptFrameworkRules } from "./frameworks.js";
import { npmPackageManager } from "./package-manifests.js";
import { jsServiceConfig } from "./service-config.js";
import { isNodeBuiltinImport, jsImportedFile } from "./node-builtins.js";
import { apexImportTarget } from "./apex-imports.js";
import { C_STYLE_DOCS } from "../../shared/doc-comment-specs.js";
import { parseJson } from "../../../core/cut-text.js";

/**
 * Prototype members of core JS builtins (Array/Set/Map/String/Object/Promise/
 * RegExp/Date/JSON). A call like `seen.add(x)` or `s.toUpperCase()` must never
 * be linked to a project method that happens to share the name. Built on the
 * shared NOISE_CALLS set (extraction-side noise filter) — both lists describe
 * the same "ubiquitous JS member names" domain and must not drift apart.
 */
export const JS_BUILTIN_MEMBERS = [...new Set([
  ...NOISE_CALLS,
  // Set/Map/collections
  "add", "delete", "has", "get", "set", "clear",
  // Array
  "slice", "splice", "concat", "reduceRight", "findIndex", "findLast",
  "findLastIndex", "includes", "indexOf", "lastIndexOf",
  "flat", "flatMap", "fill", "sort", "reverse", "at", "copyWithin",
  // String
  "toUpperCase", "toLowerCase", "toLocaleUpperCase", "toLocaleLowerCase",
  "charAt", "charCodeAt", "codePointAt", "normalize", "trim", "trimStart",
  "trimEnd", "padStart", "padEnd", "startsWith", "endsWith",
  "replaceAll", "match", "matchAll", "search", "substring",
  "substr", "repeat", "localeCompare",
  // Object/Function/general
  "toLocaleString", "hasOwnProperty", "bind", "call", "apply", "assign", "freeze",
  // Iterator
  "next",
  // RegExp/Date/Number
  "test", "exec", "getTime", "toISOString", "toFixed", "toPrecision",
  // React hooks (called as `React.useState` etc. — framework, not project code)
  "useState", "useEffect", "useMemo", "useCallback", "useRef", "useContext",
  "useReducer", "useLayoutEffect", "useId", "useTransition",
])];

/**
 * DOM element and event-target members (`el.getAttribute`, `node.closest`, `btn.addEventListener`). A plain
 * receiver the project cannot type is a DOM node far more often than the one project type that declares the
 * name: an object type alias mirroring the DOM (`type Assignable = { getAttribute: (n: string) => string }`)
 * took every page's `el.getAttribute(...)` by name (real-repo FP). A receiver typed by such a type still links.
 */
const JS_DOM_MEMBERS = [
  "getAttribute", "setAttribute", "removeAttribute", "hasAttribute", "toggleAttribute",
  "querySelector", "querySelectorAll", "closest", "matches", "getBoundingClientRect",
  "appendChild", "removeChild", "insertBefore", "replaceWith", "replaceChildren", "cloneNode",
  "addEventListener", "removeEventListener", "dispatchEvent", "scrollIntoView",
];

/**
 * JS/TS test files beyond the generic `*.test.*` / `*.spec.*` / `__tests__/`
 * conventions: `_spec.js`/`-spec.ts` (Cypress integration specs), `.cy.ts`
 * (Cypress component tests), and `_test.js`. Extension class covers
 * js/jsx/ts/tsx and the m/c (ESM/CJS) variants.
 *
 * Component stories (Storybook `*.stories.tsx`, Histoire `*.story.vue`) are
 * a tool's harness like a test: they render a component with stub data, so
 * they are no screen and their buttons are no click of the app — while what
 * they import stays alive for dead code, as a test's does.
 */
const JS_TEST_PATTERNS: readonly RegExp[] = [
  /[._-]spec\.[cm]?[jt]sx?$/i,
  /[._-]test\.[cm]?[jt]sx?$/i,
  /\.cy\.[cm]?[jt]sx?$/i,
  /\.(?:typecheck|test-d)\.[cm]?[jt]sx?$/i,
  STORY_FILE,
];

/**
 * Where a file-system router's own names begin: below `pages/` (Next, Nuxt, Astro), Next's `app/`
 * for its router files, SvelteKit's `routes/` for its `+` files, Nuxt's `server/api` and
 * `server/routes`, a directory is a URL segment (`pages/test/index.tsx` is the page `/test`), never a test folder.
 * The routing roots per framework are also listed, gated by framework, in `reachability.ts`: a new router goes in both.
 */
const JS_FOLDER_ROLE_ROOTS: readonly RegExp[] = [
  /(?:^|\/)pages\//,
  /(?:^|\/)app\/(?=(?:[^/]+\/)*(?:page|layout|route|loading|error|global-error|not-found|template|default)\.[cm]?[jt]sx?$)/,
  /(?:^|\/)routes\/(?=(?:[^/]+\/)*\+[^/]+$)/,
  /(?:^|\/)app\/routes\//,
  /(?:^|\/)server\/(?:api|routes)\//,
];

/** npm import source → framework id (shared by the ts and js manifests). */
const NPM_FRAMEWORK_HINTS: Readonly<Record<string, string>> = {
  "react": "react",
  "react-dom": "react",
  "react-router": "react-router",
  "react-router-dom": "react-router",
  "next": "nextjs",
  "next/router": "nextjs",
  "next/navigation": "nextjs",
  "vue": "vue",
  "vue-router": "vue-router",
  "nuxt": "nuxt",
  "svelte": "svelte",
  "@sveltejs/kit": "sveltekit",
  "astro": "astro",
  "pinia": "pinia",
  "vuex": "vuex",
  "express": "express",
  "@nestjs/common": "nestjs",
  "@nestjs/core": "nestjs",
  "fastify": "fastify",
  "@angular/core": "angular",
  "@angular/router": "angular",
  "react-redux": "react-redux",
  "@reduxjs/toolkit": "redux",
  "@tanstack/react-query": "react-query",
  // ORM imports
  "@prisma/client": "prisma",
  "prisma": "prisma",
  "typeorm": "typeorm",
  "sequelize": "sequelize",
  "sequelize-typescript": "sequelize",
  "drizzle-orm": "drizzle",
  "@mikro-orm/core": "mikro-orm",
  "mongoose": "mongoose",
  "knex": "knex",
  "objection": "objection",
  "kysely": "kysely",
};

/** `self` is the usual name of a kept `this`. */
const OWN_OBJECT_WORDS = { methods: ["this", "self"], fields: ["this"] } as const;

/** A file of one of these is one component: a `.vue` or a `.svelte` is read as the language of its script. */
const COMPONENT_EXTENSIONS = [".vue", ".jsx", ".tsx", ".svelte"] as const;

/** React Native's platform files (`Button.ios.tsx`), react-native-web's `.web`. */
/** Vue Router's `<router-view>`, React Router's `<Outlet>`, Nuxt's `<NuxtPage>`, Angular's `<router-outlet>`: where a route's page renders. */
const JS_ROUTER_OUTLET = /<(?:RouterView|router-view|Outlet|NuxtPage|nuxt-page|router-outlet)\b/;

export const JS_PLATFORM_SUFFIXES = [".native", ".ios", ".android", ".web"] as const;

/**
 * Static tier of this plugin — the cheap pure data the registry aggregates
 * EAGERLY (extensions, grammar location, framework rules, …). The heavy
 * body (meta.ts and everything it imports) is loaded lazily per language;
 * this module must stay a leaf: types, frameworks.ts, package-manifests.ts and service-config.ts only.
 */
/** Files that make a sub-project's exports global without an import. */
const JS_IMPORTS_BIND_NAMES = { autoImport: /(?:^|\/)(?:nuxt\.config\.[cm]?[jt]s|auto-imports\.d\.ts|\.nuxt\/imports\.d\.ts)$/ };

/**
 * A hand-written types package: its `package.json` names a `.d.ts` (`.d.cts`, `.d.mts`) as its
 * `types` and ships no code (no `main`, `module`, `exports` or `bin`), so its
 * declaration files are its source, not a compiler's output.
 */
export function isTypesOnlyPackage(text: string): boolean {
  let pkg: Record<string, unknown>;
  try {
    pkg = parseJson(text) as Record<string, unknown>;
  } catch {
    return false;
  }
  const types = pkg.types ?? pkg.typings;
  return typeof types === "string" && /\.d\.[cm]?ts$/.test(types) && !["main", "module", "exports", "bin", "browser"].some((k) => k in pkg);
}

export const typescriptManifest: LanguagePluginManifest = {
  docComments: C_STYLE_DOCS,
  blockingCalls: /^(?:(?:fs|child_process)\.)?(?:readFileSync|writeFileSync|appendFileSync|readdirSync|statSync|existsSync|mkdirSync|copyFileSync|execSync|execFileSync|spawnSync)$/,
  routerOutlet: JS_ROUTER_OUTLET,
  testCommand: jsTestCommand,
  projectCommands: jsProjectCommands,
  language: "typescript",
  ownObjectWords: OWN_OBJECT_WORDS,
  overloadedMembers: true,
  lexicalClassRanges: true,
  statesModuleNames: true,
  statesServerListens: true,
  directoryIndexStems: ["index"],
  callPathsFromHead: true,
  collectionElementOf: collectionElementText,
  // `const [club, player] = load()` over a declared `[Club, Player]`.
  tupleElementsOf: tupleElementsText,
  // `await repo.all()` holds the `Club[]` a declared `Promise<Club[]>` resolves to.
  asyncResultTypes: ["Promise"],
  family: "script",
  // `import assert from "assert"` is Node's, never a project file of that name.
  importedFile: jsImportedFile,
  // …and `import { basename } from "path"` binds no project file's `basename`.
  standardImport: isNodeBuiltinImport,
  foreignImportTarget: apexImportTarget,
  packageManagers: [npmPackageManager],
  packageEcosystems: ["npm"],
  // `process.env.X` / `import.meta.env.X` bases; `.env` files are never read.
  serviceConfig: jsServiceConfig,
  parsing: "tree-sitter",
  readInRust: "file-javascript",
  extensions: [".ts", ".tsx", ".mts", ".cts", ".vue", ".svelte", ".astro"],
  componentExtensions: COMPONENT_EXTENSIONS,
  // Markdown pages under a `pages/` folder: not every README.
  // Only where the project's framework routes them: Astro and vite-plugin-pages take `.md`
  // and `.mdx`, Next with MDX takes `.mdx`.
  pathScopedExtensions: [
    { extensions: [".md", ".mdx"], under: ["pages"], packageJsonMatches: /"(?:astro|vite-plugin-pages)"\s*:/ },
    { extensions: [".mdx"], under: ["pages"], packageJsonMatches: /"(?:@next\/mdx|@mdx-js\/[^"]+)"\s*:/ },
  ],
  // `*.d.ts` (`*.d.cts`, `*.d.mts`) is skipped as compiler output, except in a hand-written types package.
  readmitFiles: [{ marker: "package.json", pattern: "**/*.d.{ts,cts,mts}", markerIs: isTypesOnlyPackage }],
  // A field is only reached through the instance (`this.x`); a bare name never is one.
  explicitSelfMembers: true,
  // `function run(save) { save() }` calls the parameter, never the module's `save`; a class declared in a function is its own.
  lexicalCallScope: true,
  moduleLocalsInScope: true,
  candidateTypeUnions: true,
  // `new Map()` in a module is the global unless `Map` is imported; Nuxt and unplugin-auto-import make exports global.
  importsBindNames: JS_IMPORTS_BIND_NAMES,
  platformSuffixes: JS_PLATFORM_SUFFIXES,
  grammar: {
    variants: { typescript: { pkg: "tree-sitter-typescript", wasm: "tree-sitter-typescript.wasm" }, tsx: { pkg: "tree-sitter-typescript", wasm: "tree-sitter-tsx.wasm" } },
    keyForFile: (filePath) =>
      filePath.endsWith(".tsx") || filePath.endsWith(".jsx") ? "tsx" : "typescript",
  },
  testFilePatterns: JS_TEST_PATTERNS,
  folderRoleRoots: JS_FOLDER_ROLE_ROOTS,
  testSubjectAffixes: { suffixes: [".cy", "_spec", "-spec", "_test", "-test"] },
  builtinMembers: JS_BUILTIN_MEMBERS,
  untypedReceiverMembers: JS_DOM_MEMBERS,
  frameworkImportHints: NPM_FRAMEWORK_HINTS,
  // Family plugin: npm-ecosystem framework rules ride on the typescript
  // manifest only, so the registry sees each rule exactly once.
  frameworkRules: javascriptFrameworkRules,
  activationFiles: ["package.json"],
  // Files that mark a sub-project root (core's project detector); a lower `priority` wins a directory holding several kinds.
  projectMarkers: [
    { pattern: "**/package.json", kind: "node", priority: 170 },
  ],
};

export const javascriptManifest: LanguagePluginManifest = {
  docComments: C_STYLE_DOCS,
  migrationFiles: jsMigrationFiles,
  blockingCalls: /^(?:(?:fs|child_process)\.)?(?:readFileSync|writeFileSync|appendFileSync|readdirSync|statSync|existsSync|mkdirSync|copyFileSync|execSync|execFileSync|spawnSync)$/,
  routerOutlet: JS_ROUTER_OUTLET,
  testCommand: jsTestCommand,
  language: "javascript",
  ownObjectWords: OWN_OBJECT_WORDS,
  lexicalClassRanges: true,
  statesModuleNames: true,
  statesServerListens: true,
  directoryIndexStems: ["index"],
  shebangInterpreter: /^(?:node(?:js)?|tsx|ts-node|bun|deno)$/,
  shebangInterpreterNames: ["node", "nodejs", "tsx", "ts-node", "bun", "deno"],
  callPathsFromHead: true,
  collectionElementOf: collectionElementText,
  // `const [club, player] = load()` over a declared `[Club, Player]`.
  tupleElementsOf: tupleElementsText,
  // `await repo.all()` holds the `Club[]` a declared `Promise<Club[]>` resolves to.
  asyncResultTypes: ["Promise"],
  family: "script",
  // `import assert from "assert"` is Node's, never a project file of that name.
  importedFile: jsImportedFile,
  // …and `import { basename } from "path"` binds no project file's `basename`.
  standardImport: isNodeBuiltinImport,
  foreignImportTarget: apexImportTarget,
  // Any parameter may be left out (it is `undefined`) and extra arguments are ignored.
  callArity: { missingAllowed: true, extraAllowed: true },
  // A package's `bin/` scripts, when its package.json declares `bin` — or, with none, when source
  // sits beside it (a `bin/club.js` the scripts or a shebang run, requiring `../src/engine`).
  sourceDirs: [
    { dir: "bin", marker: "package.json", markerMatches: /"bin"\s*:/ },
    { dir: "bin", marker: "package.json", requiresAnyOf: ["src", "lib", "app", "server", "index.js", "index.ts"], directOnly: true },
  ],
  packageEcosystems: ["npm"],
  // `process.env.X` / `import.meta.env.X` bases; `.env` files are never read.
  serviceConfig: jsServiceConfig,
  parsing: "tree-sitter",
  readInRust: "file-javascript",
  extensions: [".js", ".jsx", ".mjs", ".cjs"],
  componentExtensions: COMPONENT_EXTENSIONS,
  // A field is only reached through the instance (`this.x`); a bare name never is one.
  explicitSelfMembers: true,
  // `function run(save) { save() }` calls the parameter, never the module's `save`; a class declared in a function is its own.
  lexicalCallScope: true,
  moduleLocalsInScope: true,
  candidateTypeUnions: true,
  // `new Map()` in a module is the global unless `Map` is imported; Nuxt and unplugin-auto-import make exports global.
  importsBindNames: JS_IMPORTS_BIND_NAMES,
  platformSuffixes: JS_PLATFORM_SUFFIXES,
  grammar: { variants: { javascript: { pkg: "tree-sitter-javascript", wasm: "tree-sitter-javascript.wasm" } } },
  testFilePatterns: JS_TEST_PATTERNS,
  folderRoleRoots: JS_FOLDER_ROLE_ROOTS,
  testSubjectAffixes: { suffixes: [".cy", "_spec", "-spec", "_test", "-test"] },
  builtinMembers: JS_BUILTIN_MEMBERS,
  untypedReceiverMembers: JS_DOM_MEMBERS,
  frameworkImportHints: NPM_FRAMEWORK_HINTS,
};
