import { describe, it, expect } from "vitest";
import { rustSpec } from "./index.js";
import { rustTestModules, rustTestModuleResolver, RUST_TEST_MODS_FACT } from "./test-modules.js";
import type { FileAnalysis, RouteFact, RouteInfo } from "../../../types/analysis.js";

const lines = (src: string) => src.split("\n");

describe("Rust #[cfg(test)] modules hold test stubs, not routes", () => {
  it("states no route inside an inline #[cfg(test)] mod, its fact lists the out-of-line ones", () => {
    const src = `pub fn app() -> Router {
    Router::new().route("/v1/clubs", get(list))
}
#[cfg(test)]
mod tests {
    fn stub() {
        let app = Router::new().route("/v1/clubs/stub", get(stub_handler));
    }
}
#[path = "match_report_test.rs"]
#[cfg(test)]
mod match_report_test;
#[cfg(test)]
pub(crate) mod bench_test;
mod live_scores;
`;
    const facts: RouteFact[] = [];
    const routes = rustSpec.extractRoutes!(lines(src), [], "crates/club/src/lib.rs", [], facts);
    expect(routes.map((r) => r.path)).toEqual(["/v1/clubs"]);
    expect(facts.find((f) => f.kind === RUST_TEST_MODS_FACT)?.data).toEqual({ declared: [{ name: "match_report_test", path: "match_report_test.rs" }, { name: "bench_test" }] });
    expect(rustTestModules(lines(src)).spans).toEqual([[5, 9]]);
  });

  it("the resolver drops every route of a file a #[cfg(test)] mod declaration loads", () => {
    const route = (path: string): RouteInfo => ({ path, httpMethod: "GET", kind: "api", handler: "h", calls: [], middleware: [], line: 3 });
    const fact = (declared: Array<{ name: string; path?: string }>): RouteFact[] => [{ kind: RUST_TEST_MODS_FACT, line: 1, data: { declared } }];
    const file = (filePath: string, routes: RouteInfo[], routeFacts?: RouteFact[]) => ({ filePath, routes, routeFacts }) as unknown as FileAnalysis;
    const analyses = [
      file("crates/club/src/match_report.rs", [route("/v1/reports")], fact([{ name: "match_report_test", path: "match_report_test.rs" }])),
      file("crates/club/src/lib.rs", [], fact([{ name: "bench_test" }])),
      file("crates/club/src/match_report_test.rs", [route("/v1/reports")]),
      file("crates/club/src/bench_test.rs", [route("/bench")]),
      file("crates/club/src/under_test.rs", [route("/v1/kept")]),
    ];
    rustTestModuleResolver.resolve(analyses, {} as never);
    expect(analyses.map((a) => a.routes.length)).toEqual([1, 0, 0, 0, 1]);
  });
});
