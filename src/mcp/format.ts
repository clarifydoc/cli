/**
 * Text shaping for tool results, plus argument coercion.
 *
 * Tool output is read by a model inside a context window, so every renderer
 * here is built around two rules: emit `path:line` for anything the reader may
 * want to open, and cap lists with an explicit "N more" line instead of
 * silently truncating. Arguments arrive as untyped JSON (some clients stringify
 * numbers and booleans), so they are coerced rather than trusted.
 */

import { visibleName, visibleText } from "../core/visible-text.js";

/** Coerce a tool argument to a trimmed string, or undefined when absent. */
export function stringArg(args: Record<string, unknown>, name: string): string | undefined {
  const value = args[name];
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed === "" ? undefined : trimmed;
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

export function requiredStringArg(args: Record<string, unknown>, name: string): string {
  const value = stringArg(args, name);
  if (!value) throw new Error(`Missing required argument \`${name}\`.`);
  return value;
}

/** The clamp notes of one call, keyed by its arguments object: nothing outlives the call and nothing is shared between calls. */
const clampNotes = new WeakMap<object, string[]>();

/** What `numberArg` changed in this call's arguments, as one sentence each; the protocol puts them above the answer. */
export function takeClampNotes(args: Record<string, unknown>): string[] {
  return clampNotes.get(args) ?? [];
}

export function numberArg(
  args: Record<string, unknown>,
  name: string,
  fallback: number,
  { min = 1, max = 500 }: { min?: number; max?: number } = {},
): number {
  const raw = args[name];
  const value = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  if (!Number.isFinite(value)) return fallback;
  const used = Math.min(max, Math.max(min, Math.floor(value)));
  // A value outside the range is said, so the answer is never read as the one asked for.
  if (value > max || value < min) {
    const notes = clampNotes.get(args) ?? [];
    if (!notes.some((n) => n.startsWith(`\`${name}\``))) notes.push(`\`${name}\` ${value} is ${value > max ? `above the maximum ${max}` : `below the minimum ${min}`}; used ${used}.`);
    clampNotes.set(args, notes);
  }
  return used;
}

export function booleanArg(args: Record<string, unknown>, name: string, fallback = false): boolean {
  const raw = args[name];
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "string") {
    if (/^(true|yes|1)$/i.test(raw)) return true;
    if (/^(false|no|0)$/i.test(raw)) return false;
  }
  return fallback;
}

/** Coerce to a string array; accepts a single string or a comma-separated one. */
export function stringArrayArg(args: Record<string, unknown>, name: string): string[] {
  const raw = args[name];
  if (Array.isArray(raw)) return raw.map((v) => String(v).trim()).filter(Boolean);
  if (typeof raw === "string") {
    return raw
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return [];
}

/** One value from a fixed set, case-insensitive; undefined when absent/unknown. */
export function enumArg<T extends string>(
  args: Record<string, unknown>,
  name: string,
  allowed: readonly T[],
): T | undefined {
  const value = stringArg(args, name)?.toLowerCase();
  if (!value) return undefined;
  return allowed.find((a) => a.toLowerCase() === value);
}

/** `path:line`, the form editors and agents can jump to. */
export function loc(file: string | undefined | null, line?: number | null): string {
  if (!file) return "?";
  const path = visibleName(file);
  return line && line > 0 ? `${path}:${line}` : path;
}

/** Cap a list, returning the visible slice and how many were withheld. */
export function cap<T>(items: T[], limit: number): { shown: T[]; hidden: number } {
  if (items.length <= limit) return { shown: items, hidden: 0 };
  return { shown: items.slice(0, limit), hidden: items.length - limit };
}

/** The `offset` argument of a paged list tool (0 when absent; the protocol has already read a cursor's revision off it). */
export function offsetArg(args: Record<string, unknown>): number {
  return numberArg(args, "offset", 0, { min: 0, max: 1_000_000 });
}

/** The schema of `offset`, shared by every paged tool. */
export const OFFSET_SCHEMA = { type: "number", description: "A page footer's value, as written." } as const;

/** One page of a list: the rows from `offset`, and how many are left after them. */
export function page<T>(items: T[], offset: number, limit: number): { shown: T[]; hidden: number; offset: number; requested: number } {
  const start = Math.min(offset, items.length);
  const shown = items.slice(start, start + limit);
  return { shown, hidden: items.length - start - shown.length, offset: start, requested: offset };
}

/**
 * The line under a page: what is left and the offset that shows it, or that
 * the offset ran past the end. Empty when the list was shown whole.
 */
export function pageFooter(p: { shown: unknown[]; hidden: number; offset: number; requested?: number }, total: number, noun = "more", hint = ""): string {
  if (p.shown.length === 0 && (p.requested ?? p.offset) > 0) return `  (offset ${p.requested ?? p.offset} is past the end: ${total} in all — start again at offset=0)`;
  const range = `${p.offset + 1}–${p.offset + p.shown.length} of ${total}`;
  if (p.hidden > 0) return `  … ${p.hidden} ${noun}${p.offset > 0 ? ` (showing ${range})` : ""} — next page: \`offset=${p.offset + p.shown.length}\`${hint ? `, ${hint}` : ""}`;
  return p.offset > 0 ? `  (end of the list: ${range})` : "";
}

/**
 * Render a capped list as bullet lines plus a "… N more" tail. A list the
 * tool pages (`offset` given) says which offset shows the rest; a nested,
 * fixed-cap one only how many it left out.
 */
export function bulletList<T>(
  items: T[],
  limit: number,
  render: (item: T) => string,
  { indent = "", offset }: { indent?: string; offset?: number } = {},
): string[] {
  const p = page(items, offset ?? 0, limit);
  const lines = p.shown.map((item) => `${indent}- ${render(item)}`);
  const footer = offset !== undefined ? pageFooter(p, items.length) : p.hidden > 0 ? `  … ${p.hidden} more (raise \`limit\` to see them)` : "";
  if (footer) lines.push(`${indent}${footer}`);
  return lines;
}

/** A titled block; returns [] when there is nothing to show. */
export function section(title: string, lines: string[]): string[] {
  if (lines.length === 0) return [];
  return [`## ${title}`, ...lines, ""];
}

export function joinLines(blocks: (string | string[])[]): string {
  return blocks
    .flat()
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd();
}

/** Compact `k=v` list, skipping empty values. */
export function facts(pairs: Array<[string, unknown]>): string {
  return pairs
    .filter(([, v]) => v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && v.length === 0))
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : String(v)}`)
    .join(" · ");
}

/** Human age of an ISO timestamp, e.g. "3h ago". */
export function ago(iso: string | undefined, now = Date.now()): string {
  if (!iso) return "unknown";
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return iso;
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

/** `1 column` / `3 columns` — counted nouns read wrong without it. */
export function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

/** Case-insensitive substring test that tolerates undefined haystacks. */
export function contains(haystack: string | null | undefined, needle: string): boolean {
  return !!haystack && haystack.toLowerCase().includes(needle.toLowerCase());
}

/** `GET /api/users` — a route's canonical label (also the DataFlowPath entry label). */
export function routeLabel(method: string | null | undefined, path: string): string {
  return `${(method ?? "ANY").toUpperCase()} ${path}`;
}

/**
 * Counts as `a: 1, b: 2`, dropping zeros; empty string when nothing is left.
 * Sorted largest-first by default — pass `{ sort: false }` where the caller's
 * own order is meaningful (a status line reading routes → screens → data).
 */
export function countMap(
  counts: Record<string, number | undefined>,
  { sort = true }: { sort?: boolean } = {},
): string {
  const entries = Object.entries(counts).filter(([, n]) => (n ?? 0) > 0);
  if (sort) entries.sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0));
  return entries.map(([k, n]) => `${k}: ${n}`).join(", ");
}

/** Tally values by key, for "which severities/kinds are present" summaries. */
export function tally<T>(items: T[], key: (item: T) => string | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const item of items) {
    const k = key(item);
    if (!k) continue;
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

/**
 * Provenance suffix — only rendered when it is not the default EXTRACTED.
 *
 * `[inferred]` tells a model how much to trust an edge; `[inferred via
 * unique-global]` also tells it *why the edge exists*, which is the difference
 * between "be careful" and "this was a same-name guess with no import backing,
 * go and check". The strategy is only worth the tokens when the link is not
 * plainly EXTRACTED, so it rides the same suppression.
 */
export function confidenceNote(confidence?: string, resolvedBy?: string, strategy?: string): string {
  const parts: string[] = [];
  if (confidence && confidence !== "EXTRACTED") parts.push(confidence.toLowerCase());
  if (resolvedBy && resolvedBy !== "text") parts.push(resolvedBy);
  // "direct" is the un-heuristic path — naming it would be noise on every row.
  if (parts.length > 0 && strategy && strategy !== "direct") parts.push(`via ${strategy}`);
  return parts.length ? ` [${parts.join(", ")}]` : "";
}

/**
 * The attribute layer of a route in a few words, for a route mentioned in
 * passing (a screen's call, a file's declared routes, a trace's reach):
 * `[anonymous]`, `[auth: policy X; roles A, B; scheme jwt | v2, v3 (deprecated)]`.
 * Empty when the route declares nothing.
 */
export function routeGuardNote(route: {
  auth?: { policies: string[]; roles: string[]; schemes: string[]; anonymous: boolean } | undefined;
  versions?: string[];
  deprecatedVersions?: string[];
  filters?: Array<{ kind: string; enabled?: false }>;
  testCoverage?: { covered: number; total: number };
  consumed?: true;
}): string {
  const parts: string[] = [];
  // A contract operation the project only calls: served elsewhere.
  if (route.consumed) parts.push("consumed contract");
  const a = route.auth;
  if (a) {
    if (a.anonymous) parts.push("anonymous");
    else {
      const bits = [
        a.policies.length ? `policy ${a.policies.join(", ")}` : "",
        a.roles.length ? `roles ${a.roles.join(", ")}` : "",
        a.schemes.length ? `scheme ${a.schemes.join(", ")}` : "",
      ].filter(Boolean);
      if (bits.length) parts.push(`auth: ${bits.join("; ")}`);
    }
  }
  // With a coverage report: how much of what the route runs the tests ran.
  if (route.testCoverage) parts.push(route.testCoverage.covered === 0 ? "untested" : `tests run ${Math.round((route.testCoverage.covered / route.testCoverage.total) * 100)}%`);
  // Filters by kind (`rate-limit, csrf`), a switched-off one marked: what else runs around the handler.
  const kinds = [...new Set((route.filters ?? []).map((f) => (f.enabled === false ? `no ${f.kind}` : f.kind)))];
  if (kinds.length) parts.push(kinds.join(", "));
  if (route.versions?.length) {
    parts.push(
      route.versions.map((v) => (route.deprecatedVersions?.includes(v) ? `v${v} (deprecated)` : `v${v}`)).join(", "),
    );
  }
  return parts.length ? ` [${parts.join(" | ")}]` : "";
}

/** `(version-mismatch)` on a frontend→backend link whose concrete version no route declares. */
export function versionNote(link: { matchedVia?: string }): string {
  return link.matchedVia === "version-mismatch" ? " (version-mismatch)" : "";
}

/**
 * A Markdown code fence around repository text that the text cannot close:
 * a run of backticks longer than any inside it, so a file holding "```"
 * stays inside its block instead of writing outside it.
 */
export function fenced(text: string, lang = ""): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${lang}\n${text.replace(/\n$/, "")}\n${fence}`;
}

/** The joiner `mdText` writes after `@`, `http` and `www`, so that no mention or link fires where the text is posted. */
const MENTION_GUARD = /(?<=@|https?|ftp|www)\u200d/i;

/**
 * Repository text is data, and some of it is built to be read as something
 * else: hidden characters are shown, not passed on (`visibleText`). With
 * `mentionGuards` the text was escaped for Markdown already, and the joiners
 * that escaping wrote stay.
 */
export function sanitizeOutput(text: string, { mentionGuards = false } = {}): string {
  return mentionGuards ? text.split(MENTION_GUARD).map(visibleText).join("\u200d") : visibleText(text);
}
