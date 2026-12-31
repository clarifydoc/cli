import { describe, expect, it } from "vitest";
import type { FileAnalysis, RouteInfo } from "../types/analysis.js";
import { attachServerRedirects } from "./server-redirects.js";

const route = (path: string, line = 1): RouteInfo & { filePath: string } => ({ path, kind: "api", httpMethod: "GET", line, filePath: "garage/routes.js", middleware: [] }) as unknown as RouteInfo & { filePath: string };
const analyses: FileAnalysis[] = [];

describe("the line of a route", () => {
  it("is read for where it sends the browser on to", () => {
    const routes = [route("/kits", 2), route("/clubs", 3)];
    expect(attachServerRedirects(routes, analyses, [], () => 'const app = express();\napp.get("/kits", (_, res) => res.redirect("/clubs"));\napp.get("/clubs", clubs);\n')).toBe(1);
    expect(routes.map((r) => r.redirectsTo)).toEqual([["/clubs"], undefined]);
  });

  it("is not where it is as long as a whole file: a document or a bundle holds each of its routes on it", () => {
    const routes = Array.from({ length: 2000 }, (_, n) => route(`/clubs/${n}`));
    const line = `{"paths":{${routes.map((r) => `"${r.path}":{"get":{"description":"${"a kick-off ".repeat(200)}"}}`).join(",")}}}`;
    const begun = Date.now();
    expect(attachServerRedirects(routes, analyses, [], () => line)).toBe(0);
    expect(Date.now() - begun).toBeLessThan(2000);
  });
});
