import { isSuppressed } from "./security-rules.js";
import type { SecurityIssue, Language } from "../types/analysis.js";
import { splitAllLines } from "../extractors/shared/source-lines.js";
import type { SecurityRule } from "../types/language-plugin.js";
import { pluginFor, securityRulesFor } from "../extractors/registry.js";
import { isTestFile } from "./test-file-detector.js";
import { cutText } from "./cut-text.js";

/**
 * Generic rules that apply to every language. Language-specific rules live
 * in each plugin's meta (`securityRules`); rule `priority` interleaves the
 * two sets deterministically (lower runs first), which also fixes the order
 * issues are reported in.
 */
/** Credential formats with a fixed shape (names for the message). */
export const SECRET_FORMATS: ReadonlyArray<readonly [string, RegExp]> = [
  ["AWS access key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/],
  ["GitLab token", /\bglpat-[A-Za-z0-9_-]{20,}\b/],
  ["Stripe live key", /\b[sr]k_live_[A-Za-z0-9]{20,}\b/],
  ["Slack token", /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["private key", /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?-----/],
  ["database password in a connection URL", /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqps?|mssql|sqlserver):\/\/[^\s:@/'"`]+:[^\s@/'"`]{3,}@/],
];

/** An assignment of a credential-named value: `password = "…"`, `apiKey: '…'`. */
const SECRET_ASSIGNMENT = /\b((?:password|passwd|pwd|secret|api[_-]?key|apikey|token|auth[_-]?token|private[_-]?key|client[_-]?secret)\w*\s*[=:]\s*)(['"`])([^'"`\n]{4,})\2/gi;

/**
 * Text with every credential it carries masked: the fixed-shape formats the
 * scanner knows (cloud keys, tokens, private key blocks, a password in a
 * connection URL) and the value of a credential-named assignment that is not
 * a placeholder. For text that leaves the machine; line structure is kept.
 */
export function maskSecrets(text: string): string {
  let out = text;
  for (const [, re] of SECRET_FORMATS) {
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
    out = out.replace(g, (m) => (/BEGIN .*PRIVATE KEY/.test(m) ? m.replace(/PRIVATE KEY.*$/, "PRIVATE KEY«redacted»") : m.replace(/(:\/\/[^:@\s]+:)[^@\s]+@/, "$1«redacted»@").replace(/^(?!.*«redacted»).+$/, "«redacted»")));
  }
  return out.replace(SECRET_ASSIGNMENT, (m, lhs: string, q: string, value: string) => (isPlaceholderSecret(`${lhs}${q}${value}${q}`) ? m : `${lhs}${q}«redacted»${q}`));
}

/**
 * The password of the first `scheme://user:password@` in `value`: the user runs
 * to the first `:`, the password from there to the `@`, neither crossing
 * whitespace. Index scans, so a long run of `://` costs nothing.
 */
function urlPassword(value: string): string | undefined {
  for (let s = value.indexOf("://"); s >= 0; ) {
    let e = s + 3;
    while (e < value.length && value[e] !== "@" && !/\s/.test(value[e]!)) e++;
    if (value[e] === "@") {
      const userinfo = value.slice(s + 3, e);
      const colon = userinfo.indexOf(":");
      if (colon > 0 && colon < userinfo.length - 1) return userinfo.slice(colon + 1);
      s = value.indexOf("://", s + 1);
    } else {
      // Every `://` before the stop ends at the same whitespace or end.
      s = value.indexOf("://", e);
    }
  }
  return undefined;
}

/** A `<x>` hole: some `<` with a `>` after it. */
function angleHole(s: string): boolean {
  const open = s.indexOf("<");
  return open >= 0 && s.indexOf(">", open + 1) >= 0;
}

/** A name without case and separators: `API_KEY`, `apiKey` and `api-key` fold alike. */
function foldName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Constant names that say their value is a credential: the generic rule's words, at the end of the leaf name. */
const SECRET_NAME = /(?:password|passwd|pwd|secret|api[_-]?key|apikey|token|auth[_-]?token|private[_-]?key|client[_-]?secret)$/i;

/** A URL (its password aside) or an absolute path: an endpoint base, never a credential. */
const ENDPOINT_VALUE = /^(?:[a-z][a-z0-9+.-]*:\/\/|\/)/i;

/** A namespaced identifier (`auth/fetchToken`, `club.token`): a key name a store or an event is addressed by. */
const NAMESPACED_NAME = /^[A-Za-z_][\w-]*(?:[/.:][A-Za-z_][\w-]*)+$/;

/**
 * Whether a constant the analysis would keep (`stringConstants`, `moduleValues`,
 * `fieldValues`) is a credential: its value has a known key format, or its name
 * says credential and the value is neither a placeholder, an endpoint nor a
 * namespaced identifier. One predicate with the scanner's, so what the finding
 * reports is what the per-file JSON drops. A URL base is never one, so URL
 * resolution reads the same values.
 *
 * @param name - The constant's name (a dotted path is judged by its last part)
 * @param value - The literal it holds
 */
export function isSecretConstant(name: string, value: string): boolean {
  if (value.length < 4) return false;
  const leaf = name.slice(name.lastIndexOf(".") + 1);
  const quoted = `${leaf} = "${value.replace(/"/g, "")}"`;
  const urlPass = urlPassword(value);
  if (SECRET_FORMATS.some(([, re]) => re.test(value)) && !isPlaceholderSecret(quoted)) return true;
  if (urlPass !== undefined) return !isPlaceholderSecret(quoted);
  if (!SECRET_NAME.test(leaf)) return false;
  if (/\s/.test(value) || ENDPOINT_VALUE.test(value) || /^[\s.+]/.test(value) || NAMESPACED_NAME.test(value)) return false;
  // Judged by its name alone, a short letters-only word is a key the code looks
  // things up by (a container token `const TOKEN = 'pitch'`, an event name), not a credential.
  if (value.length < 16 && /^[A-Za-z_-]+$/.test(value)) return false;
  return !isPlaceholderSecret(quoted);
}

/**
 * A matched `name = "value"` whose value is prose (`"password compromised"`) or a
 * namespaced identifier (`"github.token"`) and has no known key format: what
 * `isSecretConstant` keeps, so the finding and the per-file JSON judge alike.
 */
function isKeyShapedValue(text: string): boolean {
  const quoted = /['"`]([^'"`]*)['"`]\s*$/.exec(text);
  if (!quoted) return false;
  const value = quoted[1]!.trim();
  if (SECRET_FORMATS.some(([, re]) => re.test(value)) || urlPassword(value) !== undefined) return false;
  return /\s/.test(value) || NAMESPACED_NAME.test(value);
}

/**
 * The `name` of `name = ` or `name: ` written just before `end` (the opening quote of its value), read backwards so a
 * long run of name characters is scanned once: an unanchored `([\w$-]+)…$` regex retried it from every position.
 */
function nameBefore(text: string, end: number): string | null {
  let i = end;
  while (i > 0 && /\s/.test(text[i - 1]!)) i--;
  if (i === 0 || (text[i - 1] !== "=" && text[i - 1] !== ":")) return null;
  i--;
  while (i > 0 && /\s/.test(text[i - 1]!)) i--;
  if (i > 0 && "'\"`".includes(text[i - 1]!)) i--;
  let start = i;
  while (start > 0 && /[\w$-]/.test(text[start - 1]!)) start--;
  return start < i ? text.slice(start, i) : null;
}

/**
 * A matched secret that is a placeholder, not a credential: documentation
 * values (`AKIAIOSFODNN7EXAMPLE`, `your-api-key-here`), template holes
 * (`${PASSWORD}`, `{{token}}`, `<password>`), masks (`****`, `xxxx`) and the
 * words people type when they mean "fill this in" (`changeme`, `dummy`).
 */
export function isPlaceholderSecret(text: string): boolean {
  // The value: the quoted literal of a `name = "value"` match, else all of it.
  const quoted = /['"`]([^'"`]*)['"`]\s*$/.exec(text);
  const value = (quoted ? quoted[1]! : text).trim();
  // A value equal to its own name, case- and separator-folded (`API_KEY = "API_KEY"`, `apiKey: "apiKey"`), is a key name.
  const named = quoted ? nameBefore(text, quoted.index) : null;
  if (named && foldName(named) === foldName(value) && value.length > 0) return true;
  // A connection URL's password is the part between `:` and `@`.
  const secret = urlPassword(value) ?? value;
  // Template holes in any dialect: `${x}`, `{{x}}`, Ruby `#{x}`, ERB/JSP `<%= x %>`, `<x>`, `%(x)s`.
  // A shell substitution (`$(gh auth token)`) reads the secret at run time.
  if (/\$\{|\$\(|\{\{|#\{|<%|%\(|%s\b/.test(secret) || angleHole(secret)) return true;
  if (/^(?:\*+|x+|\.+|-+|_+|0+|1234\d*)$/i.test(secret)) return true;
  // A counting run no generator produces: a test value typed by hand
  // (`AKIA1234567890…`, `ghp_1234567890abcdefghij…`).
  if (/0123456789|1234567890|abcdefghij|ABCDEFGHIJ/.test(secret)) return true;
  return /example|placeholder|changeme|change[-_]me|your[-_ ]|dummy|sample|redacted|replace[-_]?me|^pass(?:word)?$|^secret$|^(?:api[-_]?)?(?:token|key)$|^(?:test|fake|todo|none|null|undefined)$|here$/i.test(secret);
}

const GENERIC_RULES: SecurityRule[] = [
  // Hardcoded secrets. The value must not start with `/` (a URL path —
  // `resetPassword = '/passwordReset'` is a route constant, not a credential)
  // nor with whitespace/`.`/`+` — those mean the "value" opened at a CLOSING
  // quote inside string concatenation (`dd("by Token: ".$identifier."…")`,
  // `console.log("token: " + token…)`), i.e. a log line, not an assignment.
  {
    category: "hardcoded-secret",
    severity: "high",
    pattern: /(?:password|passwd|pwd|secret|api_key|apikey|token|auth_token|private_key)\s*[=:]\s*['"](?![\s./+])[^'"]{4,}['"]/i,
    message: "Hardcoded secret detected. Use environment variables or a secrets manager.",
    priority: 10,
    excludeTest: true,
  },
  // Credentials recognisable by their FORMAT, whatever the variable is called:
  // `new Stripe("sk_live_…")`, `AWS_ACCESS_KEY_ID = "AKIA…"`, a pasted PEM key,
  // a connection URL carrying its password. Matched on the raw text (a
  // language pre-filter may blank strings) and in comments too: a key in a
  // comment has leaked just the same.
  ...SECRET_FORMATS.map(([name, pattern], k): SecurityRule => ({
    category: "hardcoded-secret",
    severity: "high",
    pattern,
    message: `Hardcoded ${name}. Revoke it, and load it from the environment or a secrets manager.`,
    priority: 10.1 + k / 100,
    excludeTest: true,
    raw: true,
  })),
  // SQL injection: a statement literal concatenated with a value, as the first
  // argument of a query call (`db.query("SELECT … id=" + id)`,
  // `stmt.executeQuery("…" + id)`, `new SqlCommand("…" + id, conn)`). The
  // literal must read as SQL; a placeholder query passes values separately.
  {
    category: "sql-injection",
    severity: "high",
    multiline: true,
    pattern: /\b(?:query|execute|executeQuery|executeUpdate|createQuery|createNativeQuery|prepareStatement|rawQuery|SqlCommand|FromSqlRaw|ExecuteSqlRaw)\s*\(\s*(["'`])(?=(?:\\.|(?!\1)[^\\])*?\b(?:SELECT|INSERT|UPDATE|DELETE|WHERE|FROM|INTO|VALUES|SET)\b)(?:\\.|(?!\1)[^\\])*\1\s*\+/i,
    message: "Possible SQL injection via string concatenation. Use parameterized queries.",
    priority: 11,
    excludeTest: true,
  },
  // A template literal is only SQL when it contains a real statement shape
  // (SELECT … FROM / INSERT INTO / UPDATE … SET / DELETE FROM) next to an
  // interpolation — a bare keyword substring matches ordinary prose and
  // identifiers (`totalSelected`, `effectsOfUpdate`). The spans between the
  // statement and the interpolation stop at a line break: findings are read per
  // line anyway, and on the whole-text gate an unbounded `[^`]*` read from every
  // statement to the end of a file with no backtick (a 5 MB SQL dump: 80 s).
  // One run alone reads the white space around the columns: three in a row took the cube of its length.
  {
    category: "sql-injection",
    severity: "high",
    holds: "${",
    pattern: /\b(?:SELECT\s[\w*,\s]+?FROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b[^`\n]*\$\{|\$\{[^}\n]*\}[^`\n]*\b(?:SELECT\s[\w*,\s]+?FROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b/i,
    message: "Possible SQL injection via template literal. Use parameterized queries.",
    interpolates: true,
    priority: 12,
    excludeTest: true,
  },
  // eval/exec
  {
    category: "eval-exec",
    severity: "medium",
    // The bare builtin, or `eval` on a global object — never a method of some value (`model.eval()`),
    // nor a method or function declared under that name (`private eval(expr: Expr)`, `def eval(self, …)`).
    pattern: /(?:(?<![.\w$>:])|(?<=\b(?:window|globalThis|self|global|Kernel|builtins|binding)\.))eval\s*\(/,
    notBehind: /\b(?:def|function|func|fun|fn|sub|private|public|protected|internal|static|async|override|abstract|readonly)$/,
    message: "eval() executes arbitrary code. Avoid or validate input strictly.",
    priority: 30,
    excludeTest: true,
  },
];

/**
 * Whether key material follows a private key's header: a base64 run of 40 or
 * more characters within the rest of its line and the next four, read through
 * string escapes (`\\n`), quotes, concatenation and PEM header fields.
 */
function pemBodyFollows(lines: readonly string[], row: number, col: number): boolean {
  const after = [lines[row]!.slice(col), ...lines.slice(row + 1, row + 5)]
    .join("\n")
    .replace(/\\[nr]/g, "\n")
    .replace(/^[A-Za-z-]+:.*$/gm, "")
    .replace(/["'`+,\s]/g, "");
  return /[A-Za-z0-9+/]{40,}/.test(after);
}

/**
 * Minified or bundled build artifact — not authored source. Findings in these
 * files (vendored library internals, webpack output) aren't actionable, and
 * their repeated helper functions pollute duplicate detection. Signals: a
 * bundler runtime marker, a single enormous line, or a minified-typical
 * average line length.
 */
const BUNDLE_MARKER_RE = /__webpack_require__|webpackJsonp|webpackChunk|\bparcelRequire\b|System\.register\(/;
/**
 * Whether a source text looks minified or bundled (see the signals above).
 * Small texts are never flagged.
 *
 * @param sourceText - The whole file
 */
export function isMinifiedSource(sourceText: string): boolean {
  if (sourceText.length < 2000) return false;
  if (BUNDLE_MARKER_RE.test(sourceText)) return true;
  let lines = 1;
  let maxLine = 0;
  let start = 0;
  for (let i = 0; i <= sourceText.length; i++) {
    if (i === sourceText.length || sourceText.charCodeAt(i) === 10) {
      const len = i - start;
      if (len > maxLine) maxLine = len;
      if (i < sourceText.length) { lines++; start = i + 1; }
    }
  }
  return maxLine >= 5000 || sourceText.length / lines >= 200;
}

/**
 * Third-party license/attribution header — vendored source committed straight
 * into the repo (2000s-era JS widgets, jsTree, a Kruse CalendarPopup pasted
 * into a JSP). Head-window only; in-house code doesn't open with a
 * grant-of-rights. NOTE: some open-source projects stamp a license header on
 * EVERY authored file — that's why this flag is only honored at aggregation
 * when licensed files are a small minority of the repo (see analyzer.ts),
 * never as a per-file scan skip.
 */
const THIRD_PARTY_LICENSE_RE =
  /Permission is hereby granted|The MIT License|terms of the MIT License|opensource\.org\/licenses|You may use this code for any purpose|Released under the (?:MIT|BSD|Apache|GPL|LGPL|MPL)|Licensed under the (?:MIT|BSD|Apache|GPL|LGPL|MPL)/i;

/**
 * Whether the file opens with a third-party license header (first 4 KiB only).
 * See the note above: honoured at aggregation, never as a per-file skip.
 *
 * @param sourceText - The whole file
 */
/** A library build's banner: `/*! jQuery v1.11.1 | (c) … */`, `/*! jQuery UI - v1.11.1 - 2014-08-13`. */
const LIBRARY_BANNER_RE = /^\s*\/\*!\s*[A-Za-z][\w.\- ]*?\s(?:-\s*)?v\d+\.\d+/;

/**
 * A `License: MIT https://opensource.org/licenses/MIT` field of an API description
 * comment (a swagger `meta` block) names the license the API is offered under — no
 * grant copied in with someone else's code.
 */
const LICENSE_FIELD_RE = /^[^\S\n]*(?:(?:\/\/|#|\*|--)[^\S\n]*)?License:[^\n]*$/gm;

export function isVendoredSource(sourceText: string): boolean {
  return LIBRARY_BANNER_RE.test(sourceText.slice(0, 200)) || THIRD_PARTY_LICENSE_RE.test(sourceText.slice(0, 4096).replace(LICENSE_FIELD_RE, ""));
}

/**
 * The license-headered files to treat as vendored — ONLY when they're a small
 * minority of the repo. An open-source project stamps a license header on
 * every authored file; treating those as vendored would silently disable its
 * scanning, so a repo-wide convention disables the flag instead. A file a
 * known library's banner names (`vendoredLibrary`) is always in the set.
 */
export function vendoredMinoritySet(
  analyses: ReadonlyArray<{ filePath: string; vendored?: boolean; vendoredLibrary?: string }>,
): Set<string> {
  // A known library's banner is no house style: it counts whatever the share.
  const libraries = analyses.filter((a) => a.vendoredLibrary).map((a) => a.filePath);
  const licensed = analyses.filter((a) => a.vendored && !a.vendoredLibrary).map((a) => a.filePath);
  return new Set([
    ...libraries,
    ...(licensed.length > 0 && licensed.length / analyses.length < 0.25 ? licensed : []),
  ]);
}

/**
 * The line a finding quotes, trimmed and capped. A hardcoded-secret line has
 * every string value replaced by a fixed mask: the snippet travels into
 * project-summary.json, report.html, SARIF and MCP answers, and none of them
 * may be how a credential, or a prefix of one, leaves the repository. The
 * finding is its kind and location; the line shows the name, never the value.
 */
function snippetOf(line: string, category: SecurityIssue["category"]): string {
  let text = line.trim();
  if (category === "hardcoded-secret") {
    const mask = "********";
    // A connection URL's password, then any credential by its format (quoted
    // or not), then every remaining string literal on the line.
    text = text.replace(/(:\/\/[^\s:@/'"`]+:)([^\s@/'"`]+)@/g, (_m, head: string) => `${head}${mask}@`);
    for (const [, re] of SECRET_FORMATS) {
      if (re.source.startsWith("-----")) continue;
      text = text.replace(new RegExp(re.source, "g"), mask);
    }
    text = text.replace(/(['"`])((?:\\.|(?!\1)[^\\])+)\1/g, (_m, q: string) => `${q}${mask}${q}`);
  }
  return cutText(text, 100);
}

/**
 * The CWE each category is an instance of by default. `insecure-config`
 * rules name their own (TLS off, CSRF off, CORS, debug mode differ); `todo-fixme`
 * is no weakness.
 */
export const CATEGORY_CWE: Partial<Record<SecurityIssue["category"], string>> = {
  "hardcoded-secret": "CWE-798",
  "sql-injection": "CWE-89",
  xss: "CWE-79",
  "eval-exec": "CWE-95",
  "command-injection": "CWE-78",
  "subprocess-shell": "CWE-78",
  "debug-statement": "CWE-489",
  pickle: "CWE-502",
  deserialization: "CWE-502",
  xxe: "CWE-611",
  "weak-crypto": "CWE-327",
  "bare-except": "CWE-396",
  "insecure-config": "CWE-16",
  "missing-auth": "CWE-306",
  "path-traversal": "CWE-22",
  ssrf: "CWE-918",
  "open-redirect": "CWE-601",
  "safe-method-write": "CWE-650",
  "webhook-unverified": "CWE-345",
  "missing-rate-limit": "CWE-770",
  "missing-csrf": "CWE-352",
};

/** A TODO/FIXME/HACK/XXX marker after a comment opener on its line, or on a block-comment continuation line. */
const TODO_IN_COMMENT_RE = /(?:\/\/|\/\*|(?:^|\s)#|<!--|(?:^|\s)--|^\s*\*|^\s*;|^\s*'|\(\*)[^\n]*?\b(?:TODO|FIXME|HACK|XXX)\b/;

/** Text before a match that opens a comment on the same line. */
const TRAILING_COMMENT_RE = /(?:^|\s)(?:\/\/|#(?=\s|$)|<!--)/;

/** Whether what stands at `col` of a line is in a comment: the line is one, or one opens before it (`x = 1; // token="…"`, `<!-- … -->`). */
function inComment(line: string, col: number): boolean {
  return /^\s*(?:\/\/|#|\*|\/\*|<!--)/.test(line) || TRAILING_COMMENT_RE.test(line.slice(0, col));
}

/**
 * The code that stands before `col` of line `i`, without the white space it ends with. Before the first word of a line
 * that is the last line above it that is not blank, or nothing where that one ends in a comment.
 */
function codeBefore(lines: readonly string[], i: number, col: number): string {
  let before = lines[i]!.slice(0, col).trimEnd();
  for (let above = i - 1; !before && above >= 0; above--) {
    before = lines[above]!.trimEnd();
    if (inComment(before, before.length)) return "";
  }
  return before;
}

/** Offset of each line's first character, of the lines `splitAllLines` gives. */
function startsOfLines(text: string): number[] {
  const out = [0];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 10 || (c === 13 && text.charCodeAt(i + 1) !== 10)) out.push(i + 1);
  }
  return out;
}

/** The 0-based line holding `offset` (binary search over `startsOfLines`). */
function lineIndexAt(starts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Merged generic + plugin rules per language, sorted by priority (cached). */
const mergedRulesCache = new Map<Language, readonly SecurityRule[]>();

/** The generic security rules plus the language's own, sorted by priority and cached per language. */
function rulesFor(language: Language): readonly SecurityRule[] {
  let rules = mergedRulesCache.get(language);
  if (!rules) {
    rules = [...GENERIC_RULES, ...securityRulesFor(language)].sort((a, b) => a.priority - b.priority);
    mergedRulesCache.set(language, rules);
  }
  return rules;
}

/**
 * Scan source text for security issues.
 */
export function scanSecurity(
  sourceText: string,
  filePath: string,
  language: Language,
): SecurityIssue[] {
  const plugin = pluginFor(language);
  if (plugin?.skipSecurityScan) return [];
  // Vendored/minified/bundled artifacts: nothing in them is actionable.
  if (isMinifiedSource(sourceText)) return [];

  const issues: SecurityIssue[] = [];
  // Plugin pre-filter (e.g. Python strips strings/comments to avoid false positives)
  const effectiveSource = plugin?.securityPreprocess
    ? plugin.securityPreprocess(sourceText)
    : sourceText;
  const lines = splitAllLines(effectiveSource);
  let originalLines: string[] | null = null; // for snippets, split on first hit
  const isTest = isTestFile(filePath, language);
  // Where the language writes data (a quoted string, a regex literal): a match starting there is no code.
  let inLiteral: ((offset: number) => boolean) | undefined;

  // A finding at line `i` (0-based) whose match `text` starts at column `col`,
  // unless the line says it is not one: a comment, a suppression, a secret
  // read from configuration rather than written into the code, a placeholder.
  const report = (rule: SecurityRule, i: number, col: number, text: string): void => {
    originalLines ??= splitAllLines(sourceText);
    const line = (rule.raw ? originalLines[i] : lines[i]) ?? "";
    // A credential is leaked wherever it is written, comments included; every
    // other rule is about code.
    if (!(rule.raw && rule.category === "hardcoded-secret")) {
      if (inComment(line, col)) return;
    }
    if (!rule.raw && plugin?.securityInLiteral) {
      inLiteral ??= plugin.securityInLiteral(effectiveSource);
      lineStarts ??= startsOfLines(effectiveSource);
      if (inLiteral(lineStarts[i]! + col)) return;
    }
    if (rule.category === "hardcoded-secret" && (isPlaceholderSecret(text) || isKeyShapedValue(text))) return;
    // A private key's header with no key after it: a form's placeholder (`"-----BEGIN … PRIVATE KEY-----\\n…"`), a parser's marker.
    if (rule.category === "hardcoded-secret" && /PRIVATE KEY/.test(text) && !pemBodyFollows(originalLines, i, col + text.length)) return;
    // Suppressed on the line (`nosec`, `NOSONAR`, `clarifydoc-ignore [rule…]`) or by
    // the line before (`clarifydoc-ignore-next-line [rule…]`), every rule or the
    // ones named. Read from the source as written: a plugin's pre-filter may
    // have blanked its comments.
    if (isSuppressed(rule.category, originalLines[i] ?? "", originalLines[i - 1] ?? "")) return;
    if (rule.category === "hardcoded-secret") {
      // Env reads and KEY_* constants — an identifier NAMED `KEY_PASSWORD`
      // holds a settings-store key name, not a secret
      // (`const val KEY_PASSWORD = "myDpPassword"`). A value read FROM
      // config after the match is no literal secret either; `config.dbPassword
      // = "…"` (config written to) still is.
      const after = line.slice(col);
      if (line.includes("process.env") || line.includes("os.environ") ||
        after.includes("config.") || after.includes("settings.") ||
        /(?:^|[^\w])KEY_\w*\s*[=:]/.test(line)) return;
    }
    let severity = rule.severity;
    let message = rule.message;
    if (rule.judge && !rule.raw) {
      lineStarts ??= startsOfLines(effectiveSource);
      const verdict = rule.judge(effectiveSource, lineStarts[i]! + col);
      if (verdict?.drop) return;
      if (verdict?.severity) severity = verdict.severity;
      if (verdict?.message) message = verdict.message;
    }
    const issue: SecurityIssue = {
      category: rule.category,
      severity,
      message,
      filePath,
      line: i + 1,
      snippet: snippetOf(originalLines[i] ?? line, rule.category),
    };
    if (rule.cwe) issue.cwe = rule.cwe;
    issues.push(issue);
  };

  // Where the language's templates bind their values (`securityBoundTemplate`), read on first need.
  let inBoundTemplate: ((offset: number) => boolean) | undefined;
  // Reports the first match on line `i`, from `first` on, that does not end in such a template. The search
  // restarts one character on, not past the match: a bound template's hole can hold a statement of its own.
  const reportUnbound = (rule: SecurityRule, i: number, first: RegExpExecArray): void => {
    const line = lines[i]!;
    let from = 0;
    for (let m: RegExpExecArray | null = first; m; m = rule.pattern.exec(line.slice(from))) {
      const col = from + m.index;
      if (!inBoundTemplate!(lineStarts![i]! + col + m[0].length - 1)) return report(rule, i, col, m[0]);
      from = col + 1;
    }
  };

  // The first match on line `i`, from `m` on, that no word takes away (`notBehind`).
  const firstCounted = (rule: SecurityRule, i: number, m: RegExpExecArray | null): RegExpExecArray | null => {
    while (m && rule.notBehind!.test(codeBefore(lines, i, m.index))) {
      const from = m.index + 1;
      m = rule.pattern.exec(lines[i]!.slice(from));
      if (m) m.index += from;
    }
    return m;
  };

  // Apply regex rules
  let lineStarts: number[] | null = null;
  let rawLines: string[] | null = null;
  for (const rule of rulesFor(language)) {
    if (rule.excludeTest && isTest) continue;
    if (rule.files && !rule.files.test(filePath)) continue;
    const text = rule.raw ? sourceText : effectiveSource;
    if (rule.holds && !text.includes(rule.holds)) continue;
    // Whole-text gate: a per-line match implies a whole-text match, so a
    // rule that matches nothing in the file skips the per-line loop.
    if (!rule.pattern.test(text)) continue;

    if (rule.multiline) {
      // A statement formatted across lines (`db.query(\n  "SELECT …" +\n  id)`):
      // match the whole text, report at the line the match starts on.
      if (rule.raw) throw new Error("a security rule is raw or multiline, not both");
      lineStarts ??= startsOfLines(effectiveSource);
      const re = new RegExp(rule.pattern.source, rule.pattern.flags.includes("g") ? rule.pattern.flags : `${rule.pattern.flags}g`);
      for (let m = re.exec(effectiveSource); m; m = re.exec(effectiveSource)) {
        const i = lineIndexAt(lineStarts, m.index);
        report(rule, i, m.index - lineStarts[i]!, m[0]);
        if (m[0].length === 0) re.lastIndex++;
      }
      continue;
    }
    const scanned = rule.raw ? (rawLines ??= splitAllLines(sourceText)) : lines;
    for (let i = 0; i < scanned.length; i++) {
      if (rule.holds && !scanned[i]!.includes(rule.holds)) continue;
      let m = rule.pattern.exec(scanned[i]!);
      if (rule.notBehind) m = firstCounted(rule, i, m);
      if (!m) continue;
      if (rule.interpolates && plugin?.securityBoundTemplate) {
        inBoundTemplate ??= plugin.securityBoundTemplate(effectiveSource);
        lineStarts ??= startsOfLines(effectiveSource);
        reportUnbound(rule, i, m);
      } else report(rule, i, m.index, m[0]);
    }
  }

  // Plugin whole-file checks (e.g. excessive console.log for JS/TS)
  if (plugin?.securityPostScan) {
    issues.push(...plugin.securityPostScan(lines, filePath));
  }

  // Check for TODO/FIXME/HACK — in comments: `"TODO"` in a string is data
  // (a status value, a column name), not a note to the author. The source as
  // written, since a plugin's preprocess may already have blanked comments.
  const todoMatches: number[] = [];
  if (/\b(TODO|FIXME|HACK|XXX)\b/.test(sourceText)) {
    originalLines ??= splitAllLines(sourceText);
    for (let i = 0; i < originalLines.length; i++) {
      if (TODO_IN_COMMENT_RE.test(originalLines[i]!)) {
        todoMatches.push(i);
      }
    }
  }
  if (todoMatches.length > 0) {
    issues.push({
      category: "todo-fixme",
      severity: "low",
      message: `${todoMatches.length} TODO/FIXME comments found.`,
      filePath,
      line: todoMatches[0] + 1,
      snippet: cutText(originalLines![todoMatches[0]]!.trim(), 100),
    });
  }

  // The weakness each finding is an instance of, where its rule named none.
  for (const issue of issues) {
    if (!issue.cwe && CATEGORY_CWE[issue.category]) issue.cwe = CATEGORY_CWE[issue.category];
  }
  return issues;
}

/**
 * Drop every credential from the constants a file's analysis keeps
 * (`stringConstants`, `moduleValues`, each class's `fieldValues`), in place:
 * the per-file JSON is committed, shared and uploaded, and no later pass needs
 * a secret's value. An emptied record is removed.
 */
export function dropSecretConstants(analysis: { stringConstants?: Record<string, string>; moduleValues?: Record<string, string>; classes?: Array<{ fieldValues?: Record<string, string> }> }): void {
  const clean = (record: Record<string, string> | undefined): Record<string, string> | undefined => {
    if (!record) return record;
    let out: Record<string, string> | undefined;
    for (const [name, value] of Object.entries(record)) {
      if (typeof value !== "string" || !isSecretConstant(name, value)) continue;
      out ??= { ...record };
      delete out[name];
    }
    return out ?? record;
  };
  for (const key of ["stringConstants", "moduleValues"] as const) {
    const kept = clean(analysis[key]);
    if (kept && Object.keys(kept).length === 0) delete analysis[key];
    else if (kept) analysis[key] = kept;
  }
  for (const c of analysis.classes ?? []) {
    const kept = clean(c.fieldValues);
    if (kept && Object.keys(kept).length === 0) delete c.fieldValues;
    else if (kept) c.fieldValues = kept;
  }
}
