import type { McpTool } from "../protocol.js";
import { symbolAnswersTo } from "../../core/owner-paths.js";
import { functionEffectsText } from "./member-effects.js";
import type { FileSeam, ProjectAnalysis, RouteInfo } from "../../types/analysis.js";
import { numberArg, requiredStringArg, stringArg } from "../format.js";
import { fileChangedNote, isTestPath, nearSymbols, requireAnalysis, resolveSymbolArg, type ToolContext } from "./context.js";
import { noResults } from "../empty.js";
import { bestNamed } from "../search-rank.js";
import { findRoutes, routeAnchor } from "../../core/sequence.js";
import { measuredLabel, measuredTestsFor, testsReaching } from "../../core/impact-diff.js";
import { cutText } from "../../core/visible-text.js";
import { roleLine } from "../role.js";
import { routeFactId } from "../../core/fact-ids.js";
import { byOrdinal } from "../../core/ordinal.js";
import { inlineRouteSpan } from "../../core/route-symbol.js";

type Row = ProjectAnalysis["routeMap"][number];
type ToolText = (args: Record<string, unknown>) => Promise<string | null>;

/** About four characters a token — the same estimate the extract budgeter uses. */
const tokensOf = (s: string): number => Math.ceil(s.length / 4);

const VERB = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+/i;

/**
 * Everything the analysis knows about one subject, packed into a token
 * budget in the order an agent needs it: for a route its contract and
 * callers, then what it reaches, then its handler's source, then the routes
 * sharing its tables, then its risk;
 * for a symbol its source, callers and risk; for a screen the screen, what
 * it calls and its source file. Each part is another tool's answer, so the
 * pack says nothing those tools would not — it saves the round trips. Parts
 * that do not fit are named at the end, with the call that gets them.
 */
export function explainTool(ctx: ToolContext, tools: McpTool[]): McpTool {
  const call = (name: string): ToolText => (args) => toolText(tools, name, args);
  const contract = call("clarifydoc_contract");
  const trace = call("clarifydoc_trace");
  const extract = call("clarifydoc_extract");
  const blast = call("clarifydoc_blast_radius");
  const screens = call("clarifydoc_screens");
  const file = call("clarifydoc_file");

  return {
    name: "clarifydoc_explain",
    title: "Explain a route, screen, symbol or file",
    description: "Use before changing a route, screen, function or file: contract, callers, data, source, tests and blast radius in one answer within `maxTokens`, naming the calls for the rest. `kind` overrides the guess, `file` narrows.",
    inputSchema: {
      type: "object",
      properties: {
        subject: { type: "string", description: "Route (\"GET /api/x\"), screen, function or file." },
        kind: { type: "string", enum: ["route", "screen", "symbol", "file", "community"] },
        file: { type: "string" },
        maxTokens: { type: "number" },
      },
      required: ["subject"],
      additionalProperties: false,
    },
    handler: async (args) => {
      const loaded = await requireAnalysis(ctx);
      const { summary } = loaded;
      const written = requiredStringArg(args, "subject").trim();
      const fileArg = stringArg(args, "file");
      const budget = numberArg(args, "maxTokens", 4000, { min: 500, max: 20000 });
      const kind = (stringArg(args, "kind") as Kind | undefined) ?? guessKind(written, summary);
      const subject = kind === "symbol" ? resolveSymbolArg(summary, written) : written;

      const parts: Array<{ title: string; get: (left: number) => Promise<string | null>; follow: string }> = [];
      let heading = "";
      /** The file the subject lives in, when one is known: its freshness heads the pack. */
      let home: string | undefined;

      if (kind === "route") {
        const found = findRoutes(summary.routeMap ?? [], subject, fileArg);
        if (found.length === 0) return { text: `# No route matches "${subject}"\n\nNext: clarifydoc_routes path="${subject.replace(VERB, "")}" — list what is there` };
        if (found.length > 1) {
          return {
            text: [
              `# "${subject}" matches ${found.length} routes — pick one`,
              ...found.slice(0, 15).map((r) => `- ${label(r)} ${r.filePath}:${r.line} → clarifydoc_explain subject="${label(r)}" file="${r.filePath}"`),
            ].join("\n"),
          };
        }
        const r = found[0]!;
        const method = r.httpMethod ?? undefined;
        heading = `# ${label(r)} — ${r.handler ?? "inline handler"} (${r.filePath}:${r.line}) · [${routeFactId(r)}]`;
        home = r.filePath;
        // A named handler is the seed; an inline one is the route's own definition.
        const inline = r.filePath ? inlineRouteSpan(r) : null;
        const seed = r.handler ?? inline?.symbol;
        if (r.kind === "api") parts.push({ title: "Contract and callers", get: () => contract({ path: r.path, ...(method ? { method } : {}), file: r.filePath }), follow: `clarifydoc_contract path="${r.path}"` });
        const anchor = routeAnchor(r, summary.symbolLinks ?? []);
        if (anchor) parts.push({ title: "What it reaches", get: () => trace({ symbol: anchor, file: r.filePath, direction: "callees", depth: 3, limit: 15 }), follow: `clarifydoc_trace symbol="${anchor}" file="${r.filePath}" direction="callees"` });
        if (seed) parts.push({ title: "Handler source", get: (left) => extract({ symbol: seed, file: r.filePath, depth: 0, maxTokens: Math.max(300, left) }), follow: `clarifydoc_extract symbol="${seed}" file="${r.filePath}"` });
        if (r.filePath) {
          const targets = [...(anchor ? [{ file: r.filePath, symbol: anchor }] : []), ...(r.handler ? [{ file: r.filePath, symbol: r.handler }] : [])];
          if (targets.length) parts.push({ title: "Tests", get: async () => testsPart(summary, targets), follow: `clarifydoc_trace symbol="${targets[0]!.symbol}" file="${r.filePath}" direction="callers"` });
        }
        parts.push({ title: "Routes sharing its tables", get: async () => relatedRoutes(summary, r), follow: `clarifydoc_data_flows entry="${label(r)}"` });
        parts.push({ title: "Risk", get: () => blast({ path: r.filePath }), follow: `clarifydoc_blast_radius path="${r.filePath}"` });
      } else if (kind === "screen") {
        heading = `# Screen ${subject}`;
        parts.push({ title: "Screen", get: () => screens({ query: subject }), follow: `clarifydoc_screens query="${subject}"` });
        const s = (summary.screens ?? []).find((x) => x.name === subject || x.filePath === subject);
        if (s) {
          home = s.filePath;
          parts.push({ title: "What it calls", get: () => trace({ file: s.filePath, direction: "callees", depth: 2, limit: 15 }), follow: `clarifydoc_trace file="${s.filePath}" direction="callees"` });
          parts.push({ title: "File", get: () => file({ path: s.filePath }), follow: `clarifydoc_file path="${s.filePath}"` });
        }
      } else if (kind === "community") {
        const id = communityOf(subject, summary);
        if (!id) return { text: `# No community is named "${subject}"\n\nNext: clarifydoc_architecture — lists the communities and their names` };
        const name = summary.communityNames?.[id]?.name ?? `community ${id}`;
        const members = [...(summary.communities?.[id] ?? [])].sort();
        heading = `# ${name} — ${members.length} file${members.length === 1 ? "" : "s"}${summary.communityNames?.[id]?.subsystem ? ` in ${summary.communityNames[id]!.subsystem}` : ""}`;
        parts.push({ title: "What it holds", get: async () => communityHolds(summary, new Set(members)), follow: `clarifydoc_architecture` });
        parts.push({ title: "What it depends on", get: async () => communityEdges(summary, id), follow: `clarifydoc_architecture` });
        parts.push({ title: "Files", get: async () => `${members.slice(0, 40).map((f) => `- ${f}`).join("\n")}${members.length > 40 ? `\n- … ${members.length - 40} more` : ""}`, follow: `clarifydoc_architecture` });
      } else if (kind === "file") {
        heading = `# ${subject}`;
        home = subject;
        parts.push({ title: "File", get: () => file({ path: subject }), follow: `clarifydoc_file path="${subject}"` });
        const god = (summary.patterns ?? []).find((p) => p.kind === "god-object" && p.filePath === subject && p.seams?.length);
        if (god) parts.push({ title: "Seams — groups its call graph forms", get: async () => seamsPart(god.seams!), follow: `clarifydoc_file path="${subject}"` });
        parts.push({ title: "Risk", get: () => blast({ path: subject }), follow: `clarifydoc_blast_radius path="${subject}"` });
      } else {
        // The definition the name names, when one does (`Car` the class, not a test's `car()`): its file scopes every part.
        const named = fileArg ?? namedHome(summary, subject);
        heading = `# ${subject}${named ? ` (${named})` : ""}`;
        const where = named ? { file: named } : {};
        parts.push({ title: "Source", get: (left) => extract({ symbol: subject, ...where, depth: 1, maxTokens: Math.max(300, Math.floor(left * 0.6)) }), follow: `clarifydoc_extract symbol="${subject}"` });
        const cls = (summary.classGraph?.nodes ?? []).filter((n) => !n.isFile && !n.isExternal && n.name === subject && (!named || n.filePath === named));
        if (cls.length === 1) parts.push({ title: "Calls out of the class", get: async () => classOutCalls(summary, subject, cls[0]!.filePath), follow: `clarifydoc_trace symbol="${subject}.<method>" direction="callees"` });
        parts.push({ title: "Callers", get: () => trace({ symbol: subject, ...where, direction: "callers", depth: 2, limit: 15 }), follow: `clarifydoc_trace symbol="${subject}" direction="callers"` });
        parts.push({ title: "Writes and throws", get: async () => functionEffectsText(summary, subject, named), follow: `clarifydoc_trace symbol="${subject}" direction="writers"` });
        // The files declaring it, by the call graph: one, or the one named.
        const declaring = [...new Set((summary.symbolLinks ?? []).filter((l) => l.targetSymbol === subject && (!named || l.targetFile === named)).map((l) => l.targetFile))];
        home = named ?? (declaring.length === 1 ? declaring[0] : definedIn(summary, subject));
        if (declaring.length === 1) parts.push({ title: "Tests", get: async () => testsPart(summary, [{ file: declaring[0]!, symbol: subject }]), follow: `clarifydoc_trace symbol="${subject}" direction="callers"` });
        if (fileArg) parts.push({ title: "Risk", get: () => blast({ path: fileArg }), follow: `clarifydoc_blast_radius path="${fileArg}"` });
      }

      const moved = home ? await fileChangedNote(ctx.store, home) : null;
      // What the subject is, for a function or a file: the facts that make it so.
      const role = home && (kind === "symbol" || kind === "file") ? roleLine(loaded, { file: home, ...(kind === "symbol" ? { symbol: subject } : {}) }) : null;
      const out: string[] = [[heading, role, moved].filter(Boolean).join("\n")];
      const left = () => budget - tokensOf(out.join("\n\n"));
      const skipped: string[] = [];
      for (const p of parts) {
        const room = left();
        if (room < 120) {
          skipped.push(p.follow);
          continue;
        }
        const text = await p.get(room);
        if (!text) continue;
        const body = stripNext(text);
        // A part that found nothing ("No call-graph edges match …") is not context.
        if (/^No\b/.test(body) && !/lower bound/.test(body)) continue;
        const section = `## ${p.title}\n\n${body}`;
        if (tokensOf(section) <= room) out.push(section);
        else {
          out.push(cut(section, room));
          skipped.push(`${p.follow} — the rest of "${p.title}"`);
        }
      }
      // Nothing found for a name: say so, with the names near it, rather than a bare heading.
      if (out.length === 1 && !skipped.length && kind === "symbol") {
        const near = nearSymbols(summary, subject);
        return {
          text: noResults({
            headline: `Nothing in the analysis is named \`${subject}\`${fileArg ? ` in ${fileArg}` : ""}.`,
            holds: near?.line ?? "No function, method or class has that name or one near it.",
            next: [
              !!near && `clarifydoc_explain subject="${near.first.name}" file="${near.first.file}"`,
              `clarifydoc_search query="${subject}" — by words of the name`,
            ],
          }),
        };
      }
      if (skipped.length) out.push(`Next (did not fit maxTokens=${budget}):\n${skipped.map((s) => `- ${s}`).join("\n")}`);
      return { text: out.join("\n\n") };
    },
  };
}

/** Target files listed, and callees named per file, in a class's "Calls out" block. */
const OUT_FILES = 8;
const OUT_CALLEES = 4;

/**
 * What a class's methods call outside it: the union of their callees (the resolved call links whose
 * caller is `Class.<method>`) that are not the class's own members, grouped by the file they land in with
 * the methods that call them. Null when no method calls out.
 */
export function classOutCalls(summary: ProjectAnalysis, cls: string, file: string): string | null {
  const own = `${cls}.`;
  const byFile = new Map<string, Map<string, Set<string>>>();
  for (const l of summary.symbolLinks ?? []) {
    if (l.sourceFile !== file || !l.sourceSymbol.startsWith(own) || l.targetSymbol === "(reference)") continue;
    if (l.targetFile === file && l.targetSymbol.startsWith(own)) continue;
    const callees = byFile.get(l.targetFile) ?? byFile.set(l.targetFile, new Map()).get(l.targetFile)!;
    const callers = callees.get(l.targetSymbol) ?? callees.set(l.targetSymbol, new Set()).get(l.targetSymbol)!;
    callers.add(l.sourceSymbol.slice(own.length));
  }
  if (!byFile.size) return null;
  const files = [...byFile].sort((a, b) => b[1].size - a[1].size || byOrdinal(a[0], b[0]));
  const rows = files.slice(0, OUT_FILES).map(([target, callees]) => {
    const names = [...callees].sort((a, b) => byOrdinal(a[0], b[0]));
    const shown = names.slice(0, OUT_CALLEES).map(([name, callers]) => `${name} (${[...callers].sort(byOrdinal).join(", ")})`);
    return `- ${target}: ${shown.join(", ")}${names.length > OUT_CALLEES ? `, … ${names.length - OUT_CALLEES} more` : ""}`;
  });
  if (files.length > OUT_FILES) rows.push(`- … ${files.length - OUT_FILES} more files`);
  return rows.join("\n");
}

const TABLE_EFFECTS = new Set(["db", "db-read", "db-write"]);

/**
 * The other routes that read or write a table this route reaches, from the
 * data flows: what else moves when this one's data changes shape, and who
 * writes what it reads. Routes sharing more tables first, then those writing
 * one; null when the route reaches no table.
 */
export function relatedRoutes(summary: ProjectAnalysis, r: Row): string | null {
  const flows = (summary.dataFlows ?? []).filter((f) => f.entryKind === "route" && TABLE_EFFECTS.has(f.effect));
  const own = `${r.httpMethod ?? ""} ${r.path}`.trim();
  const isOwn = (f: { entryFile: string; entryLabel: string }) => f.entryFile === r.filePath && f.entryLabel === own;
  const access = (effects: Set<string>) => (effects.has("db-write") ? (effects.has("db-read") ? "reads and writes" : "writes") : effects.has("db-read") ? "reads" : "uses");
  const mine = new Map<string, Set<string>>();
  for (const f of flows) if (isOwn(f)) (mine.get(f.resource) ?? mine.set(f.resource, new Set()).get(f.resource)!).add(f.effect);
  if (!mine.size) return null;
  const others = new Map<string, { label: string; file: string; tables: Map<string, Set<string>> }>();
  for (const f of flows) {
    if (isOwn(f) || !mine.has(f.resource)) continue;
    const key = `${f.entryFile}\u0000${f.entryLabel}`;
    const row = others.get(key) ?? others.set(key, { label: f.entryLabel, file: f.entryFile, tables: new Map() }).get(key)!;
    (row.tables.get(f.resource) ?? row.tables.set(f.resource, new Set()).get(f.resource)!).add(f.effect);
  }
  const head = `It ${[...mine].map(([t, e]) => `${access(e)} ${t}`).join(", ")}.`;
  if (!others.size) return `${head} No other route reaches ${mine.size === 1 ? "that table" : "those tables"}.`;
  const writes = (o: { tables: Map<string, Set<string>> }) => [...o.tables.values()].some((e) => e.has("db-write"));
  const ranked = [...others.values()].sort((a, b) => b.tables.size - a.tables.size || Number(writes(b)) - Number(writes(a)) || byOrdinal(a.label, b.label));
  const lineOf = (o: { label: string; file: string }) => (summary.routeMap ?? []).find((x) => x.filePath === o.file && `${x.httpMethod ?? ""} ${x.path}`.trim() === o.label)?.line;
  const rows = ranked.slice(0, 10).map((o) => {
    const line = lineOf(o);
    return `- ${o.label} (${o.file}${line ? `:${line}` : ""}) — ${[...o.tables].map(([t, e]) => `${access(e)} ${t}`).join(", ")}`;
  });
  if (ranked.length > 10) rows.push(`- … ${ranked.length - 10} more: clarifydoc_data_flows resource="${[...mine.keys()][0]}" entryKind="route"`);
  return [head, ...rows].join("\n");
}

/**
 * The one file defining what `subject` names, by the rule search and extract
 * share (`bestNamed`): its functions, methods and classes matched without
 * case, the exact spelling first, production code before tests. None when
 * several files remain — the parts then list them.
 */
function namedHome(summary: ProjectAnalysis, subject: string): string | undefined {
  const want = subject.toLowerCase();
  const matches = (s: string) => symbolAnswersTo(s, want);
  const defs: Array<{ file: string; name: string }> = [];
  for (const c of summary.complexity ?? []) for (const f of c.functions) if (matches(f.functionName)) defs.push({ file: c.filePath, name: f.functionName });
  for (const n of summary.classGraph?.nodes ?? []) if (!n.isFile && !n.isExternal && matches(n.name)) defs.push({ file: n.filePath, name: n.name });
  const files = new Set(bestNamed(subject, defs, (d) => d.name, (d) => isTestPath(summary, d.file)).map((d) => d.file));
  return files.size === 1 ? [...files][0] : undefined;
}

/** The one file whose functions include `symbol` exactly, when only one does (a function nothing calls has no link to find it by). */
function definedIn(summary: ProjectAnalysis, symbol: string): string | undefined {
  const files = (summary.complexity ?? []).filter((c) => c.functions.some((f) => f.functionName === symbol)).map((c) => c.filePath);
  return files.length === 1 ? files[0] : undefined;
}

/** The tests that reach a subject through the call graph, and how to run them; saying so when none does. */
export function testsPart(summary: ProjectAnalysis, targets: ReadonlyArray<{ file: string; symbol: string }>): string {
  const { tests, commands } = testsReaching(summary, targets);
  // What a coverage run saw execute it, test by test: measured, where the call graph only guesses.
  const m = measuredTestsFor(summary, targets);
  const measured = m
    ? [
        `Measured — the coverage run saw these execute it (per-test contexts from ${m.from.join(", ")}; ${Math.min(m.tests.length, 8)} of ${m.tests.length + m.more}):`,
        ...m.tests.slice(0, 8).map((t) => `- ${measuredLabel(t, true)}`),
        ...(tests.length ? ["", "Through the call graph:"] : []),
      ]
    : [];
  if (!tests.length && !measured.length) return "None of the analysed tests reaches it through the call graph.";
  return [
    ...measured,
    ...tests.slice(0, 8).map((t) => `- ${t.symbol} (${t.file}:${t.line})${t.depth > 1 ? ` — ${t.depth} calls away` : ""}`),
    ...(tests.length > 8 ? [`- … ${tests.length - 8} more`] : []),
    ...commands.map((c) => `\nRun: \`${c.command}\``),
  ].join("\n");
}

/** Another tool's answer, or null when it failed or does not exist. */
async function toolText(tools: McpTool[], name: string, args: Record<string, unknown>): Promise<string | null> {
  const t = tools.find((x) => x.name === name);
  if (!t) return null;
  try {
    const r = await t.handler(args);
    return r.isError ? null : r.text;
  } catch {
    return null;
  }
}

function label(r: Row | RouteInfo): string {
  return `${r.httpMethod ? `${r.httpMethod.toUpperCase()} ` : ""}${r.path}`;
}

type Kind = "route" | "screen" | "symbol" | "file" | "community";

function guessKind(subject: string, summary: ProjectAnalysis): Kind {
  if (VERB.test(subject) || subject.startsWith("/")) return "route";
  if ((summary.files ?? []).includes(subject)) return "file";
  if ((summary.screens ?? []).some((s) => s.name === subject)) return "screen";
  // A community's name is a phrase ("Orders API"), never a function's.
  if (/\s/.test(subject) && communityOf(subject, summary)) return "community";
  return "symbol";
}

/** The community a subject names — by name, slug or id, case-insensitively — when exactly one does. */
function communityOf(subject: string, summary: ProjectAnalysis): string | null {
  const s = subject.trim().toLowerCase();
  const ids = Object.keys(summary.communities ?? {});
  const hits = ids.filter((id) => id.toLowerCase() === s || summary.communityNames?.[id]?.name.toLowerCase() === s || summary.communityNames?.[id]?.slug.toLowerCase() === s);
  return hits.length === 1 ? hits[0]! : null;
}

/** A community's routes, screens and entities: what its files declare. */
function communityHolds(summary: ProjectAnalysis, members: ReadonlySet<string>): string {
  const routes = (summary.routeMap ?? []).filter((r) => r.filePath && members.has(r.filePath));
  const screens = (summary.screens ?? []).filter((x) => members.has(x.filePath));
  const entities = (summary.entityGraph?.nodes ?? []).filter((n) => members.has(n.filePath));
  const lines: string[] = [];
  const list = <T>(title: string, items: T[], show: (t: T) => string) => {
    if (!items.length) return;
    lines.push(`${title} (${items.length}): ${items.slice(0, 12).map(show).join(", ")}${items.length > 12 ? ", …" : ""}`);
  };
  list("Routes", routes, (r) => `${r.httpMethod ? `${r.httpMethod.toUpperCase()} ` : ""}${r.path}`);
  list("Screens", screens, (x) => x.name);
  list("Entities", entities, (n) => n.name);
  return lines.length ? lines.join("\n") : "None of its files declares a route, a screen or an entity.";
}

/** The other communities this one imports from, and those importing from it, by file edges. */
function communityEdges(summary: ProjectAnalysis, id: string): string {
  const of = new Map<string, string>();
  for (const [cid, files] of Object.entries(summary.communities ?? {})) for (const f of files) of.set(f, cid);
  const outgoing = new Map<string, number>();
  const incoming = new Map<string, number>();
  for (const [from, targets] of Object.entries(summary.componentGraph ?? {})) {
    for (const to of targets) {
      const a = of.get(from);
      const b = of.get(to);
      if (!a || !b || a === b) continue;
      if (a === id) outgoing.set(b, (outgoing.get(b) ?? 0) + 1);
      if (b === id) incoming.set(a, (incoming.get(a) ?? 0) + 1);
    }
  }
  const name = (cid: string) => summary.communityNames?.[cid]?.name ?? `community ${cid}`;
  const show = (m: Map<string, number>) => [...m].sort((x, y) => y[1] - x[1]).slice(0, 8).map(([cid, n]) => `${name(cid)} (${n})`).join(", ");
  const lines = [
    outgoing.size ? `Imports from: ${show(outgoing)}` : "Imports from no other community.",
    incoming.size ? `Imported by: ${show(incoming)}` : "No other community imports from it.",
  ];
  return lines.join("\n");
}

/**
 * A tool's own `Next:` line is about that tool alone; the pack ends with its
 * own. Its freshness note (`⚠ …`) is said once, under the pack's heading.
 */
function stripNext(text: string): string {
  return text.split("\n").filter((l) => !/^Next:/.test(l) && !/^⚠ /.test(l)).join("\n").trim();
}

/** A section cut at a line boundary to `tokens`. */
function cut(section: string, tokens: number): string {
  const max = tokens * 4;
  const head = cutText(section, max);
  const at = head.lastIndexOf("\n");
  return `${at > 0 ? head.slice(0, at) : head}\n… (cut to fit)`;
}

/** A god file's seams: each group's functions, what it touches and what moving it out costs. */
function seamsPart(seams: readonly FileSeam[]): string {
  return seams
    .map((s, i) => {
      const names = s.functions.join(", ") + (s.functionCount > s.functions.length ? `, +${s.functionCount - s.functions.length} more` : "");
      const cost = s.externalFacing
        ? `${s.moves} move freely; ${s.externalFacing} are called from ${s.callerFiles} other file(s), which a split must update`
        : "no resolved caller in another file — a lower bound: an unresolved call, a framework or a tag may still reach it, so check clarifydoc_trace direction=callers before moving it";
      return `${i + 1}. ${s.functionCount} functions, ${s.lines} lines${s.boundaries.length ? `, touches ${s.boundaries.join(", ")}` : ""}: ${names}\n   ${cost}`;
    })
    .join("\n");
}
