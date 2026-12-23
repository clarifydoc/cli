import type { FileAnalysis, Language, SymbolLink } from "../../../../types/analysis.js";
import type { DispatchResolver } from "../../../dispatch/base.js";
import { ownValue } from "../../../shared/own-value.js";
import { actionsCalled, DRF_GENERIC_VIEW, follow, type FollowVisitor, PythonClassIndex, serializerRuns, verbAction, VIEW_CALLS } from "./drf.js";

/** A handler that is a class, or a class's method (`ClubList`, `views.get`): no plain function. */
const NAMES_CLASS = /\.|^_*[A-Z]/;

/**
 * What DRF's own code runs for a router-registered ViewSet's action, and which of
 * it the project overrides.
 *
 * `router.register("clubs", ClubViewSet)` serves `PATCH /clubs/{pk}/` with
 * `partial_update` — the viewset's own method when the project writes one (the
 * route resolver anchors the route there), else the one `UpdateModelMixin`
 * provides. The library's action calls hooks on the instance — `get_object`,
 * `get_queryset`, `perform_update`, … — and those are what a project overrides
 * to do its work. Nothing in the source calls them, so the route reached
 * nothing past a `super().partial_update(…)`.
 *
 * For each route a router registration gives (`RouteInfo.owner`, the
 * registered viewset), this follows the action down the viewset's class
 * chain: a project method that hands on to `super().<action>(…)`, or no project
 * method at all, means the library's action runs; each hook it calls is then
 * the nearest project override along the chain (linked from the route), or the
 * library's own, followed into the hooks IT calls. The library's
 * `get_queryset` reads the class-level `queryset`, so it links the class that
 * states one; `create` and `update` hand the request to the view's
 * `serializer_class`, whose `is_valid()` and `save()` run its project methods
 * (`drf.ts`). Only a chain that ends on one of DRF's generic bases is followed,
 * through bases the class's file declares or imports from the project.
 *
 * A view whose own method hands the request to one of those actions by name
 * (`def get(self, request): return self.list(request)` over `ListModelMixin`)
 * is followed the same way, from the route that method serves; so is a generic
 * API view, whose library verb runs the action (`CreateAPIView.post` → `create`)
 * where the project writes no such verb, or one that hands on with `super()`.
 */

export class DrfViewSetActionResolver implements DispatchResolver {
  readonly id = "drf-action";
  readonly languages: Language[] = ["python"];
  readonly priority = 61;

  resolve(analyses: FileAnalysis[]): SymbolLink[] {
    const routed = analyses.filter((a) => a.routes.some((r) => r.kind === "api" && NAMES_CLASS.test(r.handler ?? "")));
    if (routed.length === 0) return [];
    const index = new PythonClassIndex(analyses);

    const links: SymbolLink[] = [];
    for (const a of routed) {
      for (const r of a.routes) {
        if (r.kind !== "api" || !r.handler || !NAMES_CLASS.test(r.handler)) continue;
        const verb = r.httpMethod?.toLowerCase() ?? "";
        // `ClubViewSet.create`, `ClubView.get`; a view named by its class alone serves the verb with the library's method.
        const own = r.handler.includes(".");
        const action = own ? r.handler.split(".").pop()! : verb;
        const registered = !!r.owner && !!ownValue(VIEW_CALLS, action);
        const owner = index.classNamed(r.owner ?? r.handler.split(".")[0]!, a);
        if (!owner) continue;
        const { chain, external } = index.chainOf(owner);
        if (!external.some((b) => DRF_GENERIC_VIEW.test(b))) continue;
        const called = actionsCalled(index, chain, external, action);
        const served = action === verb ? verbAction(external, verb) : null;
        if (!registered && !served && called.length === 0) continue;
        const sourceSymbol = `route:${r.httpMethod ?? "USE"} ${r.path}`;
        const seen = new Set<string>();
        const link = (file: FileAnalysis, symbol: string, line: number, callName: string) => {
          const key = `${file.filePath}\0${symbol}`;
          if (seen.has(key)) return;
          seen.add(key);
          links.push({ sourceFile: a.filePath, sourceSymbol, sourceLine: r.line, callName, targetFile: file.filePath, targetSymbol: symbol, targetLine: line, resolvedBy: "text", confidence: "INFERRED" });
        };
        const serializer = index.viewSerializer(chain);
        const visitor: FollowVisitor = {
          declared: (c, fn) => link(c.file, `${c.cls.name}.${fn.name}`, fn.line, `self.${fn.name}`),
          library(name) {
            if (name === "get_queryset") {
              // The class whose body states `queryset = …`: a database read outside its methods.
              const stating = chain.find((c) => (c.file.dataSources ?? []).some((d) =>
                d.kind === "database" && d.line > c.cls.line && d.line <= c.cls.endLine && !c.cls.methods.some((m) => d.line >= m.line && d.line <= m.endLine)));
              const target = stating ?? owner;
              link(target.file, target.cls.name, target.cls.line, owner.cls.name);
              return true;
            }
            if (!name.startsWith("serializer.")) return false;
            const call = name.slice("serializer.".length) as "is_valid" | "save:create" | "save:update" | "data";
            if (serializer) serializerRuns(index, serializer, call, (file, symbol, line) => link(file, symbol, line, `serializer.${call.split(":")[0]}`));
            return true;
          },
        };
        // The action itself is the route's handler: only what runs past it is new. (A framework-supplied
        // action's link to the viewset's own body is core's; this one, the same, is deduplicated away.)
        const start = Math.max(0, chain.findIndex((c) => c.cls.name === r.handler!.split(".")[0]));
        if (registered) follow(chain, action, VIEW_CALLS, visitor, start, false);
        if (served) follow(chain, action, { ...VIEW_CALLS, [action]: [served] }, visitor, start, !own);
        // (A project method such a call reaches is the linker's own link, from the calling method.)
        for (const c of called) follow(chain, c.action, VIEW_CALLS, visitor, c.from, false);
      }
    }
    return links;
  }
}
