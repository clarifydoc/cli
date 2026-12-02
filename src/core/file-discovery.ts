import { closeSync, existsSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from "fs";
import { byOrdinal } from "./ordinal.js";
import { basename, dirname, relative, resolve, sep } from "path";
import { glob, LinkedFiles } from "./glob.js";
import type { Language } from "../types/analysis.js";
import { EXTENSION_TO_LANGUAGE, getLanguageForFile, getLanguageForShebang } from "../parsers/language-map.js";
import { CODE_LANGUAGES, FRAGMENT_CLAIMS, NAMED_FILE_LANGUAGE, PACKAGE_ROOTS, PATH_SCOPED_EXTENSIONS, READMIT_FILES, SHEBANG_EXTRA_SCRIPT_DIRS, SHEBANG_INTERPRETERS, SOURCE_DIRS, UNCLAIMED_CODE_EXTENSIONS } from "../extractors/registry.js";
import { loadIgnorePatterns, isIgnored, ignoredDirectories } from "./clarifydoc-ignore.js";
import { ensureLanguagesLoaded, preprocessFile } from "../extractors/registry.js";
import { claimedFragments, fragmentClaim, isFragmentCandidate } from "./fragment-files.js";

/**
 * Files that hold secrets by their kind — skipped silently and reported
 * separately. Basename-targeted regexes, so a key file deep in the tree is
 * still excluded.
 */
const SENSITIVE_FILES: ReadonlyArray<RegExp> = [
  /(^|[\\/])\.(env|envrc)(\.|$)/i,
  /\.(pem|key|p12|pfx|cert|crt|der|p8)$/i,
  /(id_rsa|id_dsa|id_ecdsa|id_ed25519)(\.pub)?$/,
  /(\.netrc|\.pgpass|\.htpasswd)$/i,
];

/**
 * Words that make a DATA file suspect (`secrets.yaml`, `credentials.json`,
 * `token.xml`). Not applied to code: `password-reset.controller.ts` and
 * `token-count-utils.ts` are source, and a hardcoded secret inside source is
 * the security scanner's to find (and mask), not a reason to hide the file.
 */
const SENSITIVE_NAMES: ReadonlyArray<RegExp> = [
  /\b(credential|secret|passwd|password|token|private_key)s?\b/i,
  /(aws_credentials|gcloud_credentials|service[._-]account)/i,
];

/** A directory that holds credentials by its name alone: `secrets/`, `credentials/`, `private_keys/`. */
const SENSITIVE_DIR = /^\.?(?:credential|secret|private_key)s?$/i;

/** A component's template (`manage-user-tokens.component.html`): the screen of a flow, not a store of what it handles. */
const PAGE_TEMPLATE = /\.(?:component|page|view|modal|dialog|partial)\.(?:html?|hbs|handlebars|erb|cshtml|razor|jspx?|liquid|twig|mustache|njk|ejs|pug)$/i;

/** Markup named for one secret (an Angular `password.html` beside its `password.ts`) is a page; `passwords.html` may be an export of them. */
const SINGULAR_MARKUP = /^(?!.*\b(?:credential|secret|passwd|password|token)s\b)[^/]*\.(?:html?|hbs|handlebars|erb|cshtml|razor|jspx?|liquid|twig|mustache|njk|ejs|pug)$/i;

/**
 * Whether a path looks like it holds a credential. A `.env`, a key or a
 * certificate never is read, whatever it is; a file named `secret`/`password`/
 * `token`/… is skipped only when it is data, not code (see {@link SENSITIVE_NAMES}).
 * Without a language the name rule always applies.
 *
 * @param relativePath - Posix path relative to the project root
 * @param language - The language discovery mapped the file to
 */
export function isSensitive(relativePath: string, language?: Language): boolean {
  if (SENSITIVE_FILES.some((p) => p.test(relativePath))) return true;
  if (language && CODE_LANGUAGES.has(language)) return false;
  const segments = relativePath.split(/[\\/]/);
  if (segments.slice(0, -1).some((d) => SENSITIVE_DIR.test(d))) return true;
  const base = segments[segments.length - 1]!;
  if (PAGE_TEMPLATE.test(base) || SINGULAR_MARKUP.test(base)) return false;
  // `password-reset.html`, `forgot_password.json`: a flow about a password, not one stored. The file's
  // own name decides — a migration directory named `…_password-reset-token/` holds a schema change.
  const name = base.replace(PASSWORD_FLOW, "");
  return SENSITIVE_NAMES.some((p) => p.test(name));
}

/** A password named with what is done to it — a page, a template, its strings. */
const PASSWORD_FLOW = /\b(?:reset|forgot|forgotten|change|update|recover|recovery|confirm|new|set)[-_ ]?passwords?\b|\bpasswords?[-_ ]?(?:reset|forgot|change|changed|update|recovery|policy|strength|expired)\b/gi;


/** Files that make a directory a project its build tool builds. */
const PROJECT_MANIFEST = /^(?:package\.json|pom\.xml|build\.gradle(?:\.kts)?|settings\.gradle(?:\.kts)?|build\.sbt|CMakeLists\.txt|Makefile|Cargo\.toml|go\.mod|composer\.json|Gemfile|mix\.exs|pyproject\.toml|setup\.py|pubspec\.yaml|[^/]+\.(?:csproj|fsproj|vbproj|sln))$/i;

const manifestCache = new Map<string, boolean>();
function holdsManifest(dir: string): boolean {
  let hit = manifestCache.get(dir);
  if (hit === undefined) {
    try {
      hit = readdirSync(dir).some((name) => PROJECT_MANIFEST.test(name));
    } catch {
      hit = false;
    }
    manifestCache.set(dir, hit);
  }
  return hit;
}

/**
 * A `build/` directory a build tool writes: at the root, or beside the project's
 * manifest — unless it is a project itself (a NUKE / Cake build project with
 * its own `.csproj`). A `build` package deep in a source tree is source.
 */
function buildOutput(root: string, dir: string): boolean {
  if (basename(dir).toLowerCase() !== "build") return false;
  if (holdsManifest(dir)) return false;
  const parent = dirname(dir);
  return parent === root || holdsManifest(parent);
}

export const DEFAULT_IGNORE = [
  "**/node_modules/**",
  // ClarifyDoc's own output, when it is written into the project.
  "**/.clarifydoc/**",
  "**/dist/**",
  "**/build/**",
  "**/out/**",
  "**/.git/**",
  "**/bin/**",
  "**/obj/**",
  "**/__pycache__/**",
  "**/.venv/**",
  "**/venv/**",
  // Installed Python packages under a virtualenv of any other name (`env/`,
  // conda envs) — the node_modules of Python.
  "**/site-packages/**",
  "**/bower_components/**",
  "**/vendor/**",
  "**/target/**",
  "**/Pods/**",
  "**/*.min.js",
  "**/*.bundle.js",
  "**/*.d.ts",
];

/**
 * The default ignores that skip a directory by a build-output name — which,
 * below a plugin's `packageRoots` (`src/main/java/`), is a package like any
 * other: `com/example/league/vendor/` is source there.
 */
const PACKAGE_NAMED_IGNORES: ReadonlyMap<string, string> = new Map(
  ["target", "out", "bin", "obj", "dist", "vendor"].map((name) => [name, `**/${name}/**`]),
);

/**
 * A source file discovery decided to analyze, with the language its extension
 * maps to.
 */
export interface DiscoveredFile {
  absolutePath: string;
  relativePath: string;
  language: Language;
}

/** Files to analyze plus what was deliberately skipped, so the CLI can report it. */
export interface DiscoveryResult {
  files: DiscoveredFile[];
  /** Files matching a sensitive-name pattern (.env, *.pem, id_rsa, ...). Skipped silently. */
  skippedSensitive: string[];
  /**
   * Symlinked source paths that were not read: the link leaves the project
   * root, dangles, or names something other than a regular file.
   */
  skippedSymlinks: string[];
  /** Files of a known code language no plugin claims, by path (see `core/unread-code.ts`); filtered for ignored folders. */
  unreadCode: string[];
}

/**
 * Filters for `discoverFiles`: extra include/exclude globs (relative to the
 * root) and a cap on how many files to return.
 */
export interface DiscoveryOptions {
  include?: string[];
  exclude?: string[];
  maxFiles?: number;
}

/**
 * Discover all analyzable source files in a project directory.
 *
 * Applies (in order): a glob walk with DEFAULT_IGNORE → symlink containment →
 * sensitive-file filter → .clarifydocignore gitignore semantics. Sensitive
 * files and refused symlinks are surfaced separately rather than dropped
 * silently so users can see what was excluded.
 *
 * Linked directories are never descended (see `glob.ts`); a linked file is
 * read only when it resolves to a regular file inside the root, so the alias
 * behaves as before while a link out of the tree reads nothing.
 */
/**
 * Every `SOURCE_DIRS` marker under the root, each searched with the default
 * ignores minus those that would hide the marker itself (`**\/bin/**` for
 * `bin/dune`). One walk serves them all: it drops only the ignores some marker
 * needs gone, and a hit of a marker that keeps such an ignore is checked
 * against it here. Falls back to a walk per marker when a dropped ignore is not
 * a plain `**\/<dir>/**`.
 */
async function findMarkers(
  root: string,
  ignore: readonly string[],
  prune: (dir: string) => boolean,
): Promise<Array<{ dir: string; marker: string; markerMatches?: RegExp; requiresAnyOf?: readonly string[]; directOnly?: true; markers: string[] }>> {
  const stem = (p: string) => p.replace(/^\*\*\//, "").replace(/\/\*\*$/, "");
  const own = SOURCE_DIRS.map((s) => ({ ...s, ignore: ignore.filter((p) => !s.marker.startsWith(stem(p) + "/")) }));
  const shared = ignore.filter((p) => own.every((s) => s.ignore.includes(p)));
  const dropped = ignore.filter((p) => !shared.includes(p));
  const plainDir = /^\*\*\/[^*?[\]{}()!/]+\/\*\*$/;
  if (!dropped.every((p) => plainDir.test(p))) {
    const out = [];
    for (const s of own) out.push({ ...s, markers: await glob(`**/${s.marker}`, { cwd: root, ignore: s.ignore, prune }) });
    return out;
  }
  const hits = await glob([...new Set(own.map((s) => `**/${s.marker}`))], { cwd: root, ignore: shared, prune });
  return own.map((s) => {
    // The ignores this marker keeps that the shared walk did not apply.
    const keep = dropped.filter((p) => s.ignore.includes(p)).map((p) => `/${stem(p)}/`);
    // A marker may be a glob (`*.gemspec`): `*` is any run of characters inside one segment.
    const named = new RegExp(`(?:^|/)${s.marker.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")}$`);
    const markers = hits.filter((h) => named.test(h) && !keep.some((seg) => `/${h}`.includes(seg)));
    return {
      dir: s.dir,
      marker: s.marker,
      ...(s.markerMatches ? { markerMatches: s.markerMatches } : {}),
      ...(s.requiresAnyOf ? { requiresAnyOf: s.requiresAnyOf } : {}),
      ...(s.directOnly ? { directOnly: true as const } : {}),
      markers,
    };
  });
}

export async function discoverFiles(
  projectRoot: string,
  options: DiscoveryOptions = {},
): Promise<DiscoveryResult> {
  const root = resolve(projectRoot);

  const sourcePatterns = [
    ...Object.keys(EXTENSION_TO_LANGUAGE).map((ext) => `**/*${ext}`),
    // Path-scoped extensions (Markdown under `pages/`): not every `*.md`.
    ...PATH_SCOPED_EXTENSIONS.map((r) => r.glob),
    // Source files a plugin claims by basename (Play `conf/routes`, shell
    // `.bashrc`). A leading-dot name is path-scoped: the pattern is `**/.bashrc`,
    // which beats glob's default `dot: false`, without admitting every hidden file.
    ...[...NAMED_FILE_LANGUAGE.keys()].map((name) => `**/${name}`),
    // Fragments a plugin reads only where something includes them (`.def` tables): listed here, claimed after the walk.
    ...[...FRAGMENT_CLAIMS.keys()].map((ext) => `**/*${ext}`),
    // Code no plugin reads: matched by the same walk, only to be counted.
    ...(UNCLAIMED_CODE_EXTENSIONS.size > 0 ? [`**/*{${[...UNCLAIMED_CODE_EXTENSIONS.keys()].join(",")}}`] : []),
  ];
  const patterns = options.include?.length ? options.include : sourcePatterns;
  // `build/` is decided per directory (`buildOutput`), not by name: a Java package or a
  // build project of its own may be called that.
  const ignore = [...DEFAULT_IGNORE.filter((p) => p !== "**/build/**"), ...(options.exclude ?? [])];
  const ignorePatterns = loadIgnorePatterns(root);
  const pruneIgnored = ignoredDirectories(root, ignorePatterns);
  // A directory named like build output below a package root: the walk still
  // skips it (the ignore), and it is read on its own below.
  const packaged = new Set<string>();
  const prune = (dir: string): boolean => {
    if (pruneIgnored?.(dir) || buildOutput(root, dir)) return true;
    if (PACKAGE_ROOTS.length > 0 && ignore.includes(PACKAGE_NAMED_IGNORES.get(basename(dir).toLowerCase()) ?? "")) {
      const rel = relative(root, dir).split(sep).join("/") + "/";
      if (PACKAGE_ROOTS.some((re) => re.test(rel))) packaged.add(rel.slice(0, -1));
    }
    return false;
  };

  // Not following links, the walk would drop every linked file; list them
  // and decide per link below. `dot` stays false: only named-file patterns that
  // themselves start with `.` (above) admit those basenames.
  const links = new LinkedFiles();
  const entries = await glob(patterns, {
    cwd: root,
    ignore,
    // Legacy Windows codebases (Delphi, VB) ship UNIT1.PAS / FORM1.DFM —
    // match extensions case-insensitively or a third of such repos vanishes.
    caseSensitiveMatch: false,
    links,
    prune,
  });

  // Packages named like build output (`src/main/java/…/league/vendor/`), read
  // with those names' ignores lifted. Nested ones come with the outermost.
  if (!options.include?.length && packaged.size > 0) {
    const seen = new Set(entries);
    const named = new Set(PACKAGE_NAMED_IGNORES.values());
    const lifted = [...DEFAULT_IGNORE.filter((p) => p !== "**/build/**" && !named.has(p)), ...(options.exclude ?? [])];
    const dirs = [...packaged].sort(byOrdinal);
    for (const dir of dirs.filter((d) => !dirs.some((o) => d.startsWith(o + "/")))) {
      const inner = await glob(patterns, { cwd: resolve(root, dir), ignore: lifted, caseSensitiveMatch: false, links, prune });
      for (const e of inner) {
        const path = `${dir}/${e}`;
        if (!seen.has(path)) { seen.add(path); entries.push(path); }
      }
    }
  }

  // A skipped directory a plugin says holds source (`bin/` with a `dune`
  // file, or beside a `META6.json`): read it too, with the default ignores below it.
  if (!options.include?.length && SOURCE_DIRS.length > 0) {
    const seen = new Set(entries);
    const dirs = new Set<string>();
    const directDirs = new Set<string>();
    const fullDirs = new Set<string>();
    for (const { dir, marker, markerMatches, requiresAnyOf, directOnly, markers } of await findMarkers(root, ignore, prune)) {
      for (const m of markers) {
        if (markerMatches && !markerMatches.test(readText(resolve(root, m)))) continue;
        // The marker's own segments come off the hit; what is left is the directory beside it.
        const parent = m.split("/").slice(0, -marker.split("/").length).join("/");
        if (requiresAnyOf && !requiresAnyOf.some((p) => existsSync(resolve(root, parent, p)))) continue;
        const found = parent ? `${parent}/${dir}` : dir;
        dirs.add(found);
        // Another marker admitting the same directory in full wins over the scripts-only one.
        if (!directOnly) {
          fullDirs.add(found);
          directDirs.delete(found);
        } else if (!fullDirs.has(found)) directDirs.add(found);
      }
    }
    for (const dir of dirs) {
      const inner = await glob(patterns, { cwd: resolve(root, dir), ignore, caseSensitiveMatch: false, links, prune });
      for (const e of inner) {
        // A directory a manifest admits for its scripts only: nothing below it.
        if (directDirs.has(dir) && e.includes("/")) continue;
        const path = `${dir}/${e}`;
        if (!seen.has(path)) { seen.add(path); entries.push(path); }
      }
    }
  }

  // Files a default ignore skips that a plugin's marker says are source (a hand-written types package).
  if (!options.include?.length) {
    const seen = new Set(entries);
    for (const rule of READMIT_FILES) {
      const lifted = ignore.filter((p) => p !== rule.pattern);
      for (const m of await glob(`**/${rule.marker}`, { cwd: root, ignore: lifted, caseSensitiveMatch: false, links, prune })) {
        if (!rule.markerIs(readText(resolve(root, m)))) continue;
        const dir = m.slice(0, m.length - rule.marker.length).replace(/\/$/, "");
        for (const e of await glob(rule.pattern, { cwd: resolve(root, dir || "."), ignore: lifted, caseSensitiveMatch: false, links, prune })) {
          const path = dir ? `${dir}/${e}` : e;
          if (!seen.has(path)) { seen.add(path); entries.push(path); }
        }
      }
    }
  }

  const skippedSymlinks: string[] = [];
  let realRoot: string | undefined;

  // Extension-less scripts whose `#!` line names an interpreter a plugin declares.
  const shebangLanguage = new Map<string, Language>();
  if (!options.include?.length && SHEBANG_SCRIPT_GLOBS.length > 0) {
    const seen = new Set(entries);
    const lifted = ignore.filter((p) => p !== "**/bin/**");
    const scriptLinks = new LinkedFiles();
    for (const e of await glob(SHEBANG_SCRIPT_GLOBS, { cwd: root, ignore: lifted, links: scriptLinks, prune })) {
      const name = e.slice(e.lastIndexOf("/") + 1);
      if (seen.has(e) || name.includes(".") || SCRIPT_CREDENTIAL_NAME.test(name) || isSensitive(e)) continue;
      const abs = resolve(root, e);
      // Only a regular file is read as a script; a linked one is recorded where it would have been refused or read.
      if (scriptLinks.has(abs)) {
        realRoot ??= realpathSync(root);
        if (refusedScriptLink(abs, realRoot)) skippedSymlinks.push(e);
        continue;
      }
      const language = shebangScriptLanguage(abs);
      if (!language) continue;
      shebangLanguage.set(e, language);
      seen.add(e);
      entries.push(e);
    }
  }

  const packageTexts = new Map<string, string>();
  let results: DiscoveredFile[] = [];
  const skippedSensitive: string[] = [];
  const unreadCode: string[] = [];
  const fragments: Array<{ relativePath: string; absolutePath: string; language: Language | null }> = [];

  const admit = (absolutePath: string, relativePath: string, language: Language): void => {
    if (!pathScopedAdmitted(root, relativePath, language, packageTexts)) return;
    if (isSensitive(relativePath, language)) {
      skippedSensitive.push(relativePath);
      return;
    }
    if (isIgnored(absolutePath, root, ignorePatterns)) return;
    results.push({ absolutePath, relativePath, language });
  };

  for (const relativePath of entries) {
    const absolutePath = resolve(root, relativePath);
    if (links.has(absolutePath)) {
      realRoot ??= realpathSync(root);
      if (!linksToFileInside(absolutePath, realRoot)) {
        skippedSymlinks.push(relativePath);
        continue;
      }
    }

    const language = getLanguageForFile(relativePath) ?? shebangLanguage.get(relativePath) ?? null;
    // A fragment is read only when an includer names it: held back until the walk has found the includers.
    if (isFragmentCandidate(relativePath)) {
      fragments.push({ relativePath, absolutePath, language });
      continue;
    }
    if (!language) {
      if (UNCLAIMED_CODE_EXTENSIONS.has(getExtension(relativePath)) && !isIgnored(absolutePath, root, ignorePatterns)) unreadCode.push(relativePath);
      continue;
    }
    admit(absolutePath, relativePath, language);
  }
  // The fragments an included-by rule claims are read as their plugin's language; the rest keep their extension's owner
  // (an `.inc` that holds PHP) or are no code (a `.def` module definition, a make `.inc`).
  if (fragments.length > 0) {
    const claimed = claimedFragments(root, fragments.map((f) => f.relativePath), results);
    for (const f of fragments) {
      // A fragment its owner reads (an `.inc` holding PHP) stays the owner's, whoever includes it.
      const owned = claimed.has(f.relativePath) && f.language !== null && (await ownerReads(f.language, f.absolutePath, f.relativePath));
      const language = claimed.has(f.relativePath) && !owned ? fragmentClaim(f.relativePath)!.language : f.language;
      if (language) admit(f.absolutePath, f.relativePath, language);
    }
  }

  // Sort for deterministic output
  results.sort((a, b) => byOrdinal(a.relativePath, b.relativePath));
  skippedSensitive.sort();
  skippedSymlinks.sort(byOrdinal);

  if (options.maxFiles && results.length > options.maxFiles) {
    results = results.slice(0, options.maxFiles);
  }

  return { files: results, skippedSensitive, skippedSymlinks, unreadCode: unreadCode.sort(byOrdinal) };
}

/** Whether the plugin that owns a file's extension reads it (its `preprocess` does not skip it). */
async function ownerReads(language: Language, absolutePath: string, relativePath: string): Promise<boolean> {
  const text = readText(absolutePath);
  if (!text) return false;
  await ensureLanguagesLoaded([language]);
  const outcome = await preprocessFile(language, text, relativePath, { absolutePath, projectRoot: "" });
  return !(outcome && "skip" in outcome);
}

/** Where an extension-less script is admitted: the root, the usual script directories and the ones a plugin names, at any depth. */
const SHEBANG_SCRIPT_DIRS: ReadonlySet<string> = new Set(["bin", "script", "scripts", ...SHEBANG_EXTRA_SCRIPT_DIRS]);
const SHEBANG_SCRIPT_GLOBS = SHEBANG_INTERPRETERS.length > 0 ? ["*", ...[...SHEBANG_SCRIPT_DIRS].map((d) => `**/${d}/*`)] : [];

/**
 * Whether discovery looks for an extension-less script at this path — the root or a script directory, a name
 * with no dot and nothing credential-like — before reading a byte of it.
 */
export function isShebangScriptPlace(relativePath: string): boolean {
  if (SHEBANG_SCRIPT_GLOBS.length === 0) return false;
  const slash = relativePath.lastIndexOf("/");
  const name = relativePath.slice(slash + 1);
  if (slash >= 0) {
    const dir = relativePath.slice(0, slash);
    if (!SHEBANG_SCRIPT_DIRS.has(dir.slice(dir.lastIndexOf("/") + 1))) return false;
  }
  return !!name && !name.includes(".") && !SCRIPT_CREDENTIAL_NAME.test(name) && !isSensitive(relativePath);
}

/**
 * The language discovery reads one extension-less file in, by the same rule as its script walk — where it
 * sits, its name and its `#!` line — or null when discovery would pass it over. For a caller that holds a
 * path rather than a walk (freshness naming a script added since an analysis, the working-tree parse of a
 * change). `text` judges a proposed version instead of the file on disk.
 */
export function shebangScriptAt(root: string, relativePath: string, text?: string): Language | null {
  if (!isShebangScriptPlace(relativePath)) return null;
  if (text === undefined) return shebangScriptLanguage(resolve(root, relativePath));
  return Buffer.byteLength(text) > MAX_SHEBANG_SCRIPT_BYTES ? null : shebangHeadLanguage(text.slice(0, 1024));
}

/** Names that look like credentials are never admitted as scripts, whatever their first line says. */
const SCRIPT_CREDENTIAL_NAME = /^id_|key|secret|token|passw|credential|htpasswd/i;

/** Largest script read as source; a bigger file with a `#!` line is data or generated. */
const MAX_SHEBANG_SCRIPT_BYTES = 512 * 1024;

/**
 * The language of a regular (not linked) file from its `#!` line; only the
 * first bytes are read to decide. Executability is not required: a checkout
 * on a filesystem without mode bits (or a zip) still holds the script, and a
 * `#!` line is the author saying what runs it.
 */
function shebangScriptLanguage(abs: string): Language | null {
  let fd: number | undefined;
  try {
    const st = lstatSync(abs);
    if (!st.isFile() || st.size > MAX_SHEBANG_SCRIPT_BYTES) return null;
    fd = openSync(abs, "r");
    const buf = Buffer.alloc(1024);
    const n = readSync(fd, buf, 0, 1024, 0);
    return shebangHeadLanguage(buf.subarray(0, n).toString("utf8"));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The language a script's first bytes name in its `#!` line, unless its first lines say it is generated. */
function shebangHeadLanguage(head: string): Language | null {
  if (!head.startsWith("#!")) return null;
  const lines = head.split(/\r?\n/);
  // A generated script (autoconf's `configure`, a build tool's wrapper) says so in its first lines.
  if (lines.slice(1, 6).some((l) => /\b(?:generated|auto-?generated)\b/i.test(l))) return null;
  return getLanguageForShebang(lines[0]!);
}

/**
 * A file claimed only through a path-scoped extension (Markdown under `pages/`) is read
 * when one matching rule's `packageJsonMatches` accepts the nearest `package.json` above it.
 * Any other file passes.
 */
function pathScopedAdmitted(root: string, relativePath: string, language: Language, cache: Map<string, string>): boolean {
  const lastDot = relativePath.lastIndexOf(".");
  const ext = lastDot < 0 ? "" : relativePath.slice(lastDot).toLowerCase();
  if (EXTENSION_TO_LANGUAGE[ext]) return true;
  const rules = PATH_SCOPED_EXTENSIONS.filter(
    (r) => r.language === language && r.extension === ext && relativePath.split("/").slice(0, -1).includes(r.under),
  );
  if (rules.length === 0) return true;
  if (rules.some((r) => !r.packageJsonMatches)) return true;
  let dir = relativePath.split("/").slice(0, -1);
  while (true) {
    const key = dir.join("/");
    let text = cache.get(key);
    if (text === undefined) {
      text = readText(resolve(root, key, "package.json"));
      cache.set(key, text);
    }
    if (text) return rules.some((r) => r.packageJsonMatches!.test(text));
    if (dir.length === 0) return false;
    dir = dir.slice(0, -1);
  }
}

function readText(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

/** True when `linkPath` resolves to a regular file under `realRoot` (itself resolved). */
function linksToFileInside(linkPath: string, realRoot: string): boolean {
  try {
    const target = realpathSync(linkPath);
    const prefix = realRoot.endsWith(sep) ? realRoot : realRoot + sep;
    if (!target.startsWith(prefix)) return false;
    return statSync(target).isFile();
  } catch {
    return false; // dangling link, or a loop the OS refuses to resolve
  }
}

/**
 * Whether a linked extension-less file in a script place is a refused script: a link that leaves the
 * root or dangles (its target never opened — the extension walk records those alike), or one inside the
 * root whose target's `#!` line names a declared interpreter. A linked directory, or an inside link to
 * something that is no script, was never a script to refuse.
 */
function refusedScriptLink(linkPath: string, realRoot: string): boolean {
  let target: string;
  try {
    target = realpathSync(linkPath);
    if (statSync(target).isDirectory()) return false;
  } catch {
    return true; // dangling link, or a loop the OS refuses to resolve
  }
  const prefix = realRoot.endsWith(sep) ? realRoot : realRoot + sep;
  if (!target.startsWith(prefix)) return true;
  return shebangScriptLanguage(target) !== null;
}

/** The lowercased extension including the dot, or empty when there is none. */
function getExtension(filePath: string): string {
  const lastDot = filePath.lastIndexOf(".");
  return lastDot >= 0 ? filePath.slice(lastDot).toLowerCase() : "";
}

/** Get unique extensions found in a directory (for framework detection) */
export async function getFileExtensions(
  projectRoot: string,
): Promise<Set<string>> {
  const files = await glob("**/*.*", {
    cwd: resolve(projectRoot),
    ignore: DEFAULT_IGNORE,
    deep: 3,
  });

  const extensions = new Set<string>();
  for (const f of files) {
    const ext = getExtension(f);
    if (ext) extensions.add(ext);
  }
  return extensions;
}
