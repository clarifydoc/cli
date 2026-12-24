import { describe, it, expect } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";
import { goStructuralMatch } from "./structural-match.js";

/** A generated client of one module: the interface over the package's own types, and the struct behind it. */
const generated = `package pb

import "context"

type RepairOrder struct{ Id string }
type Receipt struct{ Id string }

type MechanicClient interface {
	Repair(ctx context.Context, in *RepairOrder) (*Receipt, error)
}

type mechanicClient struct{ url string }

func NewMechanicClient(url string) MechanicClient {
	return &mechanicClient{url: url}
}

func (c *mechanicClient) Repair(ctx context.Context, in *RepairOrder) (*Receipt, error) {
	return &Receipt{Id: in.Id}, nil
}
`;
const service = (name: string): Record<string, string> => ({
  [`${name}/go.mod`]: `module example.com/${name}\n\ngo 1.22\n`,
  [`${name}/pb/car.go`]: generated,
  [`${name}/main.go`]: `package main

import (
	"context"

	pb "example.com/${name}/pb"
)

func main() {
	c := pb.NewMechanicClient("bay")
	c.Repair(context.Background(), &pb.RepairOrder{Id: "1"})
}
`,
});

async function linksOf(files: Record<string, string>): Promise<string[]> {
  const scan = await scanFiles(files);
  try {
    return (scan.summary.symbolLinks ?? [])
      .filter((l) => l.strategy === "interface-fanout" || l.strategy === "interface-redirect")
      .map((l) => `${l.sourceFile}:${l.sourceSymbol} > ${l.targetFile}:${l.targetSymbol} ${l.strategy}`)
      .sort();
  } finally {
    await scan.done();
  }
}

describe("a Go interface over types of its own package", () => {
  it("is implemented by its own copy of a generated client, which a call then reaches (real-repo FP)", async () => {
    expect(await linksOf({ ...service("garage"), ...service("showroom") })).toEqual(["garage", "showroom"].flatMap((name) => [
      `${name}/main.go:main > ${name}/pb/car.go:mechanicClient.Repair interface-redirect`,
      `${name}/pb/car.go:MechanicClient.Repair > ${name}/pb/car.go:mechanicClient.Repair interface-fanout`,
    ]));
  });

  const league = {
    "go.mod": "module example.com/league\n\ngo 1.22\n",
    "pb/car.go": `package pb

type Order struct{ Id string }
type Item struct{ N int }
type Kit interface{ Name() string }

type Mechanic interface {
	Repair(in *Order) error
}

type Crew interface {
	Mechanic
	Sign(name string) error
}

type Shelf[Item any] interface {
	Store(i Item) error
}

type Bay interface {
	Park(all []Order, byName map[string]*Order, done func(order *Order) error) error
}

type Wash interface {
	Clean(s Soap) error
}
`,
  };
  const implementers = async (files: Record<string, string>): Promise<string[]> =>
    (await linksOf({ ...league, ...files })).filter((l) => l.endsWith("interface-fanout")).map((l) => l.replace(" interface-fanout", "").replace(/^pb\/car\.go:/, "")).sort();

  it("is not implemented over another package's type of the name, however the type is written", async () => {
    expect(await implementers({
      "own/a.go": `package own

type Order struct{ Id string }

type byOwn struct{}

func (byOwn) Repair(in *Order) error { return nil }
func (byOwn) Sign(name string) error { return nil }
func (byOwn) Park(all []Order, byName map[string]*Order, done func(order *Order) error) error { return nil }
`,
      "defined/a.go": `package defined

import "example.com/league/pb"

type Order pb.Order

type byDefined struct{}

func (byDefined) Repair(in *Order) error { return nil }
`,
      "copy/pb/car.go": "package pb\n\ntype Order struct{ Id string }\n",
      "work/a.go": `package work

import "example.com/league/copy/pb"

type byCopy struct{}

func (byCopy) Repair(in *pb.Order) error { return nil }
`,
    })).toEqual([]);
  });

  it("is implemented where the type is written through its package, a dot import or an alias", async () => {
    expect(await implementers({
      "through/a.go": `package through

import orders "example.com/league/pb"

type Order struct{ N int }

type byPackage struct{}

func (byPackage) Repair(in *orders.Order) error { return nil }
func (byPackage) Sign(name string) error { return nil }
`,
      "dotted/a.go": `package dotted

import . "example.com/league/pb"

type byDot struct{}

func (byDot) Repair(in *Order) error { return nil }
`,
      "aliased/a.go": `package aliased

import "example.com/league/pb"

type (
	Order = pb.Order
)

type byAlias struct{}

func (byAlias) Repair(in *Order) error { return nil }
`,
      "aliased/other_build.go": "//go:build bench\n\npackage aliased\n\ntype Order struct{ N int }\n",
    })).toEqual([
      "Crew.Sign > through/a.go:byPackage.Sign",
      "Mechanic.Repair > aliased/a.go:byAlias.Repair",
      "Mechanic.Repair > dotted/a.go:byDot.Repair",
      "Mechanic.Repair > through/a.go:byPackage.Repair",
    ]);
  });

  it.each(["example.com/league/pb", "github.com/example/orders"])("reads a bare name as the dot import's in an external test package, a library's saying nothing (%s)", async (imported) => {
    expect(await implementers({
      "kit/kit.go": "package kit\n\ntype Order struct{ N int }\n",
      "kit/kit_test.go": `package kit_test

import . "${imported}"

type Fixer interface {
	Repair(in *Order) error
}
`,
      "pb/fixer.go": `package pb

type fixer struct{}

func (fixer) Repair(in *Order) error { return nil }
`,
    })).toContain("kit/kit_test.go:Fixer.Repair > pb/fixer.go:fixer.Repair");
  });

  it("keeps an implementation written through a module the scan holds two copies of", async () => {
    const step = (name: string): Record<string, string> => ({
      [`${name}/go.mod`]: "module example.com/garage\n\ngo 1.22\n",
      [`${name}/pb/car.go`]: "package pb\n\ntype Order struct{ Id string }\n\ntype Mechanic interface {\n\tRepair(in *Order) error\n}\n",
      [`${name}/work/a.go`]: `package work

import "example.com/garage/pb"

type fixer struct{}

func (fixer) Repair(in *pb.Order) error { return nil }
`,
    });
    expect((await linksOf({ ...step("first"), ...step("second") })).filter((l) => l.startsWith("second/"))).toContain(
      "second/pb/car.go:Mechanic.Repair > second/work/a.go:fixer.Repair interface-fanout");
  });

  it("keeps an implementation whose types only one package declares, and one of a type parameter", async () => {
    expect(await implementers({
      "own/a.go": `package own

type Item struct{ N int }

type shelf struct{}

func (shelf) Store(i Item) error { return nil }

type tub struct{}

func (tub) Clean(s Soap) error { return nil }
`,
      "pb/second.go": "package pb\n\ntype Soap struct{}\n",
    })).toEqual(["Shelf.Store > own/a.go:shelf.Store", "Wash.Clean > own/a.go:tub.Clean"]);
  });

  it("reads an embedded interface's and a promoted method's types in the package that writes them", async () => {
    expect(await implementers({
      "own/a.go": `package own

import "example.com/league/pb"

type Order struct{ N int }

type Boss interface {
	pb.Mechanic
	Sign(name string) error
}

type right struct{}

func (right) Repair(in *pb.Order) error { return nil }
func (right) Sign(name string) error { return nil }

type wrong struct{}

func (wrong) Repair(in *Order) error { return nil }
func (wrong) Sign(name string) error { return nil }

type wraps struct {
	pb.Mechanic
}

func (wraps) Sign(name string) error { return nil }
`,
    })).toEqual([
      "Crew.Sign > own/a.go:right.Sign",
      "Crew.Sign > own/a.go:wraps.Sign",
      "Mechanic.Repair > own/a.go:right.Repair",
      "own/a.go:Boss.Sign > own/a.go:right.Sign",
      "own/a.go:Boss.Sign > own/a.go:wraps.Sign",
    ]);
  });
});

describe("goStructuralMatch.typeNames", () => {
  it("states each named type with its package, in order", () => {
    const names = (t: string) => goStructuralMatch.typeNames!(t).map((n) => (n.qualifier ? `${n.qualifier}.${n.name}` : n.name));
    expect(names("map[string]*pb.Order")).toEqual(["string", "pb.Order"]);
    expect(names("...Order")).toEqual(["Order"]);
    expect(names("<-chan Page[pb.Order]")).toEqual(["Page", "pb.Order"]);
    expect(names("func(order *Order, at time.Time) error")).toEqual(["Order", "time.Time"]);
    expect(names("struct{ Order string }")).toEqual([]);
    expect(names("interface{ Keep(m struct{ N Item }) Order }")).toEqual([]);
  });
});
