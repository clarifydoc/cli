import type { Language } from "../types/analysis.js";
import { testSubjectAffixesFor } from "../extractors/registry.js";
import { factsFor } from "./plugin-facts.js";
import { getLanguageForFile } from "../parsers/language-map.js";

/**
 * Detects test files — unit, integration, and e2e specs — from their path.
 *
 * Two layers:
 *  - GENERIC patterns below cover cross-language conventions (test/spec
 *    directories, `*.test.*` / `*.spec.*` suffixes, Jest `__tests__/`,
 *    `cypress/`, `e2e/`). These apply to every language.
 *  - Per-language patterns come from each plugin's `meta.testFilePatterns`
 *    (e.g. Go `_test.go`, JS `*_spec.js` / `*.cy.ts`, Python `test_*.py`).
 *
 * Test files are excluded from route extraction: a Cypress `cy.get('button')`
 * or a Jest `request(app).get('/x')` must not surface as an inbound endpoint.
 */

/**
 * Cross-language test conventions that name a file or a harness, matched against the whole
 * `/`- or `\`-separated path.
 */
const GENERIC_TEST_PATTERNS: readonly RegExp[] = [
  // Jest layout: __tests__/ and __mocks__/ directories.
  /(^|[\\/])__tests__[\\/]/,
  /(^|[\\/])__mocks__[\\/]/,
  // Browser/e2e test harness directories.
  /(^|[\\/])cypress[\\/]/i,
  /(^|[\\/])e2e[\\/]/i,
  // Playwright's harness folders (`playwright/fixtures/api.ts`): its fixtures and page objects drive the app, they are no code of it.
  // The folder name alone is a package name in the library's own repository, so only a harness folder under it counts.
  /(^|[\\/])playwright[\\/](?:fixtures?|factories|tests?|specs?|e2e|support|pages|page-objects|utils|helpers)[\\/]/i,
  // `foo.test.ts`, `foo.spec.js` — the near-universal suffix convention.
  /\.(test|spec)\.[^.\\/]+$/i,
];

/**
 * The folder roles: a `test/`, `tests/`, `spec/` or `specs/` directory of the repository. Matched
 * only against `folderRolePrefix` — below a package root or a routing root the directory is a
 * package or URL segment, not a role.
 */
const FOLDER_TEST_PATTERN = /(^|[\\/])(?:tests?|specs?)[\\/]/i;

/**
 * The part of a path that holds folders of the repository: up to and including the language's
 * package root or routing root (`folderRoleRoots`, earliest end), the whole path when it has none.
 * Core never names a root; the plugin of the file's language does. Without a `language` the
 * file's extension says it.
 */
export function folderRolePrefix(filePath: string, language?: Language): string {
  const lang = language ?? getLanguageForFile(filePath) ?? undefined;
  if (!lang) return filePath;
  // A package root (`src/main/java/`) is a folder-role root too: below it every directory is a package segment.
  const { packageRoots = [], folderRoleRoots = [] } = factsFor(lang) ?? {};
  if (packageRoots.length + folderRoleRoots.length === 0) return filePath;
  const path = filePath.includes("\\") ? filePath.replace(/\\/g, "/") : filePath;
  let end = -1;
  for (const roots of [packageRoots, folderRoleRoots]) for (const re of roots) {
    const m = re.exec(path);
    if (m && (end < 0 || m.index + m[0].length < end)) end = m.index + m[0].length;
  }
  return end < 0 ? filePath : path.slice(0, end);
}

/** Per-language combined pattern lists, cached (generic ++ plugin-contributed). */
const combinedCache = new Map<Language | "<none>", readonly RegExp[]>();

/** The generic test-file patterns plus the language's own, merged once per language and cached. */
function patternsFor(language?: Language): readonly RegExp[] {
  const key = language ?? "<none>";
  let combined = combinedCache.get(key);
  if (!combined) {
    combined = language
      ? [...GENERIC_TEST_PATTERNS, ...(factsFor(language)?.testFilePatterns ?? [])]
      : GENERIC_TEST_PATTERNS;
    combinedCache.set(key, combined);
  }
  return combined;
}

/**
 * Folders (posix, from the analysis root) a language's manifest says hold test code (`collectTestDirectories`: a
 * harness crate). Set once per analysis run, before any file is read; empty otherwise.
 */
let projectTestDirectories: readonly string[] = [];

/** Declares the folders of the run in progress whose files are test code; an empty list clears them. */
export function setProjectTestDirectories(dirs: readonly string[]): void {
  projectTestDirectories = dirs;
}

/** The folders now declared (`setProjectTestDirectories`), for a caller that replaces them and restores them after. */
export function getProjectTestDirectories(): readonly string[] {
  return projectTestDirectories;
}

/** Runs `pass` with `dirs` as the declared folders and puts back those of before; without `dirs` they stay as they are. */
export function withProjectTestDirectories<T>(dirs: readonly string[] | undefined, pass: () => T): T {
  const before = projectTestDirectories;
  projectTestDirectories = dirs ?? before;
  try {
    return pass();
  } finally {
    projectTestDirectories = before;
  }
}

/** Whether the run's manifests declared the folder holding `filePath` test code (`setProjectTestDirectories`). */
export function inProjectTestDirectory(filePath: string): boolean {
  const path = filePath.includes("\\") ? filePath.replace(/\\/g, "/") : filePath;
  return projectTestDirectories.some((d) => path.startsWith(`${d}/`));
}

/**
 * True if `filePath` is a test file. Pass `language` to also apply that
 * language's plugin-declared patterns; omit it for a path-only (generic) check.
 */
export function isTestFile(filePath: string, language?: Language): boolean {
  if (projectTestDirectories.length > 0 && inProjectTestDirectory(filePath)) return true;
  for (const re of patternsFor(language)) {
    if (re.test(filePath)) return true;
  }
  // A folder role inside the prefix is one inside the whole path: only a path naming one pays for the roots.
  return FOLDER_TEST_PATTERN.test(filePath) && FOLDER_TEST_PATTERN.test(folderRolePrefix(filePath, language));
}

/** What a path is for, besides production code: the one answer `pathRole` gives. */
export type PathRole = "test" | "double" | "fixture" | "story" | "sample";

/** Story files by name (`club.stories.tsx`, `Club.story.vue`): a file-name convention, read on the whole path. */
const STORY_NAME = /\.(?:stories|story)\.[^.\\/]+$/i;
/** Folders of test doubles, matched on the folder-role prefix only (a `mocks` package below `src/main/java/` is no double). */
const FOLDER_DOUBLE = /(^|[\\/])(?:mocks?|fakes?|stubs?|__mocks__)[\\/]/;
/** Folders of test data, matched on the folder-role prefix only. */
const FOLDER_FIXTURE = /(^|[\\/])(?:tests?[\\/]fixtures|__fixtures__|__mocks__|testdata)[\\/]/;
/** Folders of examples, samples, demos and benchmarks, matched on the folder-role prefix only. */
const FOLDER_SAMPLE = /(^|[\\/])(?:examples?|samples?|demos?|bench)[\\/]/i;

const ROLE_FOLDERS: readonly (readonly [RegExp, PathRole])[] = [[FOLDER_DOUBLE, "double"], [FOLDER_FIXTURE, "fixture"], [FOLDER_SAMPLE, "sample"]];

/**
 * The one role of a path, first match: a story file by name, a test (`isTestFile`: file-name conventions on the
 * whole path, `test/`, `spec/` and the like on the folder-role prefix), then on the prefix only a test-double
 * folder, a fixture folder, an example/sample/demo/bench folder; null for production code. A folder segment inside
 * a package or a routing root (`pages/test/`, `com/example/demo/`) is no role.
 */
export function pathRole(filePath: string, language?: Language): PathRole | null {
  if (STORY_NAME.test(filePath)) return "story";
  if (isTestFile(filePath, language)) return "test";
  // A folder role inside the prefix is one inside the whole path: only a path naming one pays for the roots.
  for (const [re, role] of ROLE_FOLDERS) if (re.test(filePath) && re.test(folderRolePrefix(filePath, language))) return role;
  return null;
}

/** Whether the path is test code or a test double's or test data's (what a production caller must not reach by name alone). */
export function isTestSupport(filePath: string, language?: Language): boolean {
  const role = pathRole(filePath, language);
  return role === "test" || role === "double" || role === "fixture";
}

/** Whether the path is a test file or a story file (a story is demo code, no production caller). */
export function isTestOrStory(filePath: string, language?: Language): boolean {
  const role = pathRole(filePath, language);
  return role === "test" || role === "story";
}

/**
 * Whether the path sits in a test-data folder (`tests/fixtures`, `__fixtures__`, `__mocks__`, `testdata`) of the
 * repository. Such files define symbols that mimic real APIs by design: a heuristic (name-uniqueness) strategy must
 * never link production code into them; an explicit import still resolves.
 */
export function inFixtureFolder(filePath: string, language?: Language): boolean {
  return FOLDER_FIXTURE.test(filePath) && FOLDER_FIXTURE.test(folderRolePrefix(filePath, language));
}

/**
 * The stem of the file a test file tests, as its name says (`club_test.go`, `test_club.py`,
 * `ClubTest.java`, `club_spec.rb`, `club.test.ts` → `club` / `Club`): the cross-language
 * `.test` / `.spec`, then the language's own affixes (`testSubjectAffixes`), each stripped once,
 * longest first. A test file whose name carries no affix (`tests/club.rs`) names its subject by
 * its own stem. Null for a file that is no test file.
 */
export function testSubjectStem(filePath: string, language?: Language): string | null {
  if (!isTestFile(filePath, language)) return null;
  const base = filePath.slice(filePath.replace(/\\/g, "/").lastIndexOf("/") + 1);
  let stem = base.includes(".") ? base.slice(0, base.lastIndexOf(".")) : base;
  stem = stem.replace(/\.(?:test|spec)$/i, "");
  if (language) {
    const { prefixes, suffixes } = testSubjectAffixesFor(language);
    const prefix = [...prefixes].sort((a, b) => b.length - a.length).find((p) => stem.startsWith(p) && stem.length > p.length);
    if (prefix) stem = stem.slice(prefix.length);
    const suffix = [...suffixes].sort((a, b) => b.length - a.length).find((x) => stem.endsWith(x) && stem.length > x.length);
    if (suffix) stem = stem.slice(0, -suffix.length);
  }
  return stem || null;
}
