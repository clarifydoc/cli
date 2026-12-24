import type { FileAnalysis, RouteInfo } from "../../../types/analysis.js";
import type { ProjectContext } from "../../../types/project.js";
import type { RouteResolver } from "../../route-resolvers/base.js";
import { trimTrailingSlashes } from "../shared/path-utils.js";
import { FlaskObjects, flaskWirings, underBlueprint, type Built, type Placement } from "./flask-objects.js";

/** What the first pass settles for the second: a file's function routes with the paths their blueprints are served under. */
const FLASK_PLACED = "py:flask-placed-functions";

interface PlacedFunctions {
  rows: Array<{ row: RouteInfo; at: Placement[] }>;
  /** The `register_blueprint` calls those paths went through, as {@link registrationKey}. */
  registrations: string[];
}

const registrationKey = (file: string, line: number, child: string): string => `${file}\0${line}\0${child.split(".")[0]}`;

/**
 * The prefix of a Flask blueprint's function routes, by the blueprint's identity and not its file. Two rules the mount
 * pass cannot know: `register_blueprint(clubs, url_prefix="/v1")` REPLACES the prefix the blueprint was built with, and
 * several modules may decorate with one blueprint they import.
 *
 * Before the mounts, each row is written as its own router states it (the blueprint's prefix, unless every registration
 * replaces it, and the rule under it), so the mount pass composes most of them right and keeps that path as the row's
 * local one. A blueprint with a prefix or registration no file states is left as the extractor wrote it.
 * {@link flaskPlacedFunctions} corrects, after the mounts, the rows they could not reach or composed another way.
 */
export const flaskBlueprintPrefixes: RouteResolver = {
  id: "flask-blueprint-prefixes",
  languages: ["python"],
  priority: 40,
  resolve(analyses: FileAnalysis[], ctx: ProjectContext): void {
    const wirings = flaskWirings(analyses);
    if (![...wirings.values()].some((w) => w.functions)) return;
    const objects = new FlaskObjects(wirings, ctx);
    for (const a of analyses) {
      const owners = new Map<number, Built | null>();
      for (const f of wirings.get(a.filePath)?.functions ?? []) {
        const o = objects.resolve(a.filePath, f.receiver);
        // Two blueprints on one line: nothing tells which row is whose.
        owners.set(f.line, owners.has(f.line) && owners.get(f.line) !== o ? null : o);
      }
      const data: PlacedFunctions = { rows: [], registrations: [] };
      a.routes = a.routes.map((r) => {
        const o = r.kind === "api" && !r.mount && !r.prefixUnresolved ? owners.get(r.line) : null;
        const placed = o ? placedRow(r, o, a.filePath, objects) : null;
        if (!placed) return r;
        data.rows.push(placed);
        data.registrations.push(...objects.attachments(o!, "blueprint").map((c) => registrationKey(c.file, c.line, c.child.name)));
        return placed.row;
      });
      if (data.rows.length > 0) {
        data.registrations = [...new Set(data.registrations)];
        (a.routeFacts ??= []).push({ kind: FLASK_PLACED, line: 1, data });
      }
    }
  },
};

/** The row as its blueprint's own file states it, with the places it is served at; null when the extractor's stands or a part is unknown. */
function placedRow(r: RouteInfo, o: Built, file: string, objects: FlaskObjects): PlacedFunctions["rows"][number] | null {
  if (o.kind !== "blueprint") return null;
  const calls = objects.attachments(o, "blueprint");
  const written = o.file === file && typeof o.path === "string" ? o.path : "";
  if (calls.length === 0 && o.file === file && typeof o.path !== "object") return null;
  const at = objects.placements(o);
  if (at.some((p) => p.unresolved)) return null;
  const rule = r.path.startsWith(written) ? r.path.slice(written.length) : r.path;
  const replaced = calls.length > 0 && calls.every((c) => c.path !== undefined);
  const own = replaced || o.path === undefined ? "" : (objects.pathText(o.file, o.path) ?? "");
  // Flask puts the slash before a rule written without one.
  const path = own ? underBlueprint(own, rule) : rule && !rule.startsWith("/") ? `/${rule}` : rule;
  return {
    row: path === r.path ? r : { ...r, path },
    at: at.map((p) => ({ ...p, path: underBlueprint(p.path, rule) || "/" })),
  };
}

/** Gives the function routes of {@link flaskBlueprintPrefixes} one row per place, where the mounts gave others, and drops the registrations that stayed as rows. */
export const flaskPlacedFunctions: RouteResolver = {
  id: "flask-placed-functions",
  languages: ["python"],
  priority: 39,
  afterMounts: true,
  consumes: [FLASK_PLACED],
  resolve(analyses: FileAnalysis[]): void {
    const facts = new Map<FileAnalysis, PlacedFunctions>();
    for (const a of analyses) {
      const fact = a.routeFacts?.find((f) => f.kind === FLASK_PLACED);
      if (fact) facts.set(a, fact.data as PlacedFunctions);
    }
    if (facts.size === 0) return;
    const answered = new Set([...facts.values()].flatMap((f) => f.registrations));
    for (const a of analyses) {
      const placed = byHandler(facts.get(a)?.rows ?? [], (p) => p.row);
      const composed = byHandler(a.routes.filter((r) => r.kind === "api" && !r.mount), (r) => r);
      const wrong = new Set([...placed.keys()].filter((key) =>
        spelled(placed.get(key)!.flatMap((p) => p.at.map((at) => ({ ...p.row, path: at.path })))) !== spelled(composed.get(key) ?? [])));
      if (wrong.size === 0 && !a.routes.some((r) => r.mount)) continue;
      const done = new Set<string>();
      a.routes = a.routes.flatMap((r) => {
        if (r.mount) return r.handler && answered.has(registrationKey(a.filePath, r.line, r.handler)) ? [] : [r];
        const key = handlerKey(r);
        if (r.kind !== "api" || !wrong.has(key)) return [r];
        if (done.has(key)) return [];
        done.add(key);
        return placed.get(key)!.flatMap(({ row, at }) => at.map((p) => {
          const { localPath, ...rest } = row;
          // A registration in the blueprint's own file is no mount between files: the row's liveness is its file's.
          const mountedFrom = p.mountedFrom.filter((m) => m.file !== a.filePath);
          return {
            ...rest,
            path: p.path,
            ...(localPath && localPath !== p.path && p.path.endsWith(localPath) ? { localPath } : {}),
            ...(mountedFrom.length > 0 ? { mountedFrom: [...(rest.mountedFrom ?? []), ...mountedFrom] } : {}),
          };
        }));
      });
    }
  },
};

/** The verbs and paths a set of rows states, a closing slash aside. */
const spelled = (rows: readonly RouteInfo[]): string =>
  [...new Set(rows.map((r) => `${r.httpMethod} ${trimTrailingSlashes(r.path)}`))].sort().join("\n");

const handlerKey = (r: RouteInfo): string => `${r.line}\0${r.handler}`;

function byHandler<T>(items: readonly T[], rowOf: (item: T) => RouteInfo): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const key = handlerKey(rowOf(item));
    (out.get(key) ?? out.set(key, []).get(key)!).push(item);
  }
  return out;
}
