/** Project-level tools: status, (re-)analyze, search, health, git impact. */

import { atLeastConfidence, parseConfidence } from "../../core/dead-code.js";
import { describeDrivers, describeGates } from "../../core/refactor-pressure.js";
import { byOrdinal } from "../../core/ordinal.js";
import { inlineRouteDefinitions } from "../../core/route-symbol.js";
import { DEFAULT_BASE_PREFIXES } from "../../core/route-linker.js";
import { visibleName, visibleNames } from "../../core/visible-text.js";
import { parseJson } from "../../core/cut-text.js";
import { asksAboutTests, normalize, rankCandidates, type Candidate, type RankedCandidate, type SearchKind } from "../search-rank.js";
import { BodyIndex, thrownTypes, type BodyHit } from "../body-search.js";
import { glob } from "../../core/glob.js";
import { DEFAULT_IGNORE } from "../../core/build-output.js";
import { readFile } from "fs/promises";
import { join } from "path";
import type { McpTool } from "../protocol.js";
import type { ImpactDiffResult } from "../../core/impact-diff.js";
import { AnalysisCancelledError, EngineOlderError, describeRun, type LoadedAnalysis } from "../store.js";
import type { FileChurnInfo, PatternInfo, ProjectAnalysis, ProjectDependency, RefactorPressureInfo, VulnerableReach } from "../../types/analysis.js";
import {
  ago,
  bulletList,
  cap,
  contains,
  enumArg,
  facts,
  joinLines,
  loc,
  numberArg,
  requiredStringArg,
  routeLabel,
  stringArg,
  stringArrayArg,
  tally,
  countMap,
  booleanArg,
  plural, routeGuardNote,
  OFFSET_SCHEMA,
  offsetArg,
} from "../format.js";
import { isGeneratedFile } from "../../core/generated-file-detector.js";
import { isTestPath, projectName, requireAnalysis, stalenessHint, statusReport, type ToolContext } from "./context.js";
import { latencySection } from "../usage.js";
import { requestedWorktree, resolveImpactWorktree } from "../impact-worktree.js";
import { filterToDrop, missHeadline, noResults, termDiagnosis } from "../empty.js";

export function statusTool(ctx: ToolContext): McpTool {
  return {
    name: "clarifydoc_status",
    title: "ClarifyDoc analysis status",
    description: "Use first: what is mapped (frameworks, sub-projects, counts of routes, screens, links, traces, entities, findings) and how fresh it is. `lint`: rows that contradict each other.",
    inputSchema: { type: "object", properties: { lint: { type: "boolean" } }, additionalProperties: false },
    handler: async (args) => {
      if (!(await ctx.store.exists())) {
        const blocked = await ctx.store.summaryBlocked();
        if (blocked) return { text: ctx.store.unreadableMessage(blocked), isError: true };
      }
      if (!(await ctx.store.exists()) && !ctx.store.allowColdStart) {
        return {
          text:
            `No ClarifyDoc analysis exists for ${ctx.store.projectRoot} (expected ${ctx.store.summaryPath}).\n` +
            `This server cannot run one itself. Analyze from VS Code (ClarifyDoc: Analyze Workspace) or run \`${ctx.store.analyzeCommand}\`.`,
          isError: true,
        };
      }
      const loaded = await requireAnalysis(ctx);
      const report = await statusReport(loaded, ctx.store);
      const latency = latencySection(ctx.usage?.() ?? []);
      const withLatency = latency.length ? joinLines([report, "", ...latency]) : report;
      if (!booleanArg(args, "lint")) return { text: withLatency };
      // `clarifydoc lint`: what the analysis says about itself that cannot all be true — reads every per-file JSON.
      const { countByRule, lintAnalysis, loadFileAnalyses } = await import("../../core/analysis-lint.js");
      const found = lintAnalysis(loaded.summary, await loadFileAnalyses(loaded.analysisDir, loaded.summary.files ?? []));
      return {
        text: joinLines([
          withLatency,
          "",
          `## Lint: ${found.length === 0 ? "no contradictions in the analysis's own facts" : `${plural(found.length, "contradiction")} (${Object.entries(countByRule(found)).map(([r, n]) => `${r} ${n}`).join(", ")})`}`,
          ...found.slice(0, 40).map((f) => `- ${f.rule}${f.file ? ` ${loc(f.file, f.line)}` : ""} — ${f.message}`),
          found.length > 40 ? `  … ${found.length - 40} more — \`clarifydoc lint ${loaded.analysisDir}\` lists them all` : "",
        ]),
      };
    },
  };
}

export function analyzeTool(ctx: ToolContext): McpTool {
  return {
    name: "clarifydoc_analyze",
    title: "Re-analyze the project",
    description: "Use after edits: re-runs the analysis incrementally; writes only the analysis directory. `full` re-parses all, `cancel` stops a run, `report` writes report.html.",
    inputSchema: {
      type: "object",
      properties: {
        full: { type: "boolean" },
        cancel: { type: "boolean" },
        report: { type: "boolean" },
      },
      additionalProperties: false,
    },
    readOnly: false,
    handler: async (args, extras) => {
      if (booleanArg(args, "cancel")) {
        return {
          text: ctx.store.cancel()
            ? "Cancelled: the run stops at its next step. The other tools read the previous analysis."
            : "No analysis is running.",
        };
      }
      const full = booleanArg(args, "full");
      const started = Date.now();
      let outcome: Awaited<ReturnType<typeof ctx.store.refreshWithin>>;
      try {
        outcome = await ctx.store.refreshWithin({ full }, (st) => extras?.progress?.(describeRun(st), st.done, st.total));
      } catch (err) {
        if (err instanceof AnalysisCancelledError || err instanceof EngineOlderError) return { text: err.message };
        throw err;
      }
      if ("pending" in outcome) {
        return {
          text:
            `The analysis is still running (${describeRun(outcome.pending)}). It goes on in the background: ` +
            `call clarifydoc_analyze again to wait for this same run (it will not start another), or use the other ` +
            `tools meanwhile — they read the previous analysis until this one is written. cancel=true stops it.`,
        };
      }
      const result = outcome.done;
      const loaded = await requireAnalysis(ctx);
      // `clarifydoc report`: the interactive viewer as one file, never opened from here (the agent says where it is).
      let reportLine = "";
      if (booleanArg(args, "report")) {
        const { generateHtmlReport } = await import("../../core/html-report.js");
        reportLine = `Report written: ${await generateHtmlReport({ analysisDir: loaded.analysisDir, openBrowser: false })} — open it in a browser.`;
      }
      return {
        text: joinLines([
          ...(reportLine ? [reportLine] : []),
          result.upToDate
            ? `Already up to date (checked in ${((Date.now() - started) / 1000).toFixed(1)}s): no file, option or git state changed since the last analysis of ${result.fileCount} files.`
            : `Analysis complete in ${((Date.now() - started) / 1000).toFixed(1)}s (${full ? "full re-scan" : result.docsOnly ? "only documentation changed: doc drift re-checked, the rest kept" : "incremental"}): ${result.fileCount} files.`,
          result.upToDate ? "" : await whatChanged(ctx.store.analysisDir, started),
          "",
          await statusReport(loaded, ctx.store),
        ]),
      };
    },
  };
}

const SEARCH_KINDS: readonly SearchKind[] = ["route", "screen", "file", "symbol", "entity", "api-call"];

/** What the call graph says about an advisory's vulnerable functions, as a suffix of its line; nothing for a package-level advisory. */
function reachNote(reach: VulnerableReach | undefined): string {
  if (!reach) return "";
  const c = reach.calls?.[0];
  switch (c ? reach.status : reach.status === "reachable" || reach.status === "called" ? "unknown" : reach.status) {
    case "unknown": return ` — ${reach.status}`;
    case "reachable": return ` — REACHABLE: ${c!.symbol} called at ${c!.file}:${c!.line}, from ${c!.from} (${(c!.path ?? []).map((k) => k.slice(k.indexOf("::") + 2)).join(" -> ")})`;
    case "called": return ` — vulnerable function ${c!.symbol} called at ${c!.file}:${c!.line}, no route or entry point traced to it`;
    case "not-called": return " — vulnerable functions not called";
    default: return " — reach not judged (the advisory names methods)";
  }
}

/** One ranked row: a symbol found by a name it is imported under says which. */
function hitLine(hit: RankedCandidate, query: string): string {
  const importedAs = hit.kind === "symbol" && hit.via === "aka" ? hit.aka?.find((a) => normalize(a) === normalize(query)) ?? hit.aka?.[0] : undefined;
  return `${kindTag(hit.kind)} ${hit.text}${hit.via === "doc" ? ` · doc: ${hit.doc}` : ""}${importedAs ? ` · imported as ${importedAs}` : ""}`;
}

/** How many routes and screens a hit's "reached from" line names before it says `(+N)`. */
const MAX_REACHED_FROM = 3;

/**
 * For a file, symbol or class hit: the routes and screens whose execution reaches its file, from the
 * file's blast radius (an O(1) lookup, run only for the hits a page shows). Display only — ranking has
 * already happened, and nothing here feeds back into it. File granularity: a lower bound, never exact.
 */
function reachSuffix(hit: RankedCandidate, loaded: LoadedAnalysis): string {
  if (!hit.path || (hit.kind !== "symbol" && hit.kind !== "file")) return "";
  const t = loaded.index.byFile.get(hit.path)?.blast?.traceImpact;
  if (!t) return "";
  const names = [...t.routes.map((r) => `${r.method ?? "ANY"} ${r.path}`), ...t.screens.map((s) => s.name)];
  const total = Math.max(t.routeCount + t.screenCount, names.length);
  if (total === 0) return "";
  const shown = names.slice(0, MAX_REACHED_FROM);
  const more = total - shown.length;
  return `\n  reached from: ${shown.join(", ")}${more > 0 ? ` (+${more})` : ""}`;
}

function kindTag(kind: SearchKind): string {
  return `[${kind}]`;
}

/**
 * Every searchable thing in the analysis, flattened into one candidate list.
 *
 * Lives outside the handler so a miss can re-run it across ALL kinds and say
 * what a narrower `kinds` filter cost. A second pass over the analysis is not
 * worth it on a hit; on a result with nothing in it, a hint carrying a real
 * count is the cheapest thing this server can offer.
 */
/**
 * A route path below its mount: the path its own router wrote when core composed a mount onto it
 * (`RouteInfo.localPath`), else the path with the first conventional base it starts with (`/api/v1`, `/api`, …)
 * taken off, or nothing.
 */
function pathBelowBase(path: string, localPath?: string): string[] {
  if (localPath && path.endsWith(localPath)) return [localPath];
  const base = BASES_WITH_SLASH.find((b) => path.startsWith(b));
  return base ? [path.slice(base.length - 1)] : [];
}
const BASES_WITH_SLASH = DEFAULT_BASE_PREFIXES.map((b) => `${b}/`);

/** The most matched files whose generated state is read from their analysis (the summary holds roots only). */
const GENERATED_CHECKED = 200;

/**
 * Flags the matched candidates that live in a generated file: under a generated root, named like generator
 * output, or carrying the generator's banner (`FileAnalysis.generated`, read for the matched files only).
 * True when any was flagged, so the caller ranks again.
 */
async function markGenerated(ctx: ToolContext, loaded: LoadedAnalysis, candidates: Candidate[], ranked: readonly RankedCandidate[]): Promise<boolean> {
  const roots = (loaded.summary.generatedRoots ?? []).map((r) => `${r.replace(/\\/g, "/").replace(/\/$/, "")}/`);
  const verdict = new Map<string, boolean>();
  for (const hit of ranked) {
    if (!hit.path || verdict.has(hit.path) || verdict.size >= GENERATED_CHECKED) continue;
    if (roots.some((r) => hit.path!.startsWith(r) || hit.path!.includes(`/${r}`)) || isGeneratedFile(hit.path)) {
      verdict.set(hit.path, true);
      continue;
    }
    verdict.set(hit.path, (await ctx.store.fileAnalysis(hit.path))?.generated === true);
  }
  let any = false;
  for (const c of candidates) {
    if (c.path && verdict.get(c.path)) {
      c.generated = true;
      any = true;
    }
  }
  return any;
}

function searchCandidates(loaded: LoadedAnalysis, kinds: Set<SearchKind>, query: string, docs?: DocLookup): Candidate[] {
  const { summary, index } = loaded;
  const weightOf = (path: string | null | undefined): number =>
    (path ? index.byFile.get(path)?.blast?.impactScore : 0) ?? 0;
  const isTest = (path: string | null | undefined): boolean => !!path && isTestPath(summary, path);
  const candidates: Candidate[] = [];

  if (kinds.has("route")) {
    for (const route of summary.routeMap ?? []) {
      const path = (route as { filePath?: string }).filePath ?? null;
      candidates.push({
        kind: "route",
        name: route.path,
        nameIsPath: true,
        isEndpoint: route.kind === "api",
        // Policies, roles, schemes and versions are search terms too:
        // "Permission.ManageSquad" or "v5" should find the routes they guard.
        aka: [
          ...(route.handler ? [route.handler] : []),
          // The path as its controller writes it, below the conventional base it is mounted under
          // (`/api/clubs/feed` answers "/clubs/feed"), as the route linker meets a client's call.
          ...pathBelowBase(route.path, route.localPath),
          ...(route.auth?.policies ?? []),
          ...(route.auth?.roles ?? []),
          ...(route.auth?.schemes ?? []),
          ...(route.versions ?? []).map((v) => `v${v}`),
        ],
        path,
        line: route.line ?? null,
        weight: weightOf(path),
        text: `${routeLabel(route.httpMethod, route.path)} [${route.kind}]${
          route.handler ? ` → ${route.handler}` : ""
        }${routeGuardNote(route)} (${loc(path, route.line)})`,
      });
    }
  }

  if (kinds.has("screen")) {
    for (const screen of summary.screens ?? []) {
      // ScreenInfo has no line of its own; its first component is the closest
      // thing to "where the screen starts", and a row that can be opened at a
      // line outranks one that cannot.
      const line = screen.components.find((c) => c.line > 0)?.line ?? null;
      candidates.push({
        kind: "screen",
        name: screen.name,
        aka: [screen.caption, screen.routePath].filter((v): v is string => Boolean(v)),
        path: screen.filePath,
        line,
        weight: weightOf(screen.filePath),
        text: `${screen.name}${screen.routePath ? ` @ ${screen.routePath}` : ""} (${loc(
          screen.filePath,
          line,
        )}) · ${screen.components.length} components`,
      });
    }
  }

  if (kinds.has("symbol")) {
    const importedAs = importAliases(summary);
    for (const file of summary.complexity ?? []) {
      const test = isTest(file.filePath);
      for (const fn of file.functions) {
        const aka = importedAs.get(`${file.filePath}::${fn.functionName}`);
        candidates.push({
          kind: "symbol",
          name: fn.functionName,
          ...(aka ? { aka } : {}),
          ...(test ? { test } : {}),
          doc: fn.line ? docs?.get(file.filePath)?.get(fn.line) : undefined,
          path: file.filePath,
          line: fn.line ?? null,
          weight: weightOf(file.filePath),
          text: `${fn.functionName}() (${loc(file.filePath, fn.line)}) · complexity ${fn.complexity}`,
        });
      }
    }
    // A route written with an inline handler is a definition too; a search that includes routes has its row already.
    if (!kinds.has("route")) {
      for (const d of inlineRouteDefinitions(summary)) {
        candidates.push({
          kind: "symbol",
          name: d.symbol,
          ...(isTest(d.file) ? { test: true } : {}),
          path: d.file,
          line: d.line,
          weight: weightOf(d.file),
          text: `${d.symbol} (${loc(d.file, d.line)}) · inline handler, ${d.endLine - d.line + 1} lines`,
        });
      }
    }
    for (const node of summary.classGraph?.nodes ?? []) {
      if (node.isFile || node.isExternal) continue;
      // `ClassGraphNode` carries no line, so this row can only be opened at
      // the file. Where the class body is also a complexity entry the loop
      // above already emitted a locatable row for it.
      const aka = importedAs.get(`${node.filePath}::${node.name}`);
      candidates.push({
        kind: "symbol",
        name: node.name,
        ...(aka ? { aka } : {}),
        ...(isTest(node.filePath) ? { test: true } : {}),
        doc: docs?.get(node.filePath)?.get(node.name),
        path: node.filePath,
        line: null,
        weight: weightOf(node.filePath),
        text: `${node.name} ${node.isInterface ? "(interface)" : "(class)"} (${
          node.filePath
        }) · refs in ${node.inboundCount} / out ${node.outboundCount}`,
      });
    }
  }

  if (kinds.has("entity")) {
    for (const node of summary.entityGraph?.nodes ?? []) {
      const columnHit = node.columns.some((c) => normalize(c.name) === normalize(query));
      candidates.push({
        kind: "entity",
        name: node.name,
        aka: columnHit ? node.columns.map((c) => c.name) : undefined,
        path: node.filePath,
        line: node.line ?? null,
        weight: weightOf(node.filePath),
        text: `${node.name} [${node.kind}${node.orm ? `, ${node.orm}` : ""}] (${loc(
          node.filePath,
          node.line,
        )}) · ${node.columns.length} columns${columnHit ? " · column matches query" : ""}`,
      });
    }
  }

  if (kinds.has("api-call")) {
    for (const call of summary.apiCalls ?? []) {
      const path = (call as { filePath?: string }).filePath ?? null;
      candidates.push({
        kind: "api-call",
        name: call.target ?? call.name,
        aka: call.target ? [call.name] : undefined,
        path,
        line: call.line ?? null,
        weight: weightOf(path),
        text: `${call.target ?? call.name} (${loc(path, call.line)})`,
      });
    }
  }

  if (kinds.has("file")) {
    for (const path of index.pathLookup.values()) {
      const f = index.byFile.get(path);
      // A file is named by its basename, not by its whole path — otherwise
      // every file under `src/prisma/` scores as well as `prisma-client.ts`
      // does. The directory still matches, one tier lower.
      candidates.push({
        kind: "file",
        name: path.slice(path.lastIndexOf("/") + 1),
        path,
        line: null,
        weight: weightOf(path),
        text: `${path}${f?.layer ? ` [${f.layer}]` : ""}${
          f?.complexity ? ` · complexity ${f.complexity.totalComplexity}` : ""
        }`,
      });
    }
  }
  return candidates;
}

/** Most other names one definition is imported under that search lists for it. */
const MAX_IMPORT_ALIASES = 5;
const importAliasCache = new WeakMap<ProjectAnalysis, Map<string, string[]>>();

/**
 * The other names a definition is imported under (`import { Car as FleetCar }`,
 * `import pump from "./tyre"` for `inflate`), keyed `file::symbol`: what an
 * import's reference link calls the symbol it reaches. A search for the local
 * name finds the definition, as a trace already does.
 */
function importAliases(summary: ProjectAnalysis): Map<string, string[]> {
  const cached = importAliasCache.get(summary);
  if (cached) return cached;
  const out = new Map<string, string[]>();
  for (const l of summary.symbolLinks ?? []) {
    if (l.relation !== "reference" || l.sourceSymbol !== "(reference)" || !l.callName || l.callName.includes(".")) continue;
    if (l.callName === l.targetSymbol || l.targetSymbol.endsWith(`.${l.callName}`)) continue;
    const key = `${l.targetFile}::${l.targetSymbol}`;
    const names = out.get(key);
    if (!names) out.set(key, [l.callName]);
    else if (!names.includes(l.callName) && names.length < MAX_IMPORT_ALIASES) names.push(l.callName);
  }
  importAliasCache.set(summary, out);
  return out;
}

export function searchTool(ctx: ToolContext): McpTool {
  return {
    name: "clarifydoc_search",
    title: "Search the code map",
    description: "Use to find a route, screen, file, symbol, entity or API call by name, or with `body` by what its code or doc says; path:line results. `throws`, `signature` filter bodies.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words or a name; camelCase splits." },
        kinds: { type: "array", items: { type: "string", enum: [...SEARCH_KINDS] } },
        limit: { type: "number" },
        offset: OFFSET_SCHEMA,
        body: { type: "boolean" },
        throws: { type: "string", description: "Thrown type." },
        signature: { type: "string", description: "Signature substring." },
      },
      required: ["query"],
      additionalProperties: false,
    },
    handler: async (args) => {
      const query = requiredStringArg(args, "query");
      const throwsFilter = typeof args.throws === "string" && args.throws.trim() ? args.throws.trim() : null;
      const signatureText = typeof args.signature === "string" && args.signature.trim() ? args.signature.trim().toLowerCase() : null;
      const wantBody = args.body === true || throwsFilter !== null;
      const limit = numberArg(args, "limit", 12, { max: 100 });
      const offset = offsetArg(args);
      const requested = stringArrayArg(args, "kinds")
        .map((k) => k.toLowerCase())
        .filter((k): k is SearchKind => (SEARCH_KINDS as readonly string[]).includes(k));
      const kinds = new Set<SearchKind>(requested.length ? requested : SEARCH_KINDS);
      const loaded = await requireAnalysis(ctx);
      const { summary } = loaded;
      const signatureFilter = signatureText !== null;
      // A signature filter is about functions: only symbols can pass it.
      // A body search also ranks functions and classes by their doc comments, one tier below every name match;
      // reading them costs a pass over the per-file analyses, which a body search pays for its index anyway.
      const docs = wantBody ? await docLookupFor(loaded, ctx) : undefined;
      const candidates = searchCandidates(loaded, signatureFilter ? new Set<SearchKind>(["symbol"]) : kinds, query, docs);

      // Strict first: every term must be present. Only when that finds nothing at
      // all does a looser any-term pass run, so a multi-word query degrades to
      // partial matches instead of to silence.
      let ranked = rankCandidates(candidates, query);
      const loose = ranked.length === 0;
      if (loose) ranked = rankCandidates(candidates, query, { loose: true });
      // A definition in a generated file answers after a shipped one of the same score.
      if (await markGenerated(ctx, loaded, candidates, ranked)) {
        ranked = rankCandidates(candidates, query, loose ? { loose: true } : {});
      }

      // Signature filters read each candidate function's declared parameters and return type.
      const signatureOf = signatureLookup(ctx);
      if (signatureFilter) {
        const kept: typeof ranked = [];
        for (const hit of ranked) {
          if (hit.path && (await signatureOf(hit.path, hit.name, hit.line)).some((sig) => passes(sig, signatureText!))) kept.push(hit);
        }
        ranked = kept;
      }

      let bodyHits: BodyHit[] = [];
      let bodyNote: string | null = null;
      if (wantBody) {
        const index = await bodyIndexFor(loaded, ctx.store.projectRoot);
        let raw = index.search(query === "*" ? throwsFilter ?? query : query, 200, (doc) => !throwsFilter || thrownTypes(doc).some((t) => t.toLowerCase().includes(throwsFilter.toLowerCase())));
        // A test spells out the behaviour it checks, so it outscores the code doing it: the code
        // comes first, tests after — unless the question is about tests.
        if (!asksAboutTests(query)) {
          const isTest = (file: string) => summary.fileLayerMap?.[file] === "test";
          raw = [...raw.filter((h) => !isTest(h.doc.file)), ...raw.filter((h) => isTest(h.doc.file))];
        }
        for (const hit of raw) {
          if (signatureFilter && !(await signatureOf(hit.doc.file, hit.doc.name, hit.doc.line)).some((sig) => passes(sig, signatureText!))) continue;
          // A function the name search already listed is not listed twice.
          if (ranked.some((r) => r.kind === "symbol" && r.path === hit.doc.file && r.line === hit.doc.line)) continue;
          bodyHits.push(hit);
          if (bodyHits.length >= limit) break;
        }
        // A thrown-type filter is about bodies: name matches say nothing about what a function throws.
        if (throwsFilter) ranked = [];
        const sections = index.docs.filter((d) => d.kind === "doc").length;
        bodyNote = `${index.docs.length - sections} function bodies${sections ? ` and ${plural(sections, "doc section")}` : ""} indexed${index.skipped ? `, ${plural(index.skipped, "file")} left out (too large or unreadable)` : ""}.`;
      }

      if (ranked.length === 0 && bodyHits.length > 0) {
        return {
          text: joinLines([
            `# Search: "${query}"`,
            "",
            `No name matches · ${plural(bodyHits.length, "body or doc section", "bodies or doc sections")} that match`,
            "",
            ...bodyLines(bodyHits),
            "",
            bodyNote ?? "",
          ]),
        };
      }

      if (ranked.length === 0) {
        // Two things can make a search miss: the query, or the filter. Both are
        // answerable here — re-ranking the other kinds and each term on its own
        // costs one more pass over an analysis that is already in memory.
        const narrowed =
          requested.length > 0 && requested.length < SEARCH_KINDS.length
            ? rankCandidates(searchCandidates(loaded, new Set(SEARCH_KINDS), query), query).length
            : 0;
        const diagnosis = termDiagnosis(candidates, query);
        return {
          text: noResults({
            headline: `No matches for "${query}" in ${projectName(summary)}.`,
            holds: [
              `${plural(summary.files.length, "file")} analyzed${
                requested.length ? `; kinds searched: ${requested.join(", ")}` : ""
              }.`,
              diagnosis?.text,
            ],
            next: [
              narrowed > 0 && `clarifydoc_search query="${query}" without \`kinds\` (${plural(narrowed, "hit")})`,
              diagnosis && `clarifydoc_search query="${diagnosis.best}"`,
              await stalenessHint(ctx.store),
            ],
          }),
        };
      }

      const counts = tally(ranked, (hit) => hit.kind);
      const header = `${ranked.length} hit${ranked.length === 1 ? "" : "s"} · ${countMap(counts)}`;
      // A question described in words ("sign a token for the user") that no name matches in full:
      // what bodies and docs say answers it better than a name sharing one of its words, so they lead.
      if (wantBody && loose && bodyHits.length > 0 && !throwsFilter) {
        return {
          text: joinLines([
            `# Search: "${query}"`,
            "",
            `No name matches every term · ${plural(bodyHits.length, "body or doc section", "bodies or doc sections")} that match first, then names matching some terms`,
            "",
            ...bodyLines(bodyHits),
            "",
            bodyNote ?? "",
            "",
            `## Names matching some terms`,
            "",
            header,
            "",
            bulletList(ranked, limit, (hit) => hitLine(hit, query) + reachSuffix(hit, loaded), { offset }),
          ]),
        };
      }
      const note = loose
        ? [`No result matches every term — showing results matching some of them.`, ""]
        : [];
      return {
        text: joinLines([
          `# Search: "${query}"`,
          "",
          header,
          "",
          ...note,
          bulletList(ranked, limit, (hit) => hitLine(hit, query) + reachSuffix(hit, loaded), { offset }),
          ...(wantBody
            ? ["", `## In function bodies and docs`, "", ...(bodyHits.length ? bodyLines(bodyHits) : ["(no further body or doc matches)"]), "", bodyNote ?? ""]
            : []),
        ]),
      };
    },
  };
}

/** Body hits as result lines: the function or doc section, where it is, and the line that matched. */
function bodyLines(hits: readonly BodyHit[]): string[] {
  return hits.map((h) => h.doc.kind === "doc"
    ? `- [doc] ${h.doc.name} (${h.doc.file}:${h.doc.line}) · L${h.best.n}: ${h.best.text}`
    : `- [fn] ${h.doc.name}() (${h.doc.file}:${h.doc.line}) · L${h.best.n}: ${h.best.text}`);
}

/** Per file: a function's doc comment by its line, a class's by its name. */
type DocLookup = Map<string, Map<number | string, string>>;

/** One doc lookup per loaded analysis, read from the per-file analyses of the files that declare functions. */
const DOC_LOOKUPS = new WeakMap<object, Promise<DocLookup>>();

function docLookupFor(loaded: LoadedAnalysis, ctx: ToolContext): Promise<DocLookup> {
  let lookup = DOC_LOOKUPS.get(loaded.summary);
  if (!lookup) {
    const files = new Set<string>();
    for (const f of loaded.summary.complexity ?? []) if (f.functions.length) files.add(f.filePath);
    for (const n of loaded.summary.classGraph?.nodes ?? []) if (!n.isFile && !n.isExternal && n.filePath) files.add(n.filePath);
    lookup = (async () => {
      const out: DocLookup = new Map();
      const queue = [...files].sort();
      const worker = async () => {
        for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
          const a = await ctx.store.fileAnalysis(file);
          if (!a) continue;
          const docs = new Map<number | string, string>();
          for (const fn of a.functions) if (fn.doc) docs.set(fn.line, fn.doc);
          for (const cls of a.classes) {
            if (cls.doc) docs.set(cls.name, cls.doc);
            for (const m of cls.methods ?? []) if (m.doc) docs.set(m.line, m.doc);
          }
          if (docs.size) out.set(file, docs);
        }
      };
      await Promise.all(Array.from({ length: 8 }, worker));
      return out;
    })();
    DOC_LOOKUPS.set(loaded.summary, lookup);
  }
  return lookup;
}

/** One body index per loaded analysis (a reload is a new summary object, so a new index). */
const BODY_INDEXES = new WeakMap<object, Promise<BodyIndex>>();

function bodyIndexFor(loaded: LoadedAnalysis, projectRoot: string): Promise<BodyIndex> {
  let index = BODY_INDEXES.get(loaded.summary);
  if (!index) {
    const spans = (loaded.summary.complexity ?? []).map((f) => ({
      file: f.filePath,
      functions: f.functions.map((fn) => ({ name: fn.functionName, line: fn.line, endLine: fn.endLine })),
    }));
    index = (async () => {
      // The project's own Markdown, as doc drift reads it: no dependencies' docs, no changelogs.
      const docs = (await glob("**/*.{md,markdown}", { cwd: projectRoot, ignore: DEFAULT_IGNORE, caseSensitiveMatch: false }).catch(() => [] as string[]))
        .filter((d) => !/(?:^|\/)(?:CHANGELOG|CHANGES|HISTORY|RELEASES?|NEWS)[^/]*$/i.test(d))
        .sort()
        .slice(0, 400);
      return BodyIndex.build(spans, async (file) => {
        try {
          return await readFile(join(projectRoot, file), "utf-8");
        } catch {
          return null;
        }
      }, docs);
    })();
    BODY_INDEXES.set(loaded.summary, index);
  }
  return index;
}

interface Signature {
  params: Array<{ name: string; type: string | null }>;
  returnType: string | null;
}

/** The declared signatures of the functions named `name` in a file (at `line` when known), from its per-file JSON. */
function signatureLookup(ctx: ToolContext): (file: string, name: string, line: number | null) => Promise<Signature[]> {
  type Fn = { name: string; short: string; line: number } & Signature;
  const cache = new Map<string, Promise<Fn[]>>();
  return async (file, name, line) => {
    let all = cache.get(file);
    if (!all) {
      all = ctx.store.fileAnalysis(file).then((a): Fn[] =>
        a
          ? [
              ...a.functions.map((f) => ({ name: f.name, short: f.name, line: f.line, params: f.params ?? [], returnType: f.returnType ?? null })),
              ...a.classes.flatMap((c) => c.methods.map((m) => ({ name: `${c.name}.${m.name}`, short: m.name, line: m.line, params: m.params ?? [], returnType: m.returnType ?? null }))),
            ]
          : [],
      );
      cache.set(file, all);
    }
    const leaf = name.split(".").pop()!;
    return (await all)
      .filter((f) => (f.name === name || f.short === leaf) && (line === null || Math.abs(f.line - line) <= 2))
      .map((f) => ({ params: f.params, returnType: f.returnType }));
  };
}

/** The signature mentions `text`: in the return type, or a parameter's name or type. */
function passes(sig: Signature, text: string): boolean {
  return (sig.returnType ?? "").toLowerCase().includes(text) || sig.params.some((p) => p.name.toLowerCase().includes(text) || (p.type ?? "").toLowerCase().includes(text));
}

type HealthCategory =
  | "security"
  | "layers"
  | "complexity"
  | "duplicates"
  | "hotspots"
  | "suggestions"
  | "patterns"
  | "performance"
  | "unused"
  | "dead-code"
  | "concerns"
  | "pressure"
  | "dependencies"
  | "docs";
const HEALTH_CATEGORIES: readonly HealthCategory[] = [
  "security",
  "layers",
  "complexity",
  "duplicates",
  "hotspots",
  "suggestions",
  "patterns",
  "performance",
  "unused",
  "dead-code",
  "concerns",
  "pressure",
  "dependencies",
  "docs",
];

/** Patterns that cost time on the path that runs them. */
function isPerformancePattern(p: PatternInfo): boolean {
  return p.kind === "query-in-loop" || p.kind === "blocking-in-async";
}

/**
 * How many findings each health category holds, unfiltered.
 *
 * One table, read twice: by the scoreboard, and by a category that came back
 * empty — which is exactly when "where should I look instead" needs an answer
 * with numbers in it rather than a list of category names.
 */
function categoryCounts(summary: ProjectAnalysis): Array<[HealthCategory, number]> {
  return [
    ["security", (summary.securityIssues ?? []).length],
    ["layers", (summary.layerViolations ?? []).length + (summary.ruleVerdicts ?? []).filter((r) => r.verdict === "vacuous").length],
    ["complexity", (summary.complexity ?? []).reduce((n, c) => n + c.functions.length, 0)],
    ["duplicates", (summary.duplicates ?? []).length],
    ["hotspots", (summary.hotspots ?? []).length],
    ["suggestions", (summary.suggestions ?? []).length],
    ["patterns", (summary.patterns ?? []).length],
    ["performance", (summary.patterns ?? []).filter(isPerformancePattern).length],
    ["unused", (summary.unusedFiles ?? []).length],
    ["dead-code", (summary.deadCode?.files.length ?? 0) + (summary.deadCode?.exports.length ?? 0) + (summary.deadCode?.unusedImportCount ?? 0)],
    ["concerns", (summary.responsibilityProfiles ?? []).filter((r) => r.concernCount >= 2).length],
    ["pressure", (summary.refactorPressure ?? []).length],
    ["dependencies", (summary.externalPackages ?? []).filter((p) => p.advisories?.length || p.versionSkew || p.used === false).length],
    ["docs", (summary.docDrift?.findings ?? []).length],
  ];
}

/**
 * A drilled-into category with nothing in it would otherwise render a heading
 * and stop. Whether the category is empty or the filters emptied it is the
 * whole difference between "look elsewhere" and "widen the filter", so say
 * which of the two happened.
 */
function noFindings(
  summary: ProjectAnalysis,
  category: HealthCategory,
  filters: Array<[string, unknown]>,
): string {
  const counts = categoryCounts(summary);
  const total = counts.find(([name]) => name === category)?.[1] ?? 0;
  const others = counts.filter(([name, n]) => name !== category && n > 0).sort((a, b) => b[1] - a[1]);
  const filtered = total > 0;
  return noResults({
    headline: missHeadline(`${category} findings`, filters),
    holds: filtered
      ? `The analysis holds ${plural(total, `${category} finding`)} — the filters above removed all of them.`
      : `This analysis has no ${category} findings at all.`,
    next: [
      filtered && `clarifydoc_health category="${category}" with no other argument (${total})`,
      others.length > 0 && `clarifydoc_health category="${others[0]![0]}" (${others[0]![1]})`,
      "clarifydoc_health — the scoreboard for every category",
    ],
  });
}

export function servicesTool(ctx: ToolContext): McpTool {
  return {
    name: "clarifydoc_services",
    title: "Which project calls which",
    description: "Use for which sub-project calls which (HTTP, message bus) and the external services called; each edge with its endpoints and whether deployment states it. `project`: one service's edges.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Sub-project substring." },
        kind: { type: "string", enum: ["http", "bus", "package"] },
        limit: { type: "number" },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const { summary } = await requireAnalysis(ctx);
      const projectFilter = stringArg(args, "project");
      const kind = enumArg(args, "kind", ["http", "bus", "package"] as const);
      const limit = numberArg(args, "limit", 30, { max: 300 });
      const all = summary.projectDependencies ?? [];
      const subProjects = summary.subProjects ?? [];
      const nameOf = new Map(subProjects.map((p) => [p.id, p.name]));
      const name = (id: string) => nameOf.get(id) ?? id;
      const isProject = (id: string) => !!projectFilter && (contains(id, projectFilter) || contains(nameOf.get(id), projectFilter));

      // The hosts outside the analysis the code calls, by the service they belong to.
      const external = (summary.externalServices ?? []).filter((e) => !projectFilter || e.files.some((f) => {
        const p = summary.fileProjects?.[f];
        return !!p && isProject(p);
      }));
      const externalLines = external.length && kind !== "bus"
        ? [
            "",
            `## External services (${external.length})`,
            ...bulletList(external, limit, (e) => `${e.name}${e.known ? "" : " (host)"} — ${plural(e.calls, "call")} from ${plural(e.files.length, "file")}${e.known ? ` · ${e.hosts.join(", ")}` : ""}${e.files.length <= 3 ? ` · ${e.files.join(", ")}` : ""}`),
          ]
        : [];

      // The environment variables the code reads, and the deployed services that set them.
      const envVars = (summary.envVars ?? []).filter((v) => !projectFilter || v.readBy.some((r) => !!r.project && isProject(r.project)));
      const listEnv = envVars.length > 0 && kind !== "bus" && (!!projectFilter || subProjects.length < 2);
      const unset = envVars.filter((v) => v.setBy.length === 0).length;
      const envLines = listEnv
        ? [
            "",
            `## Environment variables (${envVars.length}${unset ? `; ${unset} set by no manifest` : ""})`,
            ...bulletList(envVars, limit, (v) => `${v.name} — read in ${v.readBy.slice(0, 2).map((r) => `${r.file}:${r.line}`).join(", ")}${v.readBy.length > 2 ? ` +${v.readBy.length - 2}` : ""} · ${v.setBy.length ? `set by ${v.setBy.map((x) => `${x.service} (${x.file})`).join(", ")}` : "set by no compose/k8s/Dockerfile"}`),
          ]
        : envVars.length > 0 && kind !== "bus"
          ? ["", `${plural(envVars.length, "environment variable")} read${unset ? `, ${unset} set by no manifest` : ""} — name a \`project\` to list them.`]
          : [];

      // What the CI pipelines ship, and when.
      const ci = (summary.ciDeploys ?? []).filter((d) => !projectFilter || (!!d.project && isProject(d.project)));
      const ciLines = ci.length > 0 && kind !== "bus"
        ? (!!projectFilter || subProjects.length < 2)
          ? ["", `## Deployed by CI (${ci.length})`, ...bulletList(ci, limit, (d) => `${d.kind}${d.path ? ` ${d.path}` : ""} — job \`${d.job}\` in ${d.file}:${d.line}${d.triggers.length ? ` on ${d.triggers.join("; ")}` : ""} · ${d.via}`)]
          : ["", `${plural(ci.length, "CI deploy step")} — name a \`project\` to list what ships it.`]
        : [];

      if (subProjects.length < 2 && all.length === 0) {
        if (externalLines.length || envLines.length || ciLines.length) {
          return { text: joinLines([`# One project — nothing crosses between projects`, ...externalLines, ...envLines, ...ciLines]) };
        }
        return {
          text: noResults({
            headline: "This analysis holds one project, so nothing crosses between projects.",
            holds: `It holds ${plural((summary.apiRouteLinks ?? []).length, "call→route link")} inside that project.`,
            next: ["clarifydoc_routes — every endpoint and the code that calls it"],
          }),
        };
      }

      let deps = all;
      if (kind) deps = deps.filter((d) => d.kind === kind);
      if (projectFilter) deps = deps.filter((d) => isProject(d.from) || isProject(d.to));
      if (deps.length === 0 && (externalLines.length || envLines.length || ciLines.length)) {
        return { text: joinLines([`# No project dependencies${projectFilter ? ` for "${projectFilter}"` : ""}`, ...externalLines, ...envLines, ...ciLines]) };
      }
      if (deps.length === 0) {
        const drop = filterToDrop(all, [
          projectFilter ? { label: "project", keep: (d: ProjectDependency) => isProject(d.from) || isProject(d.to) } : undefined,
          kind ? { label: "kind", keep: (d: ProjectDependency) => d.kind === kind } : undefined,
        ].filter((f) => f !== undefined));
        const known = projectFilter && !subProjects.some((p) => isProject(p.id));
        return {
          text: noResults({
            headline: missHeadline("project dependencies", [["project", projectFilter], ["kind", kind]]),
            holds: [
              `The analysis holds ${plural(all.length, "dependency", "dependencies")} between ${plural(subProjects.length, "sub-project")}.`,
              known && `No sub-project is named like "${projectFilter}": ${cap(subProjects.map((p) => p.name), 8).shown.join(", ")}.`,
            ],
            next: [
              drop && `clarifydoc_services without \`${drop.label}\` (${plural(drop.count, "edge")})`,
              !drop && all.length > 0 && `clarifydoc_services without \`${projectFilter ? "project" : "kind"}\` (${plural(all.length, "edge")})`,
              all.length === 0 && "clarifydoc_routes — calls that link inside each project",
              all.length === 0 && (await stalenessHint(ctx.store)),
            ],
          }),
        };
      }

      const ordered = [...deps].sort((a, b) => b.links - a.links || byOrdinal(a.from, b.from) || byOrdinal(a.to, b.to));
      const endpointCap = projectFilter ? 12 : 6;
      const render = (d: ProjectDependency): string => {
        const head =
          `${name(d.from)} → ${name(d.to)} [${d.kind}] — ` +
          (d.links > 0
            ? `${plural(d.links, "link")}${d.confidence.INFERRED ? ` (${d.confidence.INFERRED} inferred)` : ""}`
            : d.manifest
              ? `declared in ${d.manifest.file}`
              : d.declared
                ? `declared in ${d.declared.file}`
                : "deployment only, no call found in code");
        const dep = (d.deployment ? ` · deployment: ${d.deployment.via ? `${d.deployment.via} in ` : ""}${d.deployment.file}` : "") +
          (d.declared && (d.links > 0 || d.manifest) ? ` · declared in ${d.declared.file}` : "");
        const lines = [head + dep];
        if (d.endpoints.length) {
          const shown = d.endpoints.slice(0, endpointCap).map((e) => (e.links > 1 ? `${e.name} (${e.links})` : e.name));
          const hidden = d.endpointCount - shown.length;
          lines.push(`    ${d.kind === "bus" ? "destinations" : d.kind === "package" ? "packages" : "endpoints"}: ${shown.join(", ")}${hidden > 0 ? ` … +${hidden}` : ""}`);
        }
        return lines.join("\n");
      };
      const projects = new Set(deps.flatMap((d) => [d.from, d.to]));
      return {
        text: joinLines([
          `# Project dependencies — ${plural(deps.length, "edge")} between ${plural(projects.size, "project")}`,
          countMap(tally(deps, (d) => d.kind)),
          "",
          ...bulletList(ordered, limit, render),
          ...externalLines,
          ...envLines,
          ...ciLines,
        ]),
      };
    },
  };
}

/**
 * What the run that just finished changed, from the impact it wrote
 * (`impact-latest.json`, against the run before): the files, and the routes,
 * screens and data they reach. Empty when this run wrote none (a full
 * re-scan, or the first run) — an older file is an earlier run's.
 */
async function whatChanged(analysisDir: string, since: number): Promise<string> {
  let impact: Partial<ImpactDiffResult>;
  try {
    impact = parseJson(await readFile(join(analysisDir, "impact-latest.json"), "utf8")) as typeof impact;
  } catch {
    return "";
  }
  if (!impact.generatedAt || Date.parse(impact.generatedAt) < since) return "";
  const changed = impact.changedFiles ?? [];
  const removed = impact.removedFiles ?? [];
  if (!changed.length && !removed.length) return "";
  const parts = [
    `This run: ${plural(changed.length, "file")} changed${changed.length ? ` (${cap(changed, 5).shown.join(", ")}${changed.length > 5 ? ", …" : ""})` : ""}${removed.length ? `, ${removed.length} removed` : ""}`,
    impact.routeCount ? `reaching ${plural(impact.routeCount, "route")} (${(impact.routes ?? []).slice(0, 3).map((r) => `${r.method ?? ""} ${r.path}`.trim()).join(", ")}${impact.routeCount > 3 ? ", …" : ""})` : "",
    impact.screenCount ? `${plural(impact.screenCount, "screen")}` : "",
    impact.entities?.length ? `data ${impact.entities.slice(0, 3).join(", ")}${impact.entities.length > 3 ? ", …" : ""}` : "",
    impact.risk ? `risk ${impact.risk.level}` : "",
  ].filter(Boolean);
  return `${parts.join("; ")}. clarifydoc_impact gives the detail.`;
}

/** Below these, the share is noise and the line stays out. */
const FIX_LINE_MIN_FILES = 25;
const FIX_LINE_TOP = 10;
const FIX_LINE_DAYS = 182;

/**
 * Whether the files the refactor-pressure ranking puts first are where fixes land: of its top ten,
 * how many had a fix commit in the last six months of history, against the share of all code files
 * with history that did. In-sample — fix history is one of the score's inputs — so it says the
 * ranking agrees with recent fixes, not that it predicts the next ones. Null with no git history,
 * too few files, or no fixes at all.
 */
export function pressureFixLine(summary: {
  fileChurn?: ReadonlyArray<Pick<FileChurnInfo, "file" | "lastTouched" | "lastFix">>;
  refactorPressure?: ReadonlyArray<Pick<RefactorPressureInfo, "filePath" | "score">>;
  complexity?: ReadonlyArray<{ filePath: string }>;
}): string | null {
  const churn = summary.fileChurn ?? [];
  const rows = summary.refactorPressure ?? [];
  // Fixes are counted for code only: the base rate is over code files, where there is a list of them.
  const code = summary.complexity?.length ? new Set(summary.complexity.map((c) => c.filePath)) : null;
  const scoped = code ? churn.filter((c) => code.has(c.file)) : churn;
  if (scoped.length < FIX_LINE_MIN_FILES || rows.length < FIX_LINE_TOP) return null;
  const head = Math.max(...scoped.map((c) => Date.parse(c.lastTouched)).filter(Number.isFinite));
  if (!Number.isFinite(head)) return null;
  const since = head - FIX_LINE_DAYS * 86_400_000;
  const fixed = new Set(scoped.filter((c) => c.lastFix && Date.parse(c.lastFix) >= since).map((c) => c.file));
  if (fixed.size === 0) return null;
  const top = [...rows].sort((a, b) => b.score - a.score || byOrdinal(a.filePath, b.filePath)).slice(0, FIX_LINE_TOP);
  const hits = top.filter((r) => fixed.has(r.filePath)).length;
  const base = fixed.size / scoped.length;
  return (
    `fixes: ${hits} of the ${top.length} highest refactor-pressure files had a fix in the last 6 months of history, ` +
    `against ${(base * 100).toFixed(1)}% of the ${scoped.length} files with history (in-sample: fixes feed the score)`
  );
}

export function healthTool(ctx: ToolContext): McpTool {
  return {
    name: "clarifydoc_health",
    title: "Code health findings",
    description: "Use for the health score and its findings. No `category`: the scoreboard; then drill in (layers lists each team rule's verdict). `severity`, `file`, dead-code `minConfidence` filter.",
    inputSchema: {
      type: "object",
      properties: {
        category: { type: "string", enum: [...HEALTH_CATEGORIES] },
        severity: { type: "string", enum: ["critical", "high", "medium", "low"] },
        file: { type: "string" },
        minConfidence: { type: "string", enum: ["ambiguous", "inferred", "extracted"] },
        limit: { type: "number" },
        offset: OFFSET_SCHEMA,
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const loaded = await requireAnalysis(ctx);
      const { summary } = loaded;
      const minConfidence = enumArg(args, "minConfidence", ["ambiguous", "inferred", "extracted"] as const);
      const floor = parseConfidence(minConfidence);
      const category = enumArg(args, "category", HEALTH_CATEGORIES);
      const limit = numberArg(args, "limit", 25, { max: 300 });
      const offset = offsetArg(args);
      const fileFilter = stringArg(args, "file");
      const severity = enumArg(args, "severity", ["critical", "high", "medium", "low"] as const);
      const rank = { critical: 0, high: 1, medium: 2, low: 3 } as const;
      const inFile = (p: string | undefined) => !fileFilter || contains(p, fileFilter);
      // Echoed back on a miss, so the caller sees which argument emptied the list.
      const filters: Array<[string, unknown]> = [
        ["file", fileFilter],
        ["severity", severity],
        ["minConfidence", minConfidence],
      ];

      if (!category) {
        const health = summary.healthScore;
        const lines: string[] = [
          `# Health — ${projectName(summary)}`,
          health ? `score: ${health.score}/100 (grade ${health.grade})` : "score: not computed",
        ];
        const fixLine = pressureFixLine(summary);
        if (fixLine) lines.push(fixLine);
        lines.push("");
        if (health?.penalties?.length) {
          lines.push("## What costs points", ...bulletList(health.penalties, 12, (p) => `−${p.points} ${p.reason}`), "");
        }
        lines.push(
          "## Findings available",
          ...bulletList(
            categoryCounts(summary),
            20,
            ([name, count]) => `${name}: ${count}${count ? ` — call with category="${name}"` : ""}`,
          ),
        );
        const severities = tally(summary.securityIssues ?? [], (s) => s.severity);
        if (Object.keys(severities).length) lines.push("", `security by severity: ${countMap(severities)}`);
        return { text: joinLines(lines) };
      }

      switch (category) {
        case "security": {
          const issues = (summary.securityIssues ?? [])
            .filter((i) => inFile(i.filePath))
            .filter((i) => !severity || rank[i.severity] <= rank[severity])
            .sort((a, b) => rank[a.severity] - rank[b.severity]);
          // Credentials only history still holds: deleted from the tree, leaked all the same.
          const pastSecrets = (summary.historySecrets?.findings ?? []).filter((h) => !h.inTree && inFile(h.file));
          const historyLines = pastSecrets.length
            ? ["", `## In git history only (${pastSecrets.length}) — deleted from the tree, still readable in every clone: rotate them`, ...bulletList(pastSecrets, limit, (h) => `${h.format} — ${loc(h.file, h.line)} in ${h.commit} (${h.date}): ${h.snippet}`)]
            : [];
          const unread = summary.historySecrets?.incomplete;
          if (unread) historyLines.push("", `Git history was not read to its end (${plural(summary.historySecrets!.commits, "commit")} read), so older credentials may be missing here: ${unread}`);
          if (issues.length === 0 && historyLines.length === 0) return { text: noFindings(summary, category, filters) };
          return {
            text: joinLines([
              ...historyLines.slice(1),
              ...(historyLines.length ? [""] : []),
              `# Security issues (${issues.length})`,
              ...bulletList(
                issues,
                limit,
                (i) => `[${i.severity}] ${i.category}: ${i.message} (${loc(i.filePath, i.line)})${
                  i.entries?.length
                    ? `\n    reachable from ${i.entries.map((e) => `${e.route}${e.distance ? ` (${e.distance} hops)` : ""}`).join(", ")}`
                    : ""
                }`,
                { offset },
              ),
            ]),
          };
        }
        case "layers": {
          const violations = (summary.layerViolations ?? []).filter(
            (v) => inFile(v.sourceFile) || inFile(v.targetFile),
          );
          // Every team rule with its verdict, those that hold and those that match nothing included.
          const verdicts = summary.ruleVerdicts ?? [];
          const verdictLines = verdicts.length
            ? [
                `## Rules (${verdicts.length})`,
                ...verdicts.slice(0, 40).map((r) =>
                  `- ${r.name}${r.severity === "warn" ? " (warn)" : ""}: ${r.verdict}` +
                  (r.verdict === "violated" ? ` — ${plural(r.violations, "import")}` : "") +
                  (r.verdict === "vacuous" ? ` — its ${r.unmatched!.map((u) => `\`${u}\``).join(" and ")} match no analyzed file, so it cannot fail${r.violations ? ` (${plural(r.violations, "import")} reported)` : ""}` : "")),
                ...(verdicts.length > 40 ? [`- … ${verdicts.length - 40} more`] : []),
                "",
              ]
            : [];
          if (violations.length === 0 && !verdicts.length) return { text: noFindings(summary, category, filters) };
          return {
            text: joinLines([
              `# Layer violations (${violations.length})`,
              "A violation is an import that crosses the architecture layers the wrong way, or breaks one of the " +
                "team's own rules in .clarifydoc/config.json.",
              "",
              ...verdictLines,
              ...bulletList(
                violations,
                limit,
                (v) =>
                  `${v.rule ? `rule "${v.rule}"${v.severity === "warn" ? " (warn)" : ""}` : `${v.sourceLayer} → ${v.targetLayer}`}: ` +
                  `${loc(v.sourceFile, v.line)} imports ${v.importSpecifier} (${v.targetFile})` +
                  (v.cycle ? `, closing the cycle ${v.cycle.join(" ↔ ")}` : ""),
                { offset },
              ),
            ]),
          };
        }
        case "complexity": {
          const rows = (summary.complexity ?? [])
            .filter((c) => inFile(c.filePath))
            .flatMap((c) => c.functions.map((fn) => ({ ...fn, filePath: c.filePath })))
            .sort((a, b) => (b.cognitive ?? b.complexity) - (a.cognitive ?? a.complexity) || b.complexity - a.complexity);
          if (rows.length === 0) return { text: noFindings(summary, category, filters) };
          return {
            text: joinLines([
              `# Most complex functions (${rows.length} total)`,
              "cyclomatic = branches + 1; cognitive adds a penalty per nesting level, so it ranks deeply nested logic above flat switch tables.",
              "",
              ...bulletList(
                rows,
                limit,
                (fn) =>
                  `cyclomatic ${fn.complexity}` +
                  (fn.cognitive !== undefined ? `, cognitive ${fn.cognitive}, nesting ${fn.nestingDepth ?? 0}` : "") +
                  ` — ${fn.functionName}() (${loc(fn.filePath, fn.line)})`,
                { offset },
              ),
            ]),
          };
        }
        case "duplicates": {
          const groups = (summary.duplicates ?? []).filter((g) =>
            g.occurrences.some((o) => inFile(o.filePath)),
          );
          if (groups.length === 0) return { text: noFindings(summary, category, filters) };
          return {
            text: joinLines([
              `# Duplicate groups (${groups.length})`,
              ...bulletList(
                groups,
                limit,
                (g) =>
                  `${g.functionName} [${g.kind}] ×${g.occurrences.length}: ` +
                  g.occurrences
                    .slice(0, 4)
                    .map((o) => loc(o.filePath, o.line))
                    .join(", ") +
                  (g.occurrences.length > 4 ? ", …" : ""),
                { offset },
              ),
            ]),
          };
        }
        case "dependencies": {
          // Packages whose manifests disagree on the version, then packages
          // declared but imported nowhere (only where imports name packages).
          const pkgs = (summary.externalPackages ?? []).filter((p) =>
            !fileFilter || contains(p.declaredIn, fileFilter) || (p.declarations ?? []).some((d) => contains(d.declaredIn, fileFilter)));
          const skewed = pkgs.filter((p) => p.versionSkew);
          const unused = pkgs.filter((p) => p.used === false);
          // Advisories first, those in shipped code before dev-only or unused packages.
          const vulnerable = pkgs.filter((p) => p.advisories?.length)
            .sort((a, b) => Number(a.scope === "dev" || a.used === false) - Number(b.scope === "dev" || b.used === false));
          if (skewed.length === 0 && unused.length === 0 && vulnerable.length === 0) return { text: noFindings(summary, category, filters) };
          return {
            text: joinLines([
              `# Dependencies — ${plural(vulnerable.length, "package")} with advisories, ${plural(skewed.length, "version skew")}, ${plural(unused.length, "unused package")}`,
              ...(vulnerable.length ? ["", "## Known vulnerabilities (OSV)", ...bulletList(vulnerable, limit, (p) =>
                `${p.name} ${p.resolvedVersion ?? p.version ?? ""} (${p.ecosystem}${p.scope !== "prod" ? `, ${p.scope}` : ""}${p.used === false ? ", unused" : ""}): ${
                  p.advisories!.slice(0, 4).map((a) => `${a.id}${a.severity ? ` [${a.severity.toLowerCase()}]` : ""}${a.summary ? ` ${a.summary}` : ""}${reachNote(a.reach)}`).join("; ")
                }${p.advisories!.length > 4 ? ` … +${p.advisories!.length - 4}` : ""}`, { offset })] : []),
              ...(skewed.length ? ["", "## Declared with different versions", ...bulletList(skewed, limit, (p) =>
                `${p.name} (${p.ecosystem}): ${(p.declarations ?? []).map((d) => `${d.version ?? "—"} in ${d.declaredIn}`).join(", ")}`, { offset })] : []),
              ...(unused.length ? ["", "## Declared but imported by no analyzed file", ...bulletList(unused, limit, (p) =>
                `${p.name}${p.version ? ` ${p.version}` : ""} (${p.ecosystem}, ${p.scope}) — ${p.declaredIn}`, { offset })] : []),
            ]),
          };
        }
        case "pressure": {
          const rows = (summary.refactorPressure ?? []).filter((p) => inFile(p.filePath));
          if (rows.length === 0) return { text: noFindings(summary, category, filters) };
          return {
            text: joinLines([
              `# Refactor pressure (${rows.length} files at "observe" or above) — where to refactor first`,
              "Composite of cognitive complexity, size, mixed concerns, coupling and churn, 0–100. Bands: " +
                "observe < suggest < strong < urgent. `confidence` is the share of signal that was available " +
                "(no git history or no complexity rows lower it). Gates fire regardless of the score.",
              "",
              ...bulletList(
                rows,
                limit,
                (p) =>
                  `${p.score} ${p.band} (conf ${p.confidence}) — ${p.filePath}` +
                  (p.drivers.length ? `: ${describeDrivers(p.drivers)}` : "") +
                  (p.gates.length ? ` [${describeGates(p.gates)}]` : ""),
                { offset },
              ),
            ]),
          };
        }
        case "concerns": {
          const rows = (summary.responsibilityProfiles ?? [])
            .filter((r) => inFile(r.filePath))
            .filter((r) => r.concernCount >= 2);
          if (rows.length === 0) return { text: noFindings(summary, category, filters) };
          return {
            text: joinLines([
              `# Files mixing concerns (${rows.length})`,
              "A concern is a workflow role evidenced by the file's imports and calls: persistence, transport, " +
                "messaging, security, integration, presentation, … Logging and configuration are not counted. " +
                "Files mixing three or more are candidates for splitting by responsibility.",
              "",
              ...bulletList(
                rows,
                limit,
                (r) =>
                  `${r.concernCount} — ${r.filePath}: ${r.roles.join(", ")} ` +
                  `[${r.boundaries.join(", ")}]` +
                  (r.writesState ? " writes" : "") +
                  (r.emitsEvents ? " publishes" : "") +
                  (r.servesRequests ? " serves" : "") +
                  (r.callsExternal ? " calls-out" : ""),
                { offset },
              ),
            ]),
          };
        }
        case "hotspots": {
          const rows = (summary.hotspots ?? []).filter((h) => inFile(h.file));
          if (rows.length === 0) return { text: noFindings(summary, category, filters) };
          return {
            text: joinLines([
              `# Hotspots (${rows.length}) — churn × complexity`,
              ...bulletList(
                rows,
                limit,
                (h) => `${h.score} — ${h.file} (${h.commits} commits, complexity ${h.totalComplexity})`,
                { offset },
              ),
            ]),
          };
        }
        case "suggestions": {
          const rows = (summary.suggestions ?? [])
            .filter((s) => inFile(s.filePath))
            .filter((s) => !severity || rank[s.priority] <= rank[severity])
            .sort((a, b) => rank[a.priority] - rank[b.priority]);
          if (rows.length === 0) return { text: noFindings(summary, category, filters) };
          return {
            text: joinLines([
              `# Suggestions (${rows.length})`,
              ...bulletList(
                rows,
                limit,
                (s) =>
                  `[${s.priority}] ${s.category}: ${s.message}${s.filePath ? ` (${s.filePath})` : ""}\n    → ${
                    s.actionable
                  }`,
                { offset },
              ),
            ]),
          };
        }
        case "patterns": {
          const rows = (summary.patterns ?? []).filter((p) => inFile(p.filePath));
          if (rows.length === 0) return { text: noFindings(summary, category, filters) };
          return {
            text: joinLines([
              `# Detected patterns (${rows.length})`,
              ...bulletList(
                rows,
                limit,
                (p) => `${p.kind}: ${p.name} (${loc(p.filePath, p.line)}) [${p.confidence}] ${p.detail}`,
                { offset },
              ),
            ]),
          };
        }
        case "performance": {
          // Most expensive first: what every request pays, then what a command run pays, then the rest.
          const weight = (p: PatternInfo) => (p.role === "request" ? 0 : p.role === "background" ? 1 : p.role === "command" ? 2 : 3);
          const reachOf = (p: PatternInfo) => (p.reach ? p.reach.routes + p.reach.screens : 0);
          const rows = (summary.patterns ?? [])
            .filter((p) => isPerformancePattern(p) && inFile(p.filePath))
            .sort((a, b) => weight(a) - weight(b) || reachOf(b) - reachOf(a) || (a.entries?.[0]?.distance ?? 99) - (b.entries?.[0]?.distance ?? 99));
          if (rows.length === 0) return { text: noFindings(summary, category, filters) };
          const byRole = tally(rows, (p) => p.role ?? "no entry found");
          return {
            text: joinLines([
              `# Performance findings (${rows.length})`,
              `by who pays: ${countMap(byRole)}`,
              ...bulletList(
                rows,
                limit,
                (p) => {
                  const reach = p.entries?.length
                    ? `\n    reached from ${p.entries.map((e) => `${e.kind === "route" ? "" : `${e.kind} `}${e.entry} (${plural(e.distance, "call")})`).join(", ")}`
                    : "";
                  return `${p.kind}: ${p.name} (${loc(p.filePath, p.line)}) [${p.confidence}] ${p.detail}${reach}`;
                },
                { offset },
              ),
            ]),
          };
        }
        case "dead-code": {
          const dead = summary.deadCode;
          const files = (dead?.files ?? []).filter((f) => inFile(f.filePath) && atLeastConfidence(f, floor));
          const exports = (dead?.exports ?? []).filter((e) => inFile(e.filePath) && atLeastConfidence(e, floor));
          const imports = (dead?.unusedImports ?? []).filter((i) => inFile(i.filePath));
          if (!dead || (files.length + exports.length + imports.length === 0 && (fileFilter || floor))) return { text: noFindings(summary, category, filters) };
          const scope = [
            dead.judgedFiles > 0
              ? `Judged ${plural(dead.judgedFiles, "file")} (${dead.languages.join(", ")}) from ${plural(dead.entryFiles, "entry point")}.`
              : "No project had an entry point to walk from, so nothing was judged.",
            dead.skippedProjects?.length &&
              `Not judged — no entry point found: ${dead.skippedProjects.map((p) => `${p.root || "(root)"} (${p.files}${p.languages?.length ? ` ${p.languages.join("/")}` : ""})`).join(", ")}.`,
            dead.unresolvedImports &&
              `${plural(dead.unresolvedImports, "local-looking import")} named nothing analyzed; unreachable files beside them are [ambiguous].`,
          ].filter(Boolean) as string[];
          const importCount = fileFilter ? imports.length : (dead.unusedImportCount ?? imports.length);
          const lines = [
            `# Dead code — ${plural(files.length, "unreachable file")}, ${plural(exports.length, "unused export")}${importCount ? `, ${plural(importCount, "unused import")}` : ""}`,
            ...scope,
            floor && `Files and exports below minConfidence=${minConfidence} are left out.`,
          ].filter(Boolean) as string[];
          // Nothing found is an answer when files were judged; say what was covered.
          if (files.length + exports.length + imports.length === 0) {
            if (dead.judgedFiles > 0 && !floor) lines.push("", "Every judged file is reachable and every judged export is imported.");
            return { text: joinLines(lines) };
          }
          if (files.length > 0) {
            lines.push(
              "",
              `## Unreachable files (${files.length})`,
              "Nothing an entry point loads reaches these. Delete the ones no other dead file imports first.",
              ...bulletList(files, limit, (f) => {
                const where = f.deadImporters === 0 ? "top of a dead cluster" : `imported only by ${plural(f.deadImporters, "dead file")}`;
                const size = f.lineCount !== undefined ? `, ${plural(f.lineCount, "line")}` : "";
                return `${f.filePath} — ${where}${size}${f.confidence === "AMBIGUOUS" ? " [ambiguous]" : ""}`;
              },
                { offset },
              ),
            );
          }
          if (exports.length > 0) {
            lines.push(
              "",
              `## Unused exports (${exports.length})`,
              "No other file imports these names.",
              ...bulletList(
                exports,
                limit,
                (e) =>
                  `${loc(e.filePath, e.line)} ${e.name} (${e.kind}) — ${e.usedInFile ? "used in its own file: drop `export`" : "unused: delete"}${
                    e.confidence === "AMBIGUOUS" ? " [ambiguous]" : ""
                  }${e.reasons?.length ? ` (${e.reasons.join(", ")})` : ""}`,
                { offset },
              ),
            );
          }
          if (imports.length > 0) {
            lines.push(
              "",
              `## Unused imports (${importCount})`,
              "Names an import binds that nothing else in its file mentions.",
              ...bulletList(imports, limit, (i) => `${loc(i.filePath, i.line)} ${i.names.join(", ")} from ${i.source}`, { offset }),
            );
          }
          return { text: joinLines(lines) };
        }
        case "docs": {
          const rows = (summary.docDrift?.findings ?? []).filter((f) => inFile(f.doc));
          if (rows.length === 0) return { text: noFindings(summary, category, filters) };
          return {
            text: joinLines([
              `# Doc drift (${rows.length}) — what the docs name that the tree no longer bears out`,
              `Read ${plural(summary.docDrift!.docs, "Markdown file")}, ${plural(summary.docDrift!.references, "reference")}. [inferred]: no history says the path ever existed — perhaps a plan.`,
              "",
              ...bulletList(rows, limit, (f) => `${loc(f.doc, f.line)} \`${f.text}\` — ${f.reason}${f.confidence !== "EXTRACTED" ? " [inferred]" : ""}`, { offset }),
            ]),
          };
        }
        case "unused": {
          const rows = (summary.unusedFiles ?? []).filter((f) => inFile(f));
          if (rows.length === 0) return { text: noFindings(summary, category, filters) };
          return {
            text: joinLines([
              `# Unused generated files (${rows.length})`,
              "Files under a detected generated/barrel root that nothing outside that tree imports.",
              "",
              ...bulletList(rows, limit, (f) => f, { offset }),
            ]),
          };
        }
      }
    },
  };
}

/** The impact of an edit not made yet: its content parsed in memory, its lines judged against the analysis. */
async function proposedImpact(ctx: ToolContext, summary: Parameters<typeof import("../../core/impact-diff.js").computeImpactDiff>[0], proposed: Array<{ file?: unknown; content?: unknown }>, root: string, origin: string) {
  if (proposed.length > 20) return { text: "proposed: at most 20 files.", isError: true };
  const contents = new Map<string, string | null>();
  for (const p of proposed) {
    const file = typeof p.file === "string" ? p.file.replace(/\\/g, "/").replace(/^\.\//, "") : "";
    if (!file || file.startsWith("/") || /^[A-Za-z]:/.test(file) || file.split("/").includes("..")) return { text: `proposed: "${String(p.file)}" is not a project-relative path.`, isError: true };
    if (p.content !== null && typeof p.content !== "string") return { text: `proposed: ${file} needs content (a string, or null to delete it).`, isError: true };
    if (typeof p.content === "string" && p.content.length > 1_000_000) return { text: `proposed: ${file} is over 1 MB.`, isError: true };
    contents.set(file, p.content as string | null);
  }
  const [{ computeImpactDiff, renderImpactMarkdown }, cs] = await Promise.all([import("../../core/impact-diff.js"), import("../../core/changed-symbols.js")]);
  const files = [...contents.keys()];
  const hunks = await cs.proposedHunks(root, contents);
  const impact = computeImpactDiff(summary, files, {
    baseLabel: "proposed edit",
    symbols: await cs.symbolsOfChange(root, ctx.store.analysisDir, summary, files, hunks, contents),
  });
  // What the edit itself gets wrong: syntax it introduces, calls with an argument count nothing accepts.
  const { checkPatch, renderPatchCheck } = await import("../../core/patch-check.js");
  const check = renderPatchCheck(await checkPatch(root, ctx.store.analysisDir, summary.symbolLinks ?? [], contents));
  return {
    mentionGuards: true,
    text: joinLines([
      origin,
      renderImpactMarkdown(visibleNames(impact)),
      check ? `\n${check}` : "",
      "",
      "Nothing was written: this is the analysis's answer for the content you proposed.",
      impact.unknownFiles.length ? `New to the analysis: ${cap(impact.unknownFiles, 10).shown.map(visibleName).join(", ")}` : "",
    ]),
  };
}

export function impactTool(ctx: ToolContext): McpTool {
  return {
    name: "clarifydoc_impact",
    title: "Impact of changed files",
    description: "Use for what a change breaks: screens, routes, entities, queues, dependents (the files naming what changed), tests to run, broken signatures and overrides, risk. Default: working tree vs `base` (HEAD), `staged`; `files` skips git; `proposed`: an edit not made yet.",
    inputSchema: {
      type: "object",
      properties: {
        files: { type: "array", items: { type: "string" } },
        base: { type: "string" },
        staged: { type: "boolean" },
        worktree: { type: "string" },
        proposed: {
          type: "array",
          description: "Each file's full new content (null deletes); at most 20 files of 1 MB.",
          items: {
            type: "object",
            properties: { file: { type: "string", description: "Project-relative path." }, content: { type: ["string", "null"] } },
            required: ["file", "content"],
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const loaded = await requireAnalysis(ctx);
      const proposedArg = Array.isArray(args.proposed) ? (args.proposed as Array<{ file?: unknown; content?: unknown }>) : [];
      // Another checkout of this repository, when the change is made there: its diff, its lines, its files.
      let root = ctx.store.projectRoot;
      let origin = "";
      const wanted = requestedWorktree(stringArg(args, "worktree"));
      if (wanted) {
        try {
          const wt = await resolveImpactWorktree(ctx.store.projectRoot, wanted);
          if (wt) {
            root = wt.root;
            origin = `Changes read from the ${wt.label} (paths are the same as in the analyzed checkout).`;
          }
        } catch (e) {
          return { text: (e as Error).message, isError: true };
        }
      }
      if (proposedArg.length) return proposedImpact(ctx, loaded.summary, proposedArg, root, origin);
      const explicit = stringArrayArg(args, "files");
      let changed: string[];
      let label: string;
      let added: string[] | undefined;
      let renamed: Awaited<ReturnType<typeof import("../../core/git-changed-files.js").gitChangedFiles>>["renamed"] | undefined;
      let notes: string[] | undefined;
      let submodules: import("../../core/git-submodules.js").SubmoduleChanges | undefined;
      if (explicit.length) {
        changed = explicit;
        label = "files argument";
      } else {
        const { gitChangedFiles } = await import("../../core/git-changed-files.js");
        try {
          ({ files: changed, label, added, renamed, notes, submodules } = await gitChangedFiles(root, {
            base: stringArg(args, "base"),
            staged: booleanArg(args, "staged"),
          }));
        } catch (e) {
          return {
            text:
              `Could not read changed files from git: ${(e as Error).message}\n` +
              `Pass \`files\` with the changed paths instead.`,
            isError: true,
          };
        }
      }
      if (changed.length === 0) {
        return {
          text: noResults({
            headline: `No changed files (${label}) — nothing to project onto the analysis.`,
            holds: `The analysis covers ${plural(loaded.summary.files.length, "file")}.`,
            next: [
              // Only the git path can reach zero: an explicit `files` list that
              // is empty never gets here (the branch above requires entries).
              "clarifydoc_impact base=<branch> — diff against a branch instead of HEAD",
              'clarifydoc_impact files=["src/…"] — name the changed files yourself',
            ],
          }),
        };
      }
      const { computeImpactDiff, renderImpactMarkdown } = await import("../../core/impact-diff.js");
      // From git, the diff's lines too: the change judged function by function.
      let symbols: Awaited<ReturnType<typeof import("../../core/changed-symbols.js").symbolsOfChange>> | undefined;
      if (!explicit.length) {
        try {
          const [{ gitChangedHunks }, { symbolsOfChange }] = await Promise.all([
            import("../../core/git-changed-files.js"),
            import("../../core/changed-symbols.js"),
          ]);
          const hunks = await gitChangedHunks(root, { base: stringArg(args, "base"), staged: booleanArg(args, "staged"), submodules });
          symbols = await symbolsOfChange(root, ctx.store.analysisDir, loaded.summary, [...new Set([...hunks.keys(), ...changed])], hunks);
        } catch {
          // Without line ranges the file-level projection stands alone.
        }
      }
      const impact = computeImpactDiff(loaded.summary, changed, { baseLabel: label, ...(added ? { addedFiles: added } : {}), ...(renamed ? { renamedFiles: renamed } : {}), ...(notes ? { notes } : {}), ...(symbols ? { symbols } : {}) });
      return {
        mentionGuards: true,
        text: joinLines([
          origin,
          renderImpactMarkdown(visibleNames(impact)),
          "",
          facts([
            // Absolute first: an agent compares it with a commit time; "3 h ago" goes stale in its context.
            ["analyzed", `${loaded.summary.analyzedAt} (${ago(loaded.summary.analyzedAt)})`],
            ["unknown to the analysis", impact.unknownFiles.length],
          ]),
          impact.unknownFiles.length
            ? `Not in the analysis (new or unanalyzed): ${cap(impact.unknownFiles, 10).shown.map(visibleName).join(", ")}` +
              (impact.unknownFiles.length > 10 ? ` … +${impact.unknownFiles.length - 10}` : "") +
              " — run clarifydoc_analyze to include any added since."
            : "",
        ]),
      };
    },
  };
}

/** Re-exported for the resource that mirrors `clarifydoc_status`. */
export function statusText(loaded: LoadedAnalysis, ctx: ToolContext): Promise<string> {
  return statusReport(loaded, ctx.store);
}
