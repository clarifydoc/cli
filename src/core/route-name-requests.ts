import type { DataSourceInfo, RouteInfo } from "../types/analysis.js";

/**
 * A request that names its route by a URL helper (`DataSourceInfo.routeName`: a Rails test's
 * `get room_messages_url(room)`) states no path; the routes do — each by the name its framework
 * registered it under (`RouteInfo.name`) or derived for it (`RouteInfo.derivedName`, read only
 * for a route nothing names). The row's target becomes the path of the ONE api route of that
 * name in the caller's own sub-project, so the route linker joins it by method and path like any
 * written URL. A name no route has, a name two paths answer to, or a route of another
 * sub-project's stays unresolved: the row keeps no target and links to nothing.
 *
 * Returns the number of rows given a target.
 */
export function resolveRouteNameRequests(
  calls: Array<DataSourceInfo & { filePath: string }>,
  routes: ReadonlyArray<Pick<RouteInfo, "path" | "name" | "derivedName" | "kind"> & { projectId?: string }>,
  projectOf: (file: string) => string | undefined,
): number {
  if (!calls.some((c) => c.routeName && !c.target)) return 0;
  const byName = new Map<string, Array<{ path: string; projectId?: string }>>();
  const add = (name: string, r: { path: string; projectId?: string }) => (byName.get(name) ?? byName.set(name, []).get(name)!).push(r);
  for (const r of routes) {
    if (r.kind !== "api") continue;
    if (r.name) add(r.name, r);
    else if (r.derivedName) add(r.derivedName, r);
  }
  let resolved = 0;
  for (const c of calls) {
    if (!c.routeName || c.target) continue;
    const project = projectOf(c.filePath) ?? "root";
    const paths = new Set((byName.get(c.routeName) ?? []).filter((r) => (r.projectId ?? "root") === project).map((r) => r.path));
    if (paths.size !== 1) continue;
    c.target = [...paths][0]!;
    resolved++;
  }
  return resolved;
}
