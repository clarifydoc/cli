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

describe("a Huma registrar called twice by one function", () => {
  it("reads the name each call hands, not only the first call's", async () => {
    const links = await linksOf(`
func RegisterHome(api huma.API) {
	registerHomeClub(api, "arsenal")
	registerHomeClub(api, "zebra")
}

func RegisterAway(api huma.API) {
	registerAwayClub(api, "chelsea")
}
`);
    const at = (name: string) => links.filter((l) => l.startsWith(`/club/${name}/join`));
    expect(at("zebra")).toEqual([expect.stringMatching(/INFERRED$/)]);
    expect(at("zebra")[0]!.match(/@(\d+)/)![1]).toEqual(at("arsenal")[0]!.match(/@(\d+)/)![1]);
    expect(at("chelsea")[0]!.match(/@(\d+)/)![1]).not.toEqual(at("zebra")[0]!.match(/@(\d+)/)![1]);
  });
});

/** (real-repo FP) registrars handed a factory read the name off what it builds: `name := factory().Name()`. */
describe("a Huma registrar whose hole is read off a factory it is handed", () => {
  const source = (pkg: string, name: string) => `package ${pkg}

type Source struct{}

func (s *Source) Name() string {
	return "${name}"
}

// A namesake method on another type of the package: never the source's name.
type Event struct{}

func (e *Event) Name() string {
	return "${name}.kickoff"
}
`;
  const project = (): Record<string, string> => ({
    "go.mod": "module example.com/league\n\ngo 1.22\n\nrequire github.com/danielgtaylor/huma/v2 v2.20.0\n",
    "source/source.go": "package source\n\ntype Source interface {\n\tName() string\n}\n",
    "sources/derby/derby.go": source("derby", "derby"),
    "sources/friendly/friendly.go": source("friendly", "friendly"),
    "sources/cup/cup.go": source("cup", "cup"),
    // A namesake type of another package, built by no registrar call: its name serves nothing.
    "sources/rival/rival.go": source("rival", "friendly"),
    "api/reg.go": `package api

import (
	"context"
	"net/http"

	"github.com/danielgtaylor/huma/v2"
	"example.com/league/source"
	"example.com/league/sources/cup"
	"example.com/league/sources/derby"
	"example.com/league/sources/friendly"
)

type Out struct{ Body string }

func RegisterFileRoutes(api huma.API) {
	registerFileSource(api, func() source.Source { return &derby.Source{} })
	registerFileSource(api, func() source.Source { return &friendly.Source{} })
}

func registerFileSource(api huma.API, factory func() source.Source) {
	name := factory().Name()
	huma.Register(api, huma.Operation{
		Method: http.MethodGet,
		Path:   "/import/" + name + "/status",
	}, func(ctx context.Context, _ *struct{}) (*Out, error) { return &Out{}, nil })
}

func RegisterLiveRoutes(api huma.API) {
	registerLiveSource(api, true, func() source.Source { return &cup.Source{} })
}

func registerLiveSource(api huma.API, enabled bool, factory func() source.Source) {
	if !enabled {
		return
	}
	name := factory().Name()
	registerStatus(api, name, factory)
}

func registerStatus(api huma.API, name string, factory func() source.Source) {
	huma.Register(api, huma.Operation{
		Method: http.MethodGet,
		Path:   "/import/" + name + "/status",
	}, func(ctx context.Context, _ *struct{}) (*Out, error) { return &Out{}, nil })
}
`,
    "web/call.ts": [
      "export const derby = () => fetch('/import/derby/status');",
      "export const friendly = () => fetch('/import/friendly/status');",
      "export const cup = () => fetch('/import/cup/status');",
      "export const any = (name: string) => fetch(`/import/${name}/status`);",
      "export const zebra = () => fetch('/import/zebra/status');",
    ].join("\n"),
  });

  it("links the registrar whose factory builds the named source, and both for a hole", async () => {
    const files = project();
    const scan = await scanFiles(files);
    try {
      const links = (scan.summary.apiRouteLinks ?? []).map((l) => `${l.url} > @${l.targetLine} ${l.confidence}${l.variant ? " variant" : ""}`).sort();
      const line = (needle: string) => files["api/reg.go"]!.split("\n").findIndex((l) => l.includes(needle)) + 1;
      const file = line("huma.Register(api, huma.Operation{");
      const live = files["api/reg.go"]!.split("\n").findIndex((l, i) => i + 1 > file && l.includes("huma.Register(api, huma.Operation{")) + 1;
      expect(links.filter((l) => l.startsWith("/import/derby/"))).toEqual([`/import/derby/status > @${file} INFERRED`]);
      expect(links.filter((l) => l.startsWith("/import/friendly/"))).toEqual([`/import/friendly/status > @${file} INFERRED`]);
      expect(links.filter((l) => l.startsWith("/import/cup/"))).toEqual([`/import/cup/status > @${live} INFERRED`]);
      expect(links.filter((l) => l.startsWith("/import/${name}/"))).toEqual([`/import/\${name}/status > @${file} AMBIGUOUS variant`, `/import/\${name}/status > @${live} AMBIGUOUS variant`]);
      expect(links.filter((l) => l.startsWith("/import/zebra/"))).toHaveLength(1);
    } finally {
      await scan.done();
    }
  });
});

describe("the facts a factory registrar states", () => {
  it("states the hole read off a parameter once, and nothing for a local written twice", () => {
    const body = (assign: string) => `package api

func registerClub(api huma.API, factory func() Source) {
${assign}	huma.Register(api, huma.Operation{Method: http.MethodGet, Path: "/club/" + name + "/join"}, func(ctx context.Context, in *struct{}) (*Out, error) { return &Out{}, nil })
}
`;
    const holes = (src: string) => extractHumaRoutes(src.split("\n")).map((r) => r.registrarHoles ?? []);
    expect(holes(body("\tname := factory().Name()\n"))).toEqual([[{ hole: "{name}", param: 1, method: "Name" }]]);
    expect(holes(body("\tname := factory().Name()\n\tname = strings.ToLower(name)\n"))).toEqual([[]]);
    expect(holes(body("\tname := lookup(factory)\n"))).toEqual([[]]);
  });
});

describe("a Huma registrar whose later call in one function hands a value the scan cannot read", () => {
  it("states no hole for a field read, and reads a literal handed beside another API value", async () => {
    const homeLine = files("")["api/reg.go"]!.split("\n").findIndex((l) => l.includes("func registerHomeClub")) + 2;
    const chelseaOf = async (second: string) => (await linksOf(`
func RegisterHome(api huma.API, cfg Config) {
	registerHomeClub(api, "arsenal")
${second}
}

type Config struct{ Club string }

func RegisterAway(api huma.API) {
	registerAwayClub(api, "chelsea")
}
`)).filter((l) => l.startsWith("/club/chelsea/join"));
    // The home registrar may serve any name: `chelsea` reaches it too.
    expect((await chelseaOf("\tregisterHomeClub(api, cfg.Club)")).some((l) => l.includes(`@${homeLine} `))).toBe(true);
    expect((await chelseaOf("\tother := api\n\tregisterHomeClub(other, \"chelsea\")")).some((l) => l.includes(`@${homeLine} `))).toBe(true);
  });

  it("states no hole for a factory handed by name", async () => {
    const files = {
      "go.mod": "module example.com/league\n\ngo 1.22\n\nrequire github.com/danielgtaylor/huma/v2 v2.20.0\n",
      "source/source.go": "package source\n\ntype Source interface {\n\tName() string\n}\n",
      "sources/derby/derby.go": "package derby\n\ntype Source struct{}\n\nfunc (s *Source) Name() string {\n\treturn \"derby\"\n}\n",
      "sources/cup/cup.go": "package cup\n\ntype Source struct{}\n\nfunc (s *Source) Name() string {\n\treturn \"cup\"\n}\n",
      "api/reg.go": `package api

import (
	"context"
	"net/http"

	"github.com/danielgtaylor/huma/v2"
	"example.com/league/source"
	"example.com/league/sources/cup"
	"example.com/league/sources/derby"
)

type Out struct{ Body string }

func newCup() source.Source { return &cup.Source{} }

func RegisterFileRoutes(api huma.API) {
	registerFileSource(api, func() source.Source { return &derby.Source{} })
	registerFileSource(api, newCup)
}

func registerFileSource(api huma.API, factory func() source.Source) {
	name := factory().Name()
	huma.Register(api, huma.Operation{
		Method: http.MethodGet,
		Path:   "/import/" + name + "/status",
	}, func(ctx context.Context, _ *struct{}) (*Out, error) { return &Out{}, nil })
}

func RegisterLiveRoutes(api huma.API) {
	registerLiveSource(api, func() source.Source { return &cup.Source{} })
}

func registerLiveSource(api huma.API, factory func() source.Source) {
	name := factory().Name()
	huma.Register(api, huma.Operation{
		Method: http.MethodGet,
		Path:   "/import/" + name + "/status",
	}, func(ctx context.Context, _ *struct{}) (*Out, error) { return &Out{}, nil })
}
`,
      "web/call.ts": "export const cup = () => fetch('/import/cup/status');\n",
    };
    const scan = await scanFiles(files);
    try {
      const file = files["api/reg.go"].split("\n").findIndex((l) => l.includes("huma.Register(api")) + 1;
      const links = (scan.summary.apiRouteLinks ?? []).filter((l) => l.url === "/import/cup/status");
      // The file registrar is handed a factory read nowhere: it may serve `cup` too.
      expect(links.some((l) => l.targetLine === file)).toBe(true);
    } finally {
      await scan.done();
    }
  });
});

describe("a Huma registrar that changes its hole by a compound assignment", () => {
  it("states no hole for it", () => {
    const body = (params: string, assign: string, hole: string) => `package api

func registerClub(api huma.API, ${params}) {
${assign}	huma.Register(api, huma.Operation{Method: http.MethodGet, Path: "/club/" + ${hole} + "/join"}, func(ctx context.Context, in *struct{}) (*Out, error) { return &Out{}, nil })
}
`;
    const holes = (src: string) => extractHumaRoutes(src.split("\n")).map((r) => r.registrarHoles ?? []);
    expect(holes(body("factory func() Source", "\tname := factory().Name()\n\tname += \"-v2\"\n", "name"))).toEqual([[]]);
    expect(holes(body("club string", "\tclub += \"-v2\"\n", "club"))).toEqual([[]]);
    expect(holes(body("club string", "\tif club <= \"m\" {\n\t}\n", "club"))).toEqual([[{ hole: "{club}", param: 1 }]]);
  });
});
