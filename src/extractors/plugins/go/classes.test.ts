import { describe, it, expect, beforeAll } from "vitest";
import { extractFunctionsWithSpec } from "../shared/regex-base.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { goSpec } from "./index.js";
import { extractGoLocalTypes } from "./locals.js";
import { parseGoFields } from "./classes.js";
import { readGo } from "./antlr.js";
import { readGoTreeSitter } from "./tree-sitter.js";
import { ensureLanguagesLoaded } from "../../registry.js";

const lines = (src: string) => src.split("\n");
const classesOf = (src: string) => {
  const l = lines(src);
  return goSpec.extractClasses!(l, extractFunctionsWithSpec(l, goSpec));
};
const byName = <T extends { name: string }>(xs: T[]) => Object.fromEntries(xs.map((x) => [x.name, x]));

describe("Go methods belong to their receiver type", () => {
  const src = `
package svc

type PgRepo struct {
	db *sql.DB
}

func (r *PgRepo) Load(id int) (*Player, error) { return nil, nil }
func (r PgRepo) Name() string { return "pg" }

func (c *Cache) Load(id int) error { return nil }

func NewPgRepo() *PgRepo { return &PgRepo{} }
`;

  it("attaches pointer and value receivers to the struct, and others to a stub", () => {
    const classes = byName(classesOf(src));
    expect(classes["PgRepo"]!.methods.map((m) => m.name)).toEqual(["Load", "Name"]);
    expect(classes["PgRepo"]!.properties.map((p) => p.name)).toEqual(["db"]);
    // `Cache` is declared in another file of the package: a stub with this file's method.
    expect(classes["Cache"]).toMatchObject({ properties: [], line: 11, endLine: 11 });
    expect(classes["Cache"]!.methods.map((m) => m.name)).toEqual(["Load"]);
  });

  it("keeps two types' same-named methods apart and out of the top-level functions", () => {
    const a = extractWithRegex(src, "svc/pg.go", "go");
    expect(a.functions.map((f) => f.name)).toEqual(["NewPgRepo"]);
    const symbols = a.classes.flatMap((c) => c.methods.map((m) => `${c.name}.${m.name}`));
    expect(symbols).toEqual(["PgRepo.Load", "PgRepo.Name", "Cache.Load"]);
  });

  it("types the receiver variable as a local of its method", () => {
    const classes = byName(classesOf(`
type Svc struct{ repo Repo }

func (s *Svc) Run(id int) {
	s.validate(id)
	s.repo.Find(id)
}

func (Svc) Anonymous() {}
`));
    const run = classes["Svc"]!.methods[0]!;
    expect(run.localTypes).toEqual([{ name: "s", type: "Svc" }]);
    expect(run.calls.map((c) => c.name)).toEqual(["s.validate", "repo.Find"]);
    expect(classes["Svc"]!.methods[1]!.localTypes).toBeUndefined();
  });

  it("does not type a receiver that a local of the same name shadows", () => {
    const classes = byName(classesOf(`
func (s *Svc) Run() {
	if s := other(); s != nil {
		s.Do()
	}
}
`));
    expect(classes["Svc"]!.methods[0]!.localTypes).toBeUndefined();
  });

  it("keeps one call row per declaration a shadowed parameter's name sees", () => {
    const a = extractWithRegex(`
package league

type Club struct{}

func (c *Club) Sign() {}

type Rival struct{}

func (r *Rival) Sign() {}

func loadRival() *Rival { return &Rival{} }

func Inner(club *Club, open bool) {
	if open {
		club := loadRival()
		club.Sign()
	}
	club.Sign()
}

func Unknown(club *Club, open bool) {
	if open {
		club := other.Load()
		club.Sign()
	}
}
`, "league.go", "go");
    const sign = (fn: string) => a.functions.find((f) => f.name === fn)!.calls.filter((c) => c.name === "club.Sign")
      .map((c) => [c.line, c.receiverType ?? null, c.boundLocally ?? false]);
    // The shadowing block's own call takes the initializer's result; the call after it takes the parameter's type.
    expect(sign("Inner")).toEqual([[17, "*Rival", false], [19, "*Club", false]]);
    // A shadowing declaration that states no type hides the parameter's: the call is marked, never typed `*Club`.
    expect(sign("Unknown")).toEqual([[25, null, true]]);
  });

  it("types a body-only local per block when sibling blocks declare it with different types", () => {
    const a = extractWithRegex(`
package league

type Club struct{}

func (c *Club) Save() {}

type Player struct{}

func (p *Player) Save() {}

func NewClub() *Club     { return &Club{} }
func NewPlayer() *Player { return &Player{} }

func Run(a, b bool) {
	if a {
		s := NewClub()
		s.Save()
	}
	if b {
		s := NewPlayer()
		s.Save()
	}
	if a {
		s := other.Load()
		s.Save()
	}
}

func Same(a bool) {
	if a {
		s := NewClub()
		s.Save()
	}
	s := NewClub()
	s.Save()
}
`, "league.go", "go");
    const save = (fn: string) => a.functions.find((f) => f.name === fn)!.calls.filter((c) => c.name === "s.Save")
      .map((c) => [c.line, c.receiverType ?? null, c.boundLocally ?? false]);
    // Each block's call takes the type its own declaration states; a block stating none stays as it was.
    expect(save("Run")).toEqual([[18, "*Club", false], [22, "*Player", false], [26, null, false]]);
    // One type everywhere: the function-wide local types it, nothing is added per call.
    expect(save("Same")).toEqual([[33, null, false]]);
  });

  it("reads generic receivers and generic functions", () => {
    const a = extractWithRegex(`
type Stack[T any] struct {
	items []T
}

func (s *Stack[T]) Push(v T) { s.items = append(s.items, v) }

func Map[T, U any](xs []T, f func(T) U) []U {
	return nil
}
`, "s.go", "go");
    expect(a.classes.map((c) => [c.name, c.methods.map((m) => m.name)])).toEqual([["Stack", ["Push"]]]);
    expect(a.functions.map((f) => f.name)).toEqual(["Map"]);
    expect(a.functions[0]!.params.map((p) => p.name)).toEqual(["xs", "f"]);
  });
});

describe("Go interfaces", () => {
  it("are structural interfaces with their method specs as methods", () => {
    const classes = byName(classesOf(`
type PlayerRepo interface {
	// Load one player.
	Load(id int) (*Player, error)
	Save(
		ctx context.Context,
		u *Player,
	) error
}

type Closer interface{ Close() error }
`));
    const repo = classes["PlayerRepo"]!;
    expect(repo).toMatchObject({ kind: "interface", structural: true });
    expect(repo.methods.map((m) => [m.name, m.line, m.endLine, m.returnType])).toEqual([
      ["Load", 4, 4, "Player"],
      ["Save", 5, 8, "error"],
    ]);
    expect(repo.methods[1]!.params.map((p) => `${p.name}:${p.type}`)).toEqual(["ctx:context.Context", "u:Player"]);
    expect(repo.methods.every((m) => m.calls.length === 0)).toBe(true);
    expect(classes["Closer"]).toMatchObject({ kind: "interface", structural: true });
    expect(classes["Closer"]!.methods.map((m) => m.name)).toEqual(["Close"]);
  });

  it("names the interfaces it embeds, and is no structural interface with a type-set term", () => {
    const classes = byName(classesOf(`
type ReadSaver interface {
	io.Reader
	Save(u *Player) error
}

type Number interface {
	~int | ~float64
}
`));
    expect(classes["ReadSaver"]).toMatchObject({ kind: "interface", structural: true, embeds: ["Reader"] });
    expect(classes["ReadSaver"]!.methods.map((m) => m.name)).toEqual(["Save"]);
    expect(classes["Number"]!.structural).toBeUndefined();
  });

  it("reads declarations inside a `type ( … )` group", () => {
    const classes = classesOf(`
type (
	Finder interface {
		Find(id int) error
	}
	PgFinder struct {
		db string
	}
	Handler func(int)
)
`);
    expect(classes.map((c) => [c.name, c.kind ?? "class"])).toEqual([["Finder", "interface"], ["PgFinder", "class"], ["Handler", "type"]]);
    expect(classes[1]!.properties.map((p) => p.name)).toEqual(["db"]);
  });
});

describe("Go struct fields", () => {
  it("covers embedded fields, grouped names, trailing comments and one-line bodies", () => {
    const classes = byName(classesOf(`
type PlayerService struct {
	PlayerRepo
	*Base
	log.Logger
	repo  PlayerRepo // injected
	conc  *PgRepo \`inject:""\`
	a, b  *PgRepo
	url   string \`doc:"http://x"\` // the // in the tag stays
}

type Pair struct{ a int; b *PgRepo }
`));
    const props = classes["PlayerService"]!.properties;
    expect(props.map((p) => `${p.name}:${p.type}`)).toEqual([
      "PlayerRepo:PlayerRepo", "Base:*Base", "Logger:log.Logger",
      "repo:PlayerRepo", "conc:*PgRepo", "a:*PgRepo", "b:*PgRepo", "url:string",
    ]);
    expect(props[0]!.markers).toEqual(["embedded"]);
    expect(props[3]!.decorators).toBeUndefined();
    expect(props[4]!.decorators).toEqual(['inject:""']);
    expect(props[7]!.decorators).toEqual(['doc:"http://x"']);
    expect(classes["Pair"]!.properties.map((p) => `${p.name}:${p.type}`)).toEqual(["a:int", "b:*PgRepo"]);
  });

  it("skips func-typed and inline-struct fields and blank names", () => {
    expect(parseGoFields("OnChange func(Part)")).toEqual([]);
    expect(parseGoFields("Inner struct { X int }")).toEqual([]);
    expect(parseGoFields("_ struct{}")).toEqual([]);
    expect(parseGoFields("Raw interface{}")[0]!.type).toBe("interface{}");
  });
});

describe("Go parameters", () => {
  it("gives every name of a group the type written after it", () => {
    const fns = extractFunctionsWithSpec(lines(`func Copy(dst, src *Buffer, n int) {}`), goSpec);
    goSpec.extractClasses!(lines(`func Copy(dst, src *Buffer, n int) {}`), fns);
    expect(fns[0]!.params.map((p) => `${p.name}:${p.type}`)).toEqual(["dst:Buffer", "src:Buffer", "n:int"]);
  });

  it("leaves anonymous parameter lists anonymous", () => {
    const src = lines(`func handler(int, string) error { return nil }`);
    const fns = extractFunctionsWithSpec(src, goSpec);
    goSpec.extractClasses!(src, fns);
    expect(fns[0]!.params.map((p) => `${p.name}:${p.type}`)).toEqual(["_:int", "_:string"]);
  });
});

describe("Go typed locals", () => {
  const locals = (body: string, ctors?: Map<string, string[]>) => extractGoLocalTypes(lines(body), [], ctors);

  it("reads composite literals, new(), and declared var types", () => {
    expect(locals(`
	a := &PgRepo{dsn: d}
	b := PgRepo{}
	c := new(MemRepo)
	var d PlayerRepo = &PgRepo{}
	var e *PgRepo
	var f = repo.Store{}
`)).toEqual([
      { name: "a", type: "*PgRepo" },
      { name: "b", type: "PgRepo" },
      { name: "c", type: "*MemRepo" },
      { name: "d", type: "PlayerRepo" },
      { name: "e", type: "*PgRepo" },
      { name: "f", type: "repo.Store" },
    ]);
  });

  it("types a local from a same-file constructor's result at its position", () => {
    const ctors = new Map([["NewRepo", ["*PgRepo", "error"]], ["NewSvc", ["*Svc"]]]);
    expect(locals(`
	r, err := NewRepo(cfg)
	s := NewSvc()
	t := NewSvc().With(x)
	u := other.NewSvc()
`, ctors)).toEqual([
      { name: "r", type: "*PgRepo" },
      { name: "err", type: "error" },
      { name: "s", type: "*Svc" },
      // A chain of calls: core follows each hop's declared return.
      { name: "t", type: "", from: "NewSvc().With()" },
      // Another package's function: core types it by its declared result.
      { name: "u", type: "", from: "other.NewSvc()" },
    ]);
  });

  it("hands a call it cannot type to core as the local's initializer — the first result only", () => {
    expect(locals(`	a := NewConcRepo()`)).toEqual([{ name: "a", type: "", from: "NewConcRepo()" }]);
    expect(locals(`	u, err := repo.Find(id)
	n := len(xs)
	c := svc.Open().Conn()`)).toEqual([
      { name: "u", type: "", from: "repo.Find()" },
      { name: "c", type: "", from: "svc.Open().Conn()" },
    ]);
  });

  it("drops a name declared again with another or an unknown type", () => {
    expect(locals(`
	m := &MemRepo{}
	if m := pick(); m != nil {
		m.Find(1)
	}
	x := &PgRepo{}
	for _, x := range xs {
	}
	k := []PgRepo{}
	y := map[string]int{}
`)).toEqual([]);
  });

  it("does not let a local of another type override a parameter of the same name", () => {
    expect(extractGoLocalTypes(lines(`	repo := &MemRepo{}`), [{ name: "repo", type: "PlayerRepo", defaultValue: null }])).toEqual([]);
    expect(extractGoLocalTypes(lines(`	repo := &MemRepo{}`), [{ name: "repo", type: "MemRepo", defaultValue: null }]))
      .toEqual([{ name: "repo", type: "*MemRepo" }]);
  });

  it("reaches locals of a one-line body through the spec", () => {
    const a = extractWithRegex(`
func NewPg() *PgRepo { return &PgRepo{} }
func Use() { r := NewPg(); r.Find(1) }
`, "u.go", "go");
    expect(a.functions[1]!.localTypes).toEqual([{ name: "r", type: "*PgRepo" }]);
  });

  it("types a field copy by the field only while the local is never written again", () => {
    expect(extractGoLocalTypes(lines(`	r := s.repo\n	return r.Save()`), [])).toEqual([{ name: "r", type: "", from: "s.repo", member: true }]);
    // Written again (`r = pb.NewClubClient(c)`): the plain alias stays for the passes that follow a field's client.
    expect(extractGoLocalTypes(lines(`	r := s.repo\n	if bad {\n		r = pb.NewClubClient(c)\n	}\n	return r.Save()`), []))
      .toEqual([{ name: "r", type: "", from: "s.repo" }]);
  });
});

describe("Go embedded fields downstream", () => {
  it("never become entity columns", () => {
    const a = extractWithRegex(`
package models

type Player struct {
	gorm.Model
	Name  string \`gorm:"size:255"\`
	Email string
}
`, "models/player.go", "go");
    const player = a.classes.find((c) => c.name === "Player")!;
    expect(player.markers).toContain("entity");
    expect(player.properties.map((p) => p.name)).toEqual(["Name", "Email"]);
  });

  it("an xorm-tagged struct naming its table is an entity; a tagged struct without one is not", () => {
    const a = extractWithRegex(`
package models

type Task struct {
	ID    int64  \`xorm:"bigint autoincr not null unique pk" json:"id"\`
	Title string \`xorm:"TEXT not null" json:"title"\`
}

// TableName returns the table name for tasks
func (*Task) TableName() string {
	return "tasks"
}

type TaskPatch struct {
	Title string \`xorm:"TEXT" json:"title"\`
}
`, "pkg/models/tasks.go", "go");
    const task = a.classes.find((c) => c.name === "Task")!;
    expect(task.markers).toEqual(["entity", "xorm"]);
    expect(task.tableName).toBe("tasks");
    expect(a.classes.find((c) => c.name === "TaskPatch")?.markers ?? []).not.toContain("entity");
  });

  it("a migration step's copy of a table naming it is not an entity", () => {
    const a = extractWithRegex(`
package migration

type tasks20190324205606 struct {
	ID int64 \`xorm:"bigint autoincr not null unique pk"\`
}

func (tasks20190324205606) TableName() string {
	return "tasks"
}
`, "pkg/migration/20190324205606.go", "go");
    expect(a.classes.find((c) => c.name === "tasks20190324205606")?.markers ?? []).not.toContain("entity");
  });

  it("are left out of a request schema unless a json name makes them a field", async () => {
    const { goRequestSchema } = await import("./request-schema.js");
    const [base] = parseGoFields("Base");
    const [named] = parseGoFields('Base `json:"base"`');
    expect(goRequestSchema.isSerialized(base!)).toBe(false);
    expect(goRequestSchema.isSerialized(named!)).toBe(true);
    expect(goRequestSchema.serializedName(named!)).toBe("base");
  });
});

describe("struct tags containing semicolons", () => {
  it("keeps a GORM tag whole instead of cutting the member at its first `;`", async () => {
    const { extractGoClasses } = await import("./classes.js");
    const lines = [
      "type Photo struct {",
      "\tCamera *Camera `gorm:\"association_autoupdate:false;association_autocreate:false\" json:\"Camera\"`",
      "\tAlbums []Album `json:\"Albums\"`",
      "}",
    ];
    const [photo] = extractGoClasses(lines, [], (t: string) => ({ name: t.trim(), type: null, defaultValue: null }));
    expect(photo!.properties.map((p) => [p.name, p.type])).toEqual([["Camera", "*Camera"], ["Albums", "[]Album"]]);
  });
});

describe("Go //line directives in generated code", () => {
  it("keeps the physical line of a function and its calls", () => {
    const src = [
      "package gen",
      "",
      "//line parser.y:10",
      "func Parse() int {",
      "//line parser.y:42",
      "\treturn helper()",
      "}",
      "",
      "/*line parser.y:90:3*/",
      "func helper() int { return 1 }",
    ].join("\n");
    const a = extractWithRegex(src, "gen/parser.go", "go");
    expect(a.functions.map((f) => [f.name, f.line, f.endLine])).toEqual([["Parse", 4, 7], ["helper", 10, 10]]);
    expect(a.functions[0]!.calls.map((c) => [c.name, c.line])).toEqual([["helper", 6]]);
  });
});

describe("free functions between the methods of a type declared in another file", () => {
  const src = `package league

func (c *Club) Rename(n string) { c.Name = n }

func Score(p *Club) { p.Name = "x" }

func Fresh() *Club { return &Club{} }

func (c *Club) Total() int { return 0 }
`;
  beforeAll(async () => {
    await ensureLanguagesLoaded(["go"]);
  });

  for (const [label, read] of [["tree-sitter", readGoTreeSitter], ["ANTLR", readGo], ["patterns only", null]] as const) {
    it(`${label}: the stub holds its methods, and the free functions stay free`, () => {
      const a = extractWithRegex(src, "league/ops.go", "go", undefined, read ? read(src) : undefined);
      expect(a.classes.map((c) => [c.name, c.methods.map((m) => m.name)])).toEqual([["Club", ["Rename", "Total"]]]);
      expect(a.functions.map((f) => f.name).filter((n) => n === "Score" || n === "Fresh")).toEqual(["Score", "Fresh"]);
    });
  }
});
