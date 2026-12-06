import { describe, it, expect } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";
import { extractHumaRoutes } from "./huma.js";

const reg = (name: string, path: string) => `
func ${name}(api huma.API, club string) {
	huma.Register(api, huma.Operation{
		OperationID: "club-" + club + "-join",
		Method:      http.MethodPost,
		Path:        "${path}" + club + "/join",
	}, func(ctx context.Context, in *struct{}) (*Out, error) { return &Out{}, nil })
}
`;

const files = (callers: string): Record<string, string> => ({
  "go.mod": "module example.com/league\n\ngo 1.22\n\nrequire github.com/danielgtaylor/huma/v2 v2.20.0\n",
  "api/reg.go": `package api

import (
	"context"
	"net/http"

	"github.com/danielgtaylor/huma/v2"
)

type Out struct{ Body string }
${reg("registerHomeClub", "/club/")}
${reg("registerAwayClub", "/club/")}
${callers}
`,
  "web/call.ts": [
    "export const join = (name: string) => fetch(`/club/${name}/join`, { method: 'POST' });",
    "export const joinArsenal = () => fetch('/club/arsenal/join', { method: 'POST' });",
    "export const joinChelsea = () => fetch('/club/chelsea/join', { method: 'POST' });",
    "export const joinZebra = () => fetch('/club/zebra/join', { method: 'POST' });",
  ].join("\n"),
});

const linksOf = async (callers: string): Promise<string[]> => {
  const scan = await scanFiles(files(callers));
  try {
    return (scan.summary.apiRouteLinks ?? []).map((l) => `${l.url} > ${l.routePath}@${l.targetLine} ${l.confidence}${l.variant ? " variant" : ""}`).sort();
  } finally {
    await scan.done();
  }
};

/** (real-repo FP) registrars called once per name serve disjoint names; a call that writes a name reaches only its registrar. */
describe("a Huma registrar whose path holds its own parameter", () => {
  it("links the registrar called with the written name, and both twins for an unknown one", async () => {
    const links = await linksOf(`
func RegisterHome(api huma.API) {
	registerHomeClub(api, "arsenal")
}

func RegisterAway(api huma.API) {
	registerAwayClub(api, "chelsea")
}
`);
    const line = (needle: string): number => files("")["api/reg.go"]!.split("\n").findIndex((l) => l.includes(needle));
    expect(line("func registerHomeClub")).toBeGreaterThan(0);
    expect(links.filter((l) => l.startsWith("/club/arsenal/join"))).toEqual([expect.stringMatching(/^\/club\/arsenal\/join > \/club\/\{club\}\/join@\d+ INFERRED$/)]);
    const arsenal = links.find((l) => l.startsWith("/club/arsenal/join"))!;
    const chelsea = links.find((l) => l.startsWith("/club/chelsea/join"))!;
    // Two registrars, two lines: each name reaches its own.
    expect(arsenal.match(/@(\d+)/)![1]).not.toEqual(chelsea.match(/@(\d+)/)![1]);
    // A name no registrar is called with, and a hole: no call decides.
    expect(links.filter((l) => l.startsWith("/club/zebra/join"))).toHaveLength(1);
    expect(links.filter((l) => l.startsWith("/club/${name}/join")).map((l) => l.endsWith("AMBIGUOUS variant"))).toEqual([true, true]);
  });

  it("states nothing when one call hands a name the scan cannot read", async () => {
    const links = await linksOf(`
func RegisterHome(api huma.API, name string) {
	registerHomeClub(api, "arsenal")
	registerHomeClub(api, name)
}

func RegisterAway(api huma.API) {
	registerAwayClub(api, "chelsea")
}
`);
    const arsenal = links.filter((l) => l.startsWith("/club/arsenal/join"));
    expect(arsenal).toHaveLength(1);
    // The home registrar is called with an unknown name too: it may serve `arsenal`, and so may be reached by `chelsea`.
    const chelsea = links.filter((l) => l.startsWith("/club/chelsea/join"));
    expect(chelsea).toHaveLength(1);
    expect(chelsea[0]).toMatch(/AMBIGUOUS|INFERRED/);
  });
});

describe("a Huma registrar that reassigns its parameter before the path is built", () => {
  it("states no hole for it", () => {
    const body = (assign: string) => `package api

func registerClub(api huma.API, club string) {
${assign}	huma.Register(api, huma.Operation{Method: http.MethodPost, Path: "/club/" + club + "/join"}, func(ctx context.Context, in *struct{}) (*Out, error) { return &Out{}, nil })
}
`;
    const holes = (src: string) => extractHumaRoutes(src.split("\n")).map((r) => r.registrarHoles ?? []);
    expect(holes(body(""))).toEqual([[{ hole: "{club}", param: 1 }]]);
    expect(holes(body("\tclub = strings.ToLower(club)\n"))).toEqual([[]]);
  });
});
