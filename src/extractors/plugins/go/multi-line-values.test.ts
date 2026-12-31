import { describe, it, expect } from "vitest";
import { extractGoLocalTypes, goPackageVars } from "./locals.js";
import { libraryGenericResults } from "./library-generics.js";
import { extractFunctionsWithSpec } from "../shared/regex-base.js";
import { goSpec } from "./index.js";

const results = new Map([["NewClub", ["*Club", "error"]], ["NewKit", ["*Kit"]]]);
const locals = (body: string): string[] =>
  extractGoLocalTypes(body.split("\n"), [], results).map((l) =>
    [l.name, l.type || (l.aliasOf && `=${l.aliasOf}`) || `<-${l.from}`, l.element ? "element" : "", l.typeArgs?.join() ?? "", JSON.stringify(l.argTypes ?? "")].join(" ").replace(/ +""$/, ""));
const packageVars = (src: string): string[] => goPackageVars(src.split("\n"), results).map((v) => `${v.line} ${v.name} ${v.from ? `<-${v.from}` : v.type}`);

describe("a Go value that goes on over several lines", () => {
  it("gives a short declaration the call's result", () => {
    expect(locals("\tclub, err := NewClub(league.Config{\n\t\tName: \"a) {\", // one )\n\t})\n\tif err != nil {\n\t\treturn err\n\t}\n\tkit := NewKit(\n\t\t1,\n\t)")).toEqual(["club *Club", "err error", "kit *Kit"]);
    expect(locals("\tcar, err := garage.Find(\n\t\tctx, /* ) */\n\t\t`)\n)`,\n\t\tid)\n\tcar.Start()")).toEqual(["car <-garage.Find()"]);
    expect(locals("\trows := db.Query(`SELECT (a\n\t\tFROM b`, id)")).toEqual(["rows <-db.Query()"]);
  });

  it("follows a chain that is closed or goes on behind the line", () => {
    expect(locals("\tcity := league.Club(\n\t\tid,\n\t).Address(\n\t\t1).City()\n\tcoach := club.\n\t\tStaff(). // the first\n\t\tCoach()")).toEqual(["city <-league.Club().Address().City()", "coach <-club.Staff().Coach()"]);
  });

  it("types what an if, a var and a loop bind", () => {
    expect(locals("\tif car, ok := garage.Find(\n\t\tid,\n\t); ok {\n\t\tcar.Start()\n\t} else if kit := NewKit(\n\t\tid); kit != nil {\n\t}\n\tvar club, err = NewClub(\n\t\t1)")).toEqual(["kit *Kit", "club *Club", "err error", "car <-garage.Find()"]);
    expect(locals("\tfor _, car := range garage.Cars(\n\t\tid,\n\t) {\n\t\tcar.Start()\n\t}\n\tfor _, kit := range []*Kit{\n\t\thome,\n\t\taway,\n\t} {\n\t}")).toEqual(["kit *Kit", "car <-garage.Cars() element"]);
  });

  it("types the element of a collection that is built over several lines", () => {
    expect(locals("\tcars := []*Car{\n\t\t{Name: \"a\"},\n\t}\n\tfirst := cars[0]\n\tkits := make(\n\t\tmap[string]*Kit,\n\t)\n\tfor _, kit := range kits {\n\t}")).toEqual(["first *Car", "kit *Kit"]);
  });

  it("keeps the places of a generic call's arguments", () => {
    expect(locals("\tcar := Pick[*Car](\n\t\t`a\n\t\tb`,\n\t\t&Kit{},\n\t)")).toEqual(['car <-Pick()  *Car [null,"*Kit"]']);
  });

  it("leaves what a function literal inside declares, and what never closes, as it was", () => {
    // `car` is bound twice, inside the literal too.
    expect(locals("\tcar := garage.With(func() {\n\t\tcar := 5\n\t\tkit := NewKit()\n\t})")).toEqual(["kit *Kit"]);
    expect(locals("\tcar := garage.Find(\n\t\tid")).toEqual([]);
    expect(locals("\tcar := garage.Find(id) +\n\t\tother()\n\tclub := func() *Club {\n\t\treturn nil\n\t}()")).toEqual([]);
  });

  it("types a package variable, and reads no field of its literal as one", () => {
    expect(packageVars("var home, err = NewClub(\n\t1,\n)\nvar (\n\taway = league.Open(league.Config{\n\t\tName: \"a\",\n\t\tSize int,\n\t})\n\tcars = map[string]*Car{\n\t\tfirst: nil,\n\t}\n\tkit Kit\n)\nvar last Kit")).toEqual([
      "1 home *Club", "1 err error", "5 away <-league.Open()", "9 cars map[string]*Car", "12 kit Kit", "14 last Kit",
    ]);
  });

  it("reads no variable from a comment or a raw string", () => {
    expect(packageVars("/*\nvar ghost Club\n*/\nvar page = `\nvar phantom Club\n`\nvar kit Kit")).toEqual(["7 kit Kit"]);
  });
});

describe("a function of a library that is handed a function literal", () => {
  const lines = ['package league', 'import "github.com/samber/lo"'];
  const typed = (body: string): string[] =>
    extractGoLocalTypes(body.split("\n"), [], results, undefined, { env: { fields: new Map(), packageVars: new Map(), results: new Map() }, libraryGenerics: libraryGenericResults(lines) }).map((l) => `${l.name} ${l.type || `<-${l.from}`}`);

  it("gives what the literal takes first", () => {
    expect(typed("\tcar, ok := lo.Find(all, func(c *garage.Car) bool {\n\t\treturn c.Has(\"a\")\n\t})\n\tfast := lo.Filter(all, func(c Car, _ int) bool {\n\t\treturn true\n\t})\n\tfor _, one := range fast {\n\t}")).toEqual(["car *garage.Car", "fast []Car", "one Car"]);
    expect(typed("\tfor _, one := range lo.Filter(all, func(c Car, _ int) bool {\n\t\treturn true\n\t}) {\n\t}")).toEqual(["one Car"]);
  });

  it("leaves a call that states no type, and a value of the library's name", () => {
    expect(typed("\ta, ok := lo.Find(all, isFast)\n\tb, ok := lo.Find(all, func(c, d Car) bool { return true })\n\td := lo.Map(all, func(c Car, _ int) Kit { return c.Kit })")).toEqual(["a <-lo.Find()", "b <-lo.Find()", "d <-lo.Map()"]);
    expect(typed("\tlo := other()\n\tcar := lo.Find(all, func(c Car) bool { return true })")).toEqual(["lo <-other()", "car <-lo.Find()"]);
  });
});

describe("a call on the receiver's field that a local is named like", () => {
  it("is named by its whole path", () => {
    const src = "package league\ntype Fixture struct { club Clubs }\nfunc (f *Fixture) Play() {\n\tclub, err := f.club.Find(\n\t\t1,\n\t)\n\tclub.Train()\n}\nfunc (f *Fixture) Rest() {\n\tf.club.Find(1)\n}".split("\n");
    const fns = extractFunctionsWithSpec(src, goSpec);
    goSpec.extractClasses!(src, fns);
    expect(fns.map((fn) => fn.calls.map((c) => c.name))).toEqual([["f.club.Find", "club.Train"], ["club.Find"]]);
  });
});

describe("a Go type whose body holds a brace or a comment that is no code", () => {
  const types = (src: string) => {
    const lines = src.split("\n");
    return goSpec.extractClasses!(lines, extractFunctionsWithSpec(lines, goSpec)).map((c) => `${c.line}-${c.endLine} ${c.name}: ${c.properties.map((p) => `${p.name} ${p.type}`).join(", ")}`);
  };

  it("ends at its own brace", () => {
    expect(types("package league\ntype Match struct { /* one of { */\n\tRow int // {\n\tTag string `default:\"{\"`\n}\ntype Whistle struct {\n\tLoud bool\n}")).toEqual(["2-5 Match: Row int, Tag string", "6-8 Whistle: Loud bool"]);
  });

  it("has no field that a comment of several lines holds", () => {
    expect(types("package league\ntype Stadium struct {\n\tName string /* was:\n\tGhost string\n\t*/\n\tSeats int\n}")).toEqual(["2-7 Stadium: Name string, Seats int"]);
  });

  it("is none in a comment or a raw string", () => {
    expect(types("package league\n/*\ntype Ghost struct {\n\tRow int\n}\n*/\nconst page = `\ntype Phantom struct {\n}`\ntype Car struct{}")).toEqual(["10-10 Car: "]);
  });
});
