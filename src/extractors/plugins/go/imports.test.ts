import { describe, it, expect } from "vitest";
import { extractGoImports } from "./imports.js";

describe("extractGoImports", () => {
  it("reads bare, aliased, blank and dot imports — and only inside import declarations (real-repo FP)", () => {
    const src = `package routers

import "fmt"
import web "league.dev/modules/web"

import (
	"net/http" // stdlib

	packages_router "league.dev/routers/api/packages"
	_ "league.dev/modules/markup/external"
	. "league.dev/modules/testhelpers"
)

var contentTypes = []string{
	"application/json",
	"text/plain",
}
`;
    expect(extractGoImports(src.split("\n")).map((i) => `${i.line} ${i.source} [${i.specifiers.join(",")}]`)).toEqual([
      "3 fmt [fmt]",
      "4 league.dev/modules/web [web]",
      "7 net/http [http]",
      "9 league.dev/routers/api/packages [packages_router]",
      "10 league.dev/modules/markup/external []",
      "11 league.dev/modules/testhelpers [testhelpers]",
    ]);
  });

  it("puts a dot import's names in scope", () => {
    const imports = extractGoImports(["import (", '\t. "league.dev/modules/whistle"', '\t"fmt"', ")"]);
    expect(imports.map((i) => i.inScope)).toEqual([{ module: "league.dev/modules/whistle" }, undefined]);
  });

  it("reads a one-line import block", () => {
    expect(extractGoImports([`import ("os")`]).map((i) => i.source)).toEqual(["os"]);
  });

  it("names a package by the segment before a major-version suffix and by the suffix", () => {
    const src = `package league

import (
	"example.com/club/cli/v2"
	"gopkg.in/referee.v3"
	"example.com/club/v2/stadium"
	renamed "example.com/club/pitch/v10"
)
`;
    expect(extractGoImports(src.split("\n")).map((i) => `${i.source} [${i.specifiers.join(",")}]`)).toEqual([
      "example.com/club/cli/v2 [cli,v2]",
      "gopkg.in/referee.v3 [referee,referee.v3]",
      "example.com/club/v2/stadium [stadium]",
      "example.com/club/pitch/v10 [renamed]",
    ]);
  });

  it("leaves out of the name what stands before and after it in a directory's (`go-pitch`, `lineup.go`)", () => {
    const names = (path: string) => extractGoImports([`import "${path}"`])[0]!.specifiers;
    expect(["example.com/club/go-pitch", "example.com/club/lineup.go", "example.com/club/go-turf/v2", "example.com/club/whistle-go", "example.com/club/go"].map(names)).toEqual([
      ["pitch", "go-pitch"], ["lineup", "lineup.go"], ["turf", "go-turf", "v2"], ["whistle", "whistle-go"], ["go"],
    ]);
  });
});
