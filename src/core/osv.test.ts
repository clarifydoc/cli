import { describe, it, expect } from "vitest";
import { attachOsvAdvisories } from "./osv.js";
import type { ExternalPackage } from "../types/analysis.js";

const pkg = (name: string, ecosystem: ExternalPackage["ecosystem"], version: string | null, resolvedVersion?: string): ExternalPackage =>
  ({ name, ecosystem, version, scope: "prod", category: "other", declaredIn: "package.json", ...(resolvedVersion ? { resolvedVersion } : {}) }) as ExternalPackage;

/** An answer of the service: `body` as JSON, or its text as it is. */
const answer = (body: unknown): Response => new Response(typeof body === "string" ? body : JSON.stringify(body));

describe("attachOsvAdvisories", () => {
  it("asks only about exact versions and records advisories with OSV's own severity", async () => {
    const calls: Array<{ url: string; body?: unknown }> = [];
    const fake = (async (url: string, init?: { body?: string }) => {
      calls.push({ url, body: init?.body ? JSON.parse(init.body) : undefined });
      if (url.endsWith("/v1/querybatch")) {
        return answer({ results: [{ vulns: [{ id: "GHSA-p6mc-m468-83gw" }] }, {}] });
      }
      return answer({ summary: "Prototype pollution in lodash", aliases: ["CVE-2020-8203"], database_specific: { severity: "HIGH" }, severity: [{ type: "CVSS_V3", score: "CVSS:3.1/AV:N/…" }] });
    }) as unknown as typeof fetch;
    const lodash = pkg("lodash", "npm", "^4.17.0", "4.17.15");
    const express = pkg("express", "npm", "4.18.2");
    const ranged = pkg("react", "npm", "^18.2.0");
    const result = await attachOsvAdvisories([lodash, express, ranged], { fetch: fake });
    expect(result).toEqual({ asked: 2, vulnerable: 1 });
    // A range is never queried by its lower bound.
    expect((calls[0]!.body as { queries: unknown[] }).queries).toEqual([
      { package: { name: "lodash", ecosystem: "npm" }, version: "4.17.15" },
      { package: { name: "express", ecosystem: "npm" }, version: "4.18.2" },
    ]);
    expect(lodash.advisories).toEqual([{ id: "GHSA-p6mc-m468-83gw", summary: "Prototype pollution in lodash", severity: "HIGH", aliases: ["CVE-2020-8203"] }]);
    expect(express.advisories).toBeUndefined();
  });

  it("marks half of a character an advisory's text spells", async () => {
    const fake = (async (url: string) =>
      answer(url.endsWith("/v1/querybatch") ? '{"results":[{"vulns":[{"id":"GHSA-\\ud83c"}]}]}' : '{"summary":"Tyre \\ud83c bursts","aliases":["CVE-\\udfc6"]}')) as unknown as typeof fetch;
    const lodash = pkg("lodash", "npm", "4.17.15");
    await attachOsvAdvisories([lodash], { fetch: fake });
    expect(lodash.advisories).toEqual([{ id: "GHSA-\ufffd", summary: "Tyre \ufffd bursts", aliases: ["CVE-\ufffd"] }]);
  });

  it("never fails the analysis when OSV is unreachable", async () => {
    const down = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    const p = pkg("lodash", "npm", "4.17.15");
    expect(await attachOsvAdvisories([p], { fetch: down })).toEqual({ asked: 1, vulnerable: 0, error: "offline" });
    expect(p.advisories).toBeUndefined();
  });
});

describe("a package of the repository itself", () => {
  it("is never sent to OSV", async () => {
    let asked = 0;
    const fake = (async () => { asked++; return answer({ results: [] }); }) as unknown as typeof fetch;
    const tyres = { ...pkg("@league/tyres", "npm", "1.0.0"), local: "packages-tyres" };
    expect(await attachOsvAdvisories([tyres], { fetch: fake })).toEqual({ asked: 0, vulnerable: 0 });
    expect(asked).toBe(0);
  });
});
