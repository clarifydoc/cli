import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { finalizeApiTargets } from "./api-targets.js";
import { loadReportSummary } from "./report-payload.js";
import type { DataSourceInfo, ProjectAnalysis } from "../types/analysis.js";

/** A test's own mock server beside a service answering the same path (real-repo FP). */
const serve = (router: string) => `
        let app = ${router};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = reqwest::Client::new();`;

const FILES: Record<string, string> = {
  "Cargo.toml": `[workspace]\nmembers = ["league-gateway", "report-mailer"]\n`,
  "league-gateway/Cargo.toml": `[package]\nname = "league-gateway"\nversion = "0.1.0"\n\n[dependencies]\naxum = "0.8"\n`,
  "league-gateway/src/lib.rs": `use axum::{routing::get, Router};

pub async fn list_matches() -> &'static str { "[]" }

pub fn app() -> Router {
    Router::new().route("/v1/matches", get(list_matches))
}
`,
  "report-mailer/Cargo.toml": `[package]\nname = "report-mailer"\nversion = "0.1.0"\n\n[dependencies]\nreqwest = "0.12"\n`,
  "report-mailer/src/lib.rs": `pub async fn fetch_matches(client: &reqwest::Client, base: &str, token: &str) -> reqwest::Response {
    client.get(format!("{base}/v1/matches")).bearer_auth(token).send().await.unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{routing::get, Router};

    #[tokio::test]
    async fn mocked() {${serve(`Router::new().route("/v1/matches", get(|| async { "[]" }))`)}
        fetch_matches(&client, &format!("http://{address}"), "mocked").await;
        client.get(format!("http://{address}/v1/matches")).send().await.unwrap(); // mocked
    }

    #[tokio::test]
    async fn served() {${serve("league_gateway::app()")}
        fetch_matches(&client, &format!("http://{address}"), "served").await;
        client.get(format!("http://{address}/v1/matches")).send().await.unwrap(); // served
    }
}
`,
};

describe("requests to a server the caller starts itself", () => {
  let dir: string;
  let summary: ProjectAnalysis;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "own-server-"));
    for (const [path, content] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "src", path)), { recursive: true });
      await writeFile(join(dir, "src", path), content);
    }
    await analyze({ projectRoot: join(dir, "src"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 180_000);

  afterAll(() => rm(dir, { recursive: true, force: true }));

  const source = "report-mailer/src/lib.rs";
  const linesWith = (word: string) =>
    FILES[source]!.split("\n").flatMap((l, i) => (new RegExp(`"${word}"|// ${word}`).test(l) ? [i + 1] : []));

  it("joins no route of the project, while the real router served in a test keeps its links", () => {
    const linked = (summary.apiRouteLinks ?? []).filter((l) => l.source === source).map((l) => l.sourceLine);
    expect(linesWith("mocked")).toHaveLength(2);
    expect(linked).toEqual(expect.arrayContaining(linesWith("served")));
    for (const line of linesWith("mocked")) expect(linked).not.toContain(line);
  });

  it("keeps the calls, answered from outside the analysis", () => {
    const calls = (summary.apiCalls ?? []).filter((c) => c.filePath === source && linesWith("mocked").includes(c.line));
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      expect(c.target).toBe("http://${address}/v1/matches");
      expect(c.origin).toMatchObject({ external: true, baseRef: { kind: "own-server", key: "address" } });
      expect(c.origin).not.toHaveProperty("project");
    }
  });

  it("leaves such a URL whole when unknown bases are split off", () => {
    const row = (baseRef?: DataSourceInfo["baseRef"]) =>
      ({ kind: "api-call", name: "GET", target: "http://${address}/v1/matches", line: 1, calls: [], filePath: "a.rs", ...(baseRef ? { baseRef } : {}) }) as DataSourceInfo & { filePath: string };
    const rows = [row({ kind: "own-server", key: "address" }), row()];
    expect(finalizeApiTargets(rows)).toBe(1);
    expect(rows.map((r) => r.target)).toEqual(["http://${address}/v1/matches", "/v1/matches"]);
  });
});
