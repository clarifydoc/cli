import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import "../../registry.js";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";
import { extractGoDataSources } from "./data-sources.js";

const requests = (...body: string[]) =>
  extractGoDataSources(["import (", '\t"net/http"', '\t"github.com/go-resty/resty/v2"', ")", "func (g *Garage) load(id string) {", ...body, "}"])
    .filter((source) => source.kind === "api-call")
    .map((source) => source.target);

describe("the address of a Go request", () => {
  it("has a hole for each part that is no text", () => {
    expect(requests(
      '\thttp.Get("http://localhost:8080/cars/" + id + "/bays")',
      '\thttp.Get("http://localhost:8080/cars/" + id)',
      '\thttp.Get(fmt.Sprintf("http://localhost:8080/cars/%s/bays", id))',
      '\thttp.Get(base + "/cars/" + id + "/bays")',
    )).toEqual([
      "http://localhost:8080/cars/${id}/bays",
      "http://localhost:8080/cars/${id}",
      "http://localhost:8080/cars/${id}/bays",
      "${base}/cars/${id}/bays",
    ]);
  });

  it("is read alike by a client, a client in a struct, a built request and Resty", () => {
    const told = ["/cars/${id}/bays", "${g.base}/cars/${id}", "/cars/${id}?part=${url.QueryEscape(part)}"];
    const written = ['"/cars/" + id + "/bays"', 'fmt.Sprintf("%s/cars/%s", g.base, id)', '"/cars/" + id + "?part=" + url.QueryEscape(part)'];
    for (const [before, after] of [
      ["http.Get(", ")"], ["g.http.Post(", ', "text/plain", body)'], ["client.Get(", ")"], ["g.client.Delete(", ")"],
      ['http.NewRequest("GET", ', ", nil)"], ["http.NewRequestWithContext(ctx, http.MethodPut, ", ", body)"], ["client.R().Get(", ")"],
    ]) expect(requests(...written.map((address) => `\tres, err := ${before}${address}${after}`)), before).toEqual(told);
    expect(requests("\tclient.R().", "\t\tSetBody(car).", '\t\tPut("/cars/" + id + "/bays")')).toEqual(["/cars/${id}/bays"]);
  });

  it("may be held in a variable, and may go over lines", () => {
    expect(requests('\taddress := fmt.Sprintf("%s/cars/%s", g.base, id) // one car', "\thttp.Get(address)", "\tclient.Get(address)")).toEqual(["${Garage.base}/cars/${id}", "${Garage.base}/cars/${id}"]);
    expect(requests('\thttp.Get("/cars/" + // one car', '\t\tid + "/bays")')).toEqual(["/cars/${id}/bays"]);
    expect(requests("\thttp.Get(", '\t\tfmt.Sprintf(', '\t\t\t"/cars/%s/bays",', "\t\t\tid,", "\t\t),", "\t)")).toEqual(["/cars/${id}/bays"]);
  });

  it("reads a format as Go does", () => {
    const format = (text: string) => requests(`\thttp.Get(fmt.Sprintf(${text}))`)[0];
    expect(format('"/cars/%05d/%[1]d?at=%.2f%%20km", number, speed')).toBe("/cars/${number}/${number}?at=${speed}% 20km".replace("% ", "%"));
    expect(format('"%s/%s", base+"/v1", "cars"')).toBe("${base}/v1/cars");
    expect(format('"/cars/%s/%s", id')).toBe("/cars/${id}/{}");
    expect(format('"/cars/%s", keys{id}.text')).toBe("/cars/{}");
    expect(format("layout, id")).toBeNull();
  });

  it("keeps one literal and the marks inside a text", () => {
    expect(requests('\thttp.Get("/cars?sort=a+b,c)")', "\thttp.Get(`/cars/all`)", '\thttp.Get("/cars?id=" + id)', '\thttp.Get("/cars/" + name("a+b", id) + "/bays")')).toEqual([
      "/cars?sort=a+b,c)", "/cars/all", "/cars?id=${id}", '/cars/${name("a+b", id)}/bays',
    ]);
  });

  it("is unknown without a text", () => {
    expect(requests("\thttp.Get(base + id)", '\thttp.Get(fmt.Sprintf("%s%s", base, id))', "\thttp.Get(g.address())", "\tclient.Get(g.address)")).toEqual([null, null, null, null]);
  });
});

describe("a Go request whose address has a hole", () => {
  let root: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "go-addresses-"));
    const files: Record<string, string> = {
      "go.mod": "module example.com/garage\n\ngo 1.22\n",
      "server/main.go": `package main

import "github.com/gin-gonic/gin"

func main() {
	r := gin.Default()
	r.GET("/cars", listCars)
	r.GET("/cars/:id", showCar)
	r.GET("/cars/:id/bays", listBays)
	r.Run(":8080")
}

func listCars(c *gin.Context) {}
func showCar(c *gin.Context)  {}
func listBays(c *gin.Context) {}
`,
      "client/client.go": `package client

import (
	"fmt"
	"net/http"
)

func joined(id string)  { http.Get("http://localhost:8080/cars/" + id + "/bays") }
func ended(id string)   { http.Get("http://localhost:8080/cars/" + id) }
func filled(id string)  { http.Get(fmt.Sprintf("http://localhost:8080/cars/%s/bays", id)) }
func based(base, id string) { http.Get(base + "/cars/" + id + "/bays") }
func asked(id string)   { http.Get("http://localhost:8080/cars?id=" + id) }
func listed()           { http.Get("http://localhost:8080/cars") }
func trimmed(id string) { http.Get("http://localhost:8080/cars/" + strings.Trim(id, "/?") + "/bays") }
func unknown(base, path string) { http.Get(fmt.Sprintf("%s/%s", base, path)) }
`,
    };
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content);
    }
    await analyze({ projectRoot: root, outputDir: join(root, ".clarifydoc"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(root, ".clarifydoc"));
  }, 60000);
  afterAll(() => rm(root, { recursive: true, force: true }));

  it("reaches the route of its whole path", () => {
    const links = (summary.apiRouteLinks ?? []).map((link) => `${link.sourceLine} ${link.routePath} ${link.confidence}`).sort();
    expect(links).toEqual(["10 /cars/:id/bays EXTRACTED", "11 /cars/:id/bays INFERRED", "12 /cars EXTRACTED", "13 /cars EXTRACTED", "14 /cars/:id/bays EXTRACTED", "8 /cars/:id/bays EXTRACTED", "9 /cars/:id EXTRACTED"]);
  });
});
