/**
 * Path-matching helpers shared by core and the plugins (leaf module — no
 * imports). Home of the "pick the candidate whose path shares the longest
 * prefix with a reference file" tie-break used wherever several same-named
 * artifacts (classes, views) exist across vendored copies or sibling webapps.
 */

/** A `::` path of two or more names (`league::Player`, no leading `::`, no spaces): a namespace path to a type. */
export function isNamespacePath(text: string): boolean {
  return /^[A-Za-z_]\w*(?:::[A-Za-z_]\w*)+$/.test(text);
}

/** A path through a standard library's namespace (`std::`, `boost::`): never a project class. */
export function inStandardNamespace(path: string): boolean {
  return /^(?:std|boost)::/.test(path);
}

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * States `ClassInfo.idPath` for every class whose label is a path (`Left::Builder`, a compact Ruby
 * `League::Table`, a Perl package, a Swift nested type): the id spells the path with `.` like every language,
 * the label keeps its `::`. A label that is no path states nothing.
 */
export function statePathIds(classes: readonly { name: string; idPath?: string }[]): void {
  for (const cls of classes) if (/^\w+(?:::\w+)+$/.test(cls.name)) cls.idPath = cls.name.replace(/::/g, ".");
}

/** `s` with every `<…>` type-argument list removed, however deeply nested (`Map<K, List<V>>` → `Map`); innermost
 *  lists go first, so no `<` or `>` of a balanced list survives. */
export function stripTypeArguments(s: string): string {
  for (let prev = ""; prev !== s; ) {
    prev = s;
    s = s.replace(/<[^<>]*>/g, "");
  }
  return s;
}

/** `s` without its trailing slashes (`a/b//` → `a/b`); a char scan, so a long run of slashes costs nothing. */
export function trimTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47 /* / */) end--;
  return end === s.length ? s : s.slice(0, end);
}

/**
 * `s` with every balanced `<…>` group removed, nesting included
 * (`Dictionary<string, List<int>>` → `Dictionary`); an unclosed `<` and
 * everything after it is dropped too.
 */
export function stripAngleGroups(s: string): string {
  if (!s.includes("<")) return s;
  let out = "";
  let depth = 0;
  for (const ch of s) {
    if (ch === "<") depth++;
    else if (ch === ">" && depth > 0) depth--;
    else if (depth === 0) out += ch;
  }
  return out;
}

/**
 * A relative module written as dots and a dotted name — Python's
 * `from .graph import x`, `from ..utils.text import y` — as the relative path
 * a resolver can join: `.graph` → `./graph`, `..utils.text` → `../utils/text`,
 * `...` → `../..`. The first dot is the importer's own package, each further
 * dot one package up. Anything already in path form (`./x`, `../x`, `.`,
 * `..`) comes back unchanged; no JS-family specifier has this shape, since a
 * relative path there must continue with `/`. Joined as written, `.graph`
 * named a file literally called `.graph`, and every call through a relative
 * Python import went unresolved.
 */
export function relativeModulePath(spec: string): string {
  // A bundler's query or fragment (`./pitch.js?raw`, `./icon.svg?url#a`) is no part of the file's name.
  // Searched from the last `/` on: a pattern anchored at the end would be retried from every `#` of a long run of them.
  if (spec.startsWith(".")) {
    const name = spec.lastIndexOf("/") + 1;
    const cut = spec.slice(name).search(/[?#]/);
    if (cut >= 0) spec = spec.slice(0, name + cut);
  }
  const m = /^(\.+)([A-Za-z_][\w.]*)?$/.exec(spec);
  if (!m) return spec;
  const ups = m[1]!.length - 1;
  const prefix = ups === 0 ? "." : Array.from({ length: ups }, () => "..").join("/");
  return m[2] ? `${prefix}/${m[2].replace(/\./g, "/")}` : prefix;
}

/** Extension (lowercase, no dot) → language family, from every manifest's
 *  `family`. Pushed by the registry: this module is a leaf that plugin code
 *  imports, so it cannot import the registry without closing an ESM cycle. */
let EXT_FAMILY: ReadonlyMap<string, string> = new Map();

export function registerExtensionFamilies(families: ReadonlyMap<string, string>): void {
  EXT_FAMILY = families;
}

let FRAGMENT_EXTENSIONS: ReadonlyMap<string, ReadonlySet<string>> = new Map();

/** Per language family, the extensions of fragment files its includes name (`includedFragments`): `.def`, `.inc`. */
export function registerFragmentExtensions(byFamily: ReadonlyMap<string, ReadonlySet<string>>): void {
  FRAGMENT_EXTENSIONS = byFamily;
}

/** Whether `ext` (with its dot) is a fragment extension an include of `family` may name. */
export function isFragmentExtension(family: string | null, ext: string): boolean {
  return !!family && !!ext && (FRAGMENT_EXTENSIONS.get(family)?.has(ext.toLowerCase()) ?? false);
}

/** Language family of a file by extension — bare-name import resolution only
 *  trusts candidates in the importer's own family (`uses X` never imports a
 *  .js file; a doc-generator TOC stub must not shadow a Pascal unit). */
export function extensionFamily(path: string): string | null {
  const dot = path.lastIndexOf(".");
  if (dot < 0) return null;
  return EXT_FAMILY.get(path.slice(dot + 1).toLowerCase()) ?? null;
}

/** Join a directory and a relative path, resolving `.` and `..` segments, posix-style; a `..` above the root stays there. */
export function normalizeJoin(dir: string, rel: string): string {
  const out: string[] = [];
  for (const part of `${dir}/${rel}`.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

/** The folder of a file, "" at the root. */
export const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/** How many leading folders two folder paths share. */
export function sharedFolders(a: string, b: string): number {
  const x = a.split("/");
  const y = b.split("/");
  let n = 0;
  while (n < x.length && n < y.length && x[n] === y[n]) n++;
  return n;
}

/**
 * The folders of a file's path from its own folder up to the root, innermost first, the root as `""`
 * (`a/b/c.gd` → `a/b`, `a`, ``). A file at the root yields only `""`.
 */
export function* ancestorDirs(file: string): Generator<string> {
  let dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
  for (;;) {
    yield dir;
    if (!dir) return;
    dir = dir.includes("/") ? dir.slice(0, dir.lastIndexOf("/")) : "";
  }
}

/** Character-level common-prefix length of two paths. */
export function commonPrefixLength(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  let i = 0;
  while (i < max && a[i] === b[i]) i++;
  return i;
}

/** The candidate whose path shares the longest prefix with `from` (first wins ties). */
export function pickByPathAffinity<T>(
  candidates: readonly T[],
  pathOf: (c: T) => string,
  from: string,
): T | null {
  let best: T | null = null;
  let bestScore = -1;
  for (const c of candidates) {
    const score = commonPrefixLength(pathOf(c), from);
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

/**
 * Resolve a server-rendered view path (`/account/details`) to the project file
 * whose path ends with it — with its own extension when the view carries none
 * (`…/WEB-INF/views/account/details.jsp`). The view-resolver prefix is config
 * that never appears in the project tree, so only the suffix can match.
 * Several webapps may hold a view of the same name; the candidate sharing the
 * longest path prefix with `fromFile` wins.
 */
export function resolveViewBySuffix(
  spec: string,
  candidates: Iterable<string>,
  fromFile: string,
): string | null {
  const rel = spec.replace(/\\/g, "/").replace(/^\/+/, "");
  // `(\.\w+)+` (not a single `\.\w+`): view files routinely carry compound
  // extensions — `catalog.blade.php`, `page.html.twig` — and the view name
  // never includes them.
  const suffixRe = /\.\w+$/.test(rel)
    ? new RegExp(`(^|/)${escapeRegex(rel)}$`)
    : new RegExp(`(^|/)${escapeRegex(rel)}(\\.\\w+)+$`);
  let best: string | null = null;
  let bestScore = -1;
  for (const f of candidates) {
    if (!suffixRe.test(f.replace(/\\/g, "/"))) continue;
    const score = commonPrefixLength(f, fromFile);
    if (score > bestScore) {
      bestScore = score;
      best = f;
    }
  }
  return best;
}
