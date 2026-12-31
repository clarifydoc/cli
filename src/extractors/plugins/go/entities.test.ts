import { describe, it, expect } from "vitest";
import { GoEntityExtractor } from "./entities.js";
import type { FileAnalysis } from "../../../types/analysis.js";

const entity = (name: string, orm: string, props: Array<[string, string]>): any => ({
  name, extends: null, implements: [], decorators: [], markers: ["entity", orm], methods: [], isExported: true, line: 1, endLine: 9,
  properties: props.map(([n, t]) => ({ name: n, type: t, visibility: "public", isStatic: false, isReadonly: false })),
});
const file = (filePath: string, classes: any[]): FileAnalysis => ({ filePath, language: "go", classes, functions: [], entityRelations: [] } as unknown as FileAnalysis);

describe("Go entity relations across files", () => {
  it("derives associations from fields typed as entities declared elsewhere", () => {
    const issue = file("models/issues/issue.go", [entity("Issue", "xorm", [["ID", "int64"], ["RepoID", "int64"], ["Repo", "*repo_model.Repository"], ["Labels", "[]*Label"], ["Title", "string"]])]);
    const repo = file("models/repo/repo.go", [entity("Repository", "xorm", [["ID", "int64"]])]);
    const label = file("models/issues/label.go", [entity("Label", "xorm", [["ID", "int64"]])]);
    new GoEntityExtractor().reconcileProject([issue, repo, label]);
    expect(issue.entityRelations).toEqual([
      { fromEntity: "Issue", fromField: "Repo", toEntity: "Repository", cardinality: "many-to-one", foreignKey: "RepoID", orm: "xorm", confidence: "INFERRED" },
      { fromEntity: "Issue", fromField: "Labels", toEntity: "Label", cardinality: "one-to-many", orm: "xorm", confidence: "INFERRED" },
    ]);
  });

  it("derives many-to-one relations from integer <X>ID columns with no typed field", () => {
    const comment = file("models/issues/comment.go", [entity("Comment", "xorm", [
      ["ID", "int64"], ["IssueID", "int64"], ["BaseRepoID", "int64"], ["RepoUnitID", "int64"], ["CommitID", "string"], ["PosterID", "int64"],
    ])]);
    const issue = file("models/issues/issue.go", [entity("Issue", "xorm", [["ID", "int64"]])]);
    const repo = file("models/repo/repo.go", [entity("Repository", "xorm", [["ID", "int64"]]), entity("RepoUnit", "xorm", [["ID", "int64"]])]);
    new GoEntityExtractor().reconcileProject([comment, issue, repo]);
    expect(comment.entityRelations!.map((r) => [r.fromField, r.toEntity])).toEqual([
      ["IssueID", "Issue"],
      ["BaseRepoID", "Repository"],
      ["RepoUnitID", "RepoUnit"],
    ]);
  });

  it("prefers the package's own entity, never the referencing entity itself", () => {
    const step = file("models/actions/task_step.go", [entity("ActionTaskStep", "xorm", [["TaskID", "int64"]])]);
    const task = file("models/actions/task.go", [entity("ActionTask", "xorm", [["ID", "int64"]])]);
    const adminTask = file("models/admin/task.go", [entity("Task", "xorm", [["ID", "int64"]])]);
    const pi = file("models/project/issue.go", [entity("ProjectIssue", "xorm", [["IssueID", "int64"]])]);
    const issue = file("models/issues/issue.go", [entity("Issue", "xorm", [["ID", "int64"]])]);
    const follow = file("models/player/follow.go", [entity("Follow", "xorm", [["PlayerID", "int64"], ["FollowID", "int64"]])]);
    const player = file("models/player/player.go", [entity("Player", "xorm", [["ID", "int64"]])]);
    const migration = file("models/migrations/v1.go", [{ ...entity("Player", "xorm", [["SourceID", "int64"]]), markers: [] }]);
    const auth = file("models/auth/source.go", [entity("Source", "xorm", [["ID", "int64"]])]);
    new GoEntityExtractor().reconcileProject([step, task, adminTask, pi, issue, follow, player, migration, auth]);
    expect(step.entityRelations!.map((r) => r.toEntity)).toEqual(["ActionTask"]);
    expect(pi.entityRelations!.map((r) => r.toEntity)).toEqual(["Issue"]);
    expect(follow.entityRelations!.map((r) => [r.fromField, r.toEntity])).toEqual([["PlayerID", "Player"]]);
    expect(migration.entityRelations).toEqual([]);
  });
});

describe("Go entities and what a struct's lines say", () => {
  const read = (source: string): string[] => {
    const analysis = file("club/models.go", []);
    const { entities } = new GoEntityExtractor().extract({ lines: source.split("\n"), analysis } as never);
    return entities.map((e) => `${e.name} ${e.line}-${e.endLine}: ${e.properties.map((p) => `${p.name} ${p.type}`).join(", ")}`);
  };
  const CAP = "\ntype Cap struct {\n\tgorm.Model\n\tPeak string\n}\n";

  it("takes no quote and no brace of a comment for code", () => {
    const glove = (comment: string) => read(`type Glove struct {\n\tgorm.Model\n\tSize string ${comment}\n\tGrip int\n}\n${CAP}`);
    for (const comment of ["// the keeper's size", "// one of {", "// or }", "/* a keeper's { */", "// `", "/* the\n\tkeeper's { */"]) {
      const rows = comment.includes("\n") ? 1 : 0;
      expect(glove(comment), comment).toEqual([`Glove 1-${5 + rows}: Size string, Grip int`, `Cap ${7 + rows}-${10 + rows}: Peak string`]);
    }
  });

  it("keeps what looks like a comment or a brace in a tag", () => {
    expect(read("type Kit struct { gorm.Model; Color string `gorm:\"default:'}'\"`; Link string `gorm:\"default:'https://kits'\"` }\n" + CAP)).toEqual(["Kit 1-1: Color string, Link string", "Cap 3-6: Peak string"]);
    expect(read("type Kit struct {\n\tColor string `gorm:\"column:shade;\n\t\tdefault:'}';\n\t\tcomment:the club's //\"`\n\tLink string }\n" + CAP)).toEqual(["Kit 1-5: Color string, Link string", "Cap 7-10: Peak string"]);
  });

  it("reads a schema whose methods stand on one line, and no column in a comment", () => {
    expect(read(`type Player struct {
	ent.Schema
}

func (Player) Fields() []ent.Field { return []ent.Field{field.String("name"), field.Int("caps")} }

type Club struct {
	ent.Schema
}

func (Club) Fields() []ent.Field {
	return []ent.Field{
		field.String("title"), // the club's {
		// field.String("motto"),
	}
}
func (Club) Hooks() []ent.Hook { return hook(field.String("no")) }
`)).toEqual(["Player 1-3: name String, caps Int", "Club 7-9: title String"]);
  });

  it("reads no column or edge that a string of a schema spells", () => {
    expect(read(`type Player struct {
	ent.Schema
}

func (Player) Fields() []ent.Field {
	return []ent.Field{
		field.String("name").Comment("not field.String("),
		field.Int("caps").Comment(\`field.String("ghost")
			field.String("phantom")\`),
	}
}
`)).toEqual(["Player 1-3: name String, caps Int"]);
  });

  it("reads each of the fields that share a line of a body", () => {
    expect(read("type Seat struct {\n\tgorm.Model\n\tRow int; Gate string `gorm:\"default:'a;b'\"`; Tier int\n}")).toEqual(["Seat 1-4: Row int, Gate string, Tier int"]);
  });

  it("reads every model that a function registers, and none that another call takes", () => {
    const types = ["Player", "Club", "Bench", "Seat"].map((name) => `type ${name} struct { ID int }\n`).join("");
    const names = (body: string) => read(types + body).map((e) => e.split(" ")[0]);
    expect(names("func init() {\n\torm.RegisterModel(new(Player))\n\torm.RegisterModelWithPrefix(\"a_\", new(Club),\n\t\t&Bench{})\n\tuse(new(Seat))\n}\n")).toEqual(["Player", "Club", "Bench"]);
    expect(names("var _ = kick(orm.RegisterModel(new(Player)), new(Seat))\n")).toEqual(["Player"]);
    expect(names("func init() {\n\tlog.Print(\"orm.RegisterModel(new(Seat))\", '\"', `RegisterModel(new(Bench))`)\n\torm.RegisterModel(new(Club))\n}\n")).toEqual(["Club"]);
  });
});
