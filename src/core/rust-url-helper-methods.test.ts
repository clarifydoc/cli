import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/**
 * A Rust client whose URL helper is a method (`self.fmt_url("v2/clubs")`, `Self::fmt_url(self, …)`), whose call ends
 * in `?`, or whose body joins a path onto a base (`self.base.join(path)`), beside the Express server it calls.
 */
const FILES: Record<string, string> = {
  "client/Cargo.toml": `[package]\nname = "league"\nversion = "0.1.0"\n`,
  "client/src/main.rs": [
    `struct LeagueClient { client: Client, base: Url, root: String }`,
    ``,
    `impl LeagueClient {`,
    `    fn make_url(&self, path: &str) -> Result<Url, url::ParseError> { self.base.join(path) }`,
    `    fn fmt_url(&self, path: &str) -> String { format!("{}/{}", self.root, path) }`,
    `    pub fn a(&self) { self.client.post(self.make_url("v2/clubs")?).send(); }`,
    `    pub fn b(&self) { self.client.post(self.fmt_url("v2/clubs")).send(); }`,
    `    pub fn c(&self, id: &str) { self.client.post(self.fmt_url(&format!("v2/players/{id}/suspend"))).send(); }`,
    `    pub fn d(&self) { self.client.get(Self::fmt_url(self, "v2/leagues/me")).send(); }`,
    `    pub fn e(&self) { self.client.get(self.fmt_url("v2/clubs").join("x")).send(); }`,
    `    pub fn f(&self) { self.client.get(self.make_url("https://other.example.com/clubs")?).send(); }`,
    `}`,
    `fn api_q(path: &str) -> Result<String, E> { Ok(format!("{}/{}", ROOT, path)) }`,
    `pub fn g(client: &Client) { client.post(api_q("v2/clubs")?).send(); }`,
    ``,
  ].join("\n"),
  "server/package.json": `{"name":"league-server","dependencies":{"express":"4"}}`,
  "server/app.js": [
    `const express = require("express");`,
    `const app = express();`,
    `app.post("/v2/clubs", (req, res) => res.json({}));`,
    `app.post("/v2/players/:id/suspend", (req, res) => res.json({}));`,
    `app.get("/v2/leagues/me", (req, res) => res.json({}));`,
    `app.listen(3000);`,
    ``,
  ].join("\n"),
};

describe.each([
  ["ANTLR", undefined],
  ["regex", "no-antlr"],
] as const)("Rust URL helper that is a method, ends in `?` or joins (%s front end)", (_name, feature) => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-rust-url-method-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
      await writeFile(join(dir, "repo", rel), text);
    }
    const previous = process.env.CLARIFYDOC_FEATURES;
    if (feature) process.env.CLARIFYDOC_FEATURES = feature;
    try {
      await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    } finally {
      if (previous === undefined) delete process.env.CLARIFYDOC_FEATURES;
      else process.env.CLARIFYDOC_FEATURES = previous;
    }
    summary = await loadReportSummary(join(dir, "out"));
  }, 180_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const targetAt = (line: number) => summary.apiCalls.find((c) => c.line === line)?.target;
  const linked = (line: number) => (summary.apiRouteLinks ?? []).filter((l) => l.sourceLine === line).map((l) => `${l.target}:${l.targetLine}`);

  it("reads the method, `Self::`, `?` and join forms, and links each to its Express route", () => {
    expect(targetAt(6)).toBe("/v2/clubs");
    expect(targetAt(7)).toBe("/v2/clubs");
    expect(targetAt(8)).toBe("/v2/players/${id}/suspend");
    expect(targetAt(9)).toBe("/v2/leagues/me");
    expect(targetAt(14)).toBe("/v2/clubs");
    expect(linked(6)).toEqual(["server/app.js:3"]);
    expect(linked(7)).toEqual(["server/app.js:3"]);
    expect(linked(8)).toEqual(["server/app.js:4"]);
    expect(linked(9)).toEqual(["server/app.js:5"]);
    expect(linked(14)).toEqual(["server/app.js:3"]);
  });

  it("leaves a path joined further and an absolute URL as the path unresolved", () => {
    expect(targetAt(10) ?? null).toBeNull();
    expect(targetAt(11) ?? null).toBeNull();
    expect(linked(10)).toEqual([]);
    expect(linked(11)).toEqual([]);
  });
});
