import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { FileAnalysis, ProjectAnalysis } from "../types/analysis.js";

/**
 * A builder chain with a comment between its links, after a link, and inside an argument list reaches what the
 * uncommented chain reaches, in every language a comment is written between links in. `Stadium` declares the same
 * members (the namesake): no call may reach it, so a link found by name alone does not pass.
 */

/** The chain's lines after its receiver, plain and with comments whose text holds a quote, a bracket and a dot. */
function chains(line: string, dot = "."): Record<string, string[]> {
  const paint = `${dot}paint("red")`;
  const wheels = `${dot}wheels(4)`;
  const build = `${dot}build()`;
  return {
    plain: [paint, wheels, build],
    between: [paint, `${line} two-tone, isn't it (yes`, wheels, build],
    trailing: [`${paint} ${line} don't.stop(`, `${wheels} ${line} four`, build],
    inArguments: [`${dot}paint(`, `  ${line} it's) the colour`, `  "red")`, wheels, build],
    beforeFirst: [`${line} start`, paint, wheels, build],
    // Text in a string is no comment.
    inString: [`${dot}paint("https://league.example/#red /* no */")`, wheels, build],
    ...(line === "//" ? { block: [paint, `/* two-tone. isn't (`, ` * more */`, `${wheels}/* four */${build}`] } : {}),
  };
}

const each = (cases: Record<string, string[]>, write: (name: string, chain: string) => string): string =>
  Object.entries(cases).map(([name, lines]) => write(name, lines.map((l) => `\n      ${l}`).join(""))).join("\n");

/** `file` written for the builder and for its namesake. */
function pair(file: (builder: string) => string, write: (builder: string, product: string) => string): Record<string, string> {
  return { [file("Garage")]: write("Garage", "Car"), [file("Stadium")]: write("Stadium", "Stand") };
}

interface Case { language: string; files: Record<string, string>; callers: string[]; expected: string[] }

const CASES: Case[] = [];
function add(language: string, files: Record<string, string>, line: string, expected: string[]): void {
  CASES.push({ language, files, callers: Object.keys(chains(line)), expected });
}
const MEMBERS = ["build", "drive", "paint", "wheels"];

add("TypeScript", {
  ...pair((b) => `${b.toLowerCase()}.ts`, (b, p) => `export class ${p} { drive(): void {} }\nexport class ${b} {\n  paint(c: string): ${b} { return this; }\n  wheels(n: number): ${b} { return this; }\n  build(): ${p} { return new ${p}(); }\n}\n`),
  "use.ts": `import { Garage } from "./garage";\n${each(chains("//"), (n, c) => `export function ${n}(g: Garage) {\n  const car = g${c};\n  car.drive();\n}`)}\n`,
}, "//", MEMBERS);

add("JavaScript", {
  ...pair((b) => `${b.toLowerCase()}.js`, (b, p) => `export class ${p} { drive() {} }\nexport class ${b} {\n  paint(c) { return this; }\n  wheels(n) { return this; }\n  build() { return new ${p}(); }\n}\n`),
  "use.js": `import { Garage } from "./garage.js";\n${each(chains("//"), (n, c) => `export function ${n}() {\n  const car = new Garage()${c};\n  car.drive();\n}`)}\n`,
}, "//", ["Garage", ...MEMBERS]);

add("Java", {
  ...pair((b) => `league/${b}.java`, (b, p) => `package league;\nclass ${p} {\n  void drive() {}\n}\npublic class ${b} {\n  ${b} paint(String c) { return this; }\n  ${b} wheels(int n) { return this; }\n  ${p} build() { return new ${p}(); }\n}\n`),
  "league/Use.java": `package league;\nclass Use {\n${each(chains("//"), (n, c) => `  void ${n}(Garage g) {\n    var car = g${c};\n    car.drive();\n  }`)}\n}\n`,
}, "//", MEMBERS);

add("C#", {
  ...pair((b) => `${b}.cs`, (b, p) => `namespace League;\npublic class ${p} {\n  public void drive() {}\n}\npublic class ${b} {\n  public ${b} paint(string c) { return this; }\n  public ${b} wheels(int n) { return this; }\n  public ${p} build() { return new ${p}(); }\n}\n`),
  "Use.cs": `namespace League;\npublic class Use {\n${each(chains("//"), (n, c) => `  void ${n}(Garage g) {\n    var car = g${c};\n    car.drive();\n  }`)}\n}\n`,
}, "//", MEMBERS);

add("Kotlin", {
  ...pair((b) => `league/${b}.kt`, (b, p) => `package league\nclass ${p} {\n  fun drive() {}\n}\nclass ${b} {\n  fun paint(c: String): ${b} { return this }\n  fun wheels(n: Int): ${b} { return this }\n  fun build(): ${p} { return ${p}() }\n}\n`),
  "league/Use.kt": `package league\nclass Use {\n${each(chains("//"), (n, c) => `  fun ${n}(g: Garage) {\n    val car = g${c}\n    car.drive()\n  }`)}\n}\n`,
}, "//", MEMBERS);

for (const line of ["//", "#"]) {
  add(`PHP with ${line}`, {
    ...pair((b) => `${b}.php`, (b, p) => `<?php\nnamespace League;\nclass ${p} {\n  public function drive(): void {}\n}\nclass ${b} {\n  public function paint(string $c): ${b} { return $this; }\n  public function wheels(int $n): ${b} { return $this; }\n  public function build(): ${p} { return new ${p}(); }\n}\n`),
    "Use.php": `<?php\nnamespace League;\nclass UseIt {\n${each(chains(line, "->"), (n, c) => `  public function ${n}(Garage $g) {\n    $car = $g${c};\n    $car->drive();\n  }`)}\n}\n`,
  }, line, MEMBERS);
}

add("Python", {
  ...pair((b) => `${b.toLowerCase()}.py`, (b, p) => `class ${p}:\n    def drive(self) -> None:\n        pass\n\n\nclass ${b}:\n    def paint(self, c: str) -> "${b}":\n        return self\n\n    def wheels(self, n: int) -> "${b}":\n        return self\n\n    def build(self) -> ${p}:\n        return ${p}()\n`),
  "use.py": `from garage import Garage\n\n\n${each(chains("#"), (n, c) => `def ${n}(g: Garage):\n    return (\n      g${c}\n    )\n\n`)}\n`,
}, "#", ["build", "paint", "wheels"]);

add("Dart", {
  "pubspec.yaml": "name: league\n",
  ...pair((b) => `lib/${b.toLowerCase()}.dart`, (b, p) => `class ${p} {\n  void drive() {}\n}\nclass ${b} {\n  ${b} paint(String c) { return this; }\n  ${b} wheels(int n) { return this; }\n  ${p} build() { return ${p}(); }\n}\n`),
  "lib/use.dart": `import 'garage.dart';\n${each(chains("//"), (n, c) => `void ${n}(Garage g) {\n  g${c};\n}`)}\n`,
}, "//", ["build", "paint", "wheels"]);

// Pascal writes its block comments in braces and in `(* *)`.
const PASCAL_NOTES: Record<string, string> = {
  plain: "g.paint('red').wheels(4).build();",
  between: "g\n    // two-tone, isn't it (yes\n    .paint('red')\n    { four. (one each }\n    .wheels(4).build();",
  trailing: "g (* the first *) .paint('red') { red } .wheels(4) // four\n    .build();",
  inString: "g.paint('{red} // (* no *)').wheels(4).build();",
};
CASES.push({
  language: "Pascal", callers: Object.keys(PASCAL_NOTES), expected: ["build", "paint", "wheels"],
  files: {
    ...pair((b) => `${b}s.pas`, (b, p) => `unit ${b}s;\ninterface\ntype\n  T${p} = class\n  end;\n  T${b} = class\n  public\n    function paint(c: string): T${b};\n    function wheels(n: Integer): T${b};\n    function build: T${p};\n  end;\nimplementation\nfunction T${b}.paint(c: string): T${b};\nbegin\n  Result := Self;\nend;\nfunction T${b}.wheels(n: Integer): T${b};\nbegin\n  Result := Self;\nend;\nfunction T${b}.build: T${p};\nbegin\n  Result := nil;\nend;\nend.\n`),
    "UseGarage.pas": `unit UseGarage;\ninterface\nuses Garages;\nimplementation\n${Object.entries(PASCAL_NOTES).map(([n, c]) => `procedure ${n}(g: TGarage);\nbegin\n  ${c}\nend;\n`).join("")}end.\n`,
  },
});

describe.each(CASES)("a comment inside a method chain — $language", ({ files, callers, expected }) => {
  let dir: string;
  let project: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "chain-comments-"));
    for (const [name, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, "src", name)), { recursive: true });
      await writeFile(join(dir, "src", name), text);
    }
    await analyze({ projectRoot: join(dir, "src"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    project = await loadReportSummary(join(dir, "out"));
  }, 60_000);
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("links every call of the chain to the receiver's class, as the uncommented chain does", () => {
    const reached = (caller: string) => project.symbolLinks!
      .filter((l) => l.sourceSymbol.split(".").pop() === caller)
      .map((l) => `${l.targetSymbol.split(".").pop()}${/stadium/i.test(l.targetFile) ? " of the namesake" : ""}`).sort();
    expect(Object.fromEntries(callers.map((c) => [c, reached(c)]))).toEqual(Object.fromEntries(callers.map((c) => [c, [...expected].sort()])));
  });
});

/**
 * Chains whose other facts are read off the receiver's text: data access and writes, the lambda parameter an operator
 * hands on, the functions a lambda holds, the kind of a chain argument, the callee a request value reaches. `~` ends a
 * line a comment may follow; it keeps every line and column, so the two readings must be equal as a whole.
 */
const FACTS: Record<string, { text: string; holds: string[] }> = {
  ts: {
    text: `import { Kysely } from "kysely";
export class ClubRepo {
  constructor(private db: Kysely<DB>) {}
  clubs() {
    return this.db~
      .selectFrom("clubs")~
      .selectAll()~
      .execute();
  }
}
export async function relay(req, res) {
  res~
    .status(200)~
    .send(req.query.name);
  store~
    .dispatch({ type: "clubs/load" });
}
`,
    holds: [`"entity":"clubs"`, `"kind":"dispatch"`],
  },
  py: {
    text: `from flask import request


def clubs(session, notify):
    found = (
        session.query(Club)~
        .filter(Club.active)~
        .all()
    )
    (
        db.session~
        .query(Club)~
        .delete()
    )
    (
        db.session~
        .execute("select " + request.args["q"])
    )
    (
        notify.on("kickoff")~
        .register(clubs)
    )
    return found


def players(session):
    return (
        session~
        .query(Player)~
        .filter(Player.fit)~
        .all()
    )
`,
    holds: [`"entity":"Club"`, `"entity":"Player"`, `"kind":"db-write"`],
  },
  php: {
    text: `<?php
class ClubController {
  public function store(Request $request) {
    $found = $this->db~
      ->select('name')~
      ->from('clubs');
    $this->db~
      ->where('active', true)~
      ->update('clubs', $request->all());
    return $found;
  }
}
`,
    holds: [`"entity":"clubs"`, `"kind":"db-write"`],
  },
  java: {
    text: `package league;
import java.util.List;
class ClubService {
  private List<Club> clubs;
  void promoteAll() {
    clubs.stream()~
      .filter(club -> club.active())~
      .forEach(club -> club.promote());
    record(clubs~
      .size());
    repo~
      .save(clubs);
    queue.onKickoff(() -> Scores~
      .publish());
  }
}
class Club { boolean active() { return true; } void promote() {} }
`,
    holds: [`"receiverType":"Club"`, `"kind":"db-write"`],
  },
  kt: {
    text: `package league
class ClubService(private val clubs: List<Club>) {
  fun promoteAll() {
    clubs~
      .filter { club -> club.active() }~
      .forEach { club -> club.promote() }
    queue.onKickoff { Scores~
      .publish() }
  }
}
class Club { fun active() = true
  fun promote() {} }
`,
    holds: [`"fn":"Scores.publish"`],
  },
  cs: {
    text: `namespace League;
public class ClubService {
  private readonly List<Club> clubs;
  public void PromoteAll() {
    clubs~
      .Where(c => c.Active())~
      .ToList()~
      .ForEach(c => c.Promote());
    Record(clubs~
      .Count());
  }
}
public class Club { public bool Active() { return true; } public void Promote() {} }
`,
    holds: [`"argKinds":[".clubs.Count()"]`],
  },
};

describe("a comment inside a chain leaves the file's other facts as they are", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "fact-comments-"));
    for (const [ext, { text }] of Object.entries(FACTS)) {
      for (const [side, note] of [["plain", ""], ["noted", ext === "py" ? "  # isn't (the, one." : " // isn't (the, one."]] as const) {
        await mkdir(join(dir, "src", side), { recursive: true });
        await writeFile(join(dir, "src", side, `Use.${ext}`), text.replace(/~/g, note));
      }
    }
    await analyze({ projectRoot: join(dir, "src"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
  }, 60_000);
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it.each(Object.keys(FACTS))(".%s", async (ext) => {
    const read = async (side: string) => {
      const file = JSON.parse(await readFile(join(dir, "out", side, `Use.${ext}.json`), "utf8")) as FileAnalysis;
      // What measures the text itself; a source's name keeps its line breaks.
      const { filePath: _f, contentHash: _h, hash: _hash, ...facts } = file as FileAnalysis & { contentHash?: string; hash?: string };
      return JSON.parse(JSON.stringify(facts, (key, value) => (key === "choice" ? undefined : value)).replaceAll(`${side}/`, "")) as unknown;
    };
    const plain = await read("plain");
    for (const fact of FACTS[ext]!.holds) expect(JSON.stringify(plain)).toContain(fact);
    expect(await read("noted")).toEqual(plain);
  });
});

describe("a type written in a comment inside a PHP chain", () => {
  it("makes no link to that type, and leaves the query on the model the chain starts from (real-repo FP)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "comment-type-"));
    try {
      const files: Record<string, string> = {
        "app/Models/Club.php": "<?php\nnamespace App\\Models;\nuse Illuminate\\Database\\Eloquent\\Model;\nclass Club extends Model {}\n",
        "app/Models/Player.php": "<?php\nnamespace App\\Models;\nuse Illuminate\\Database\\Eloquent\\Model;\nclass Player extends Model {}\n",
        "app/Queries/ClubQuery.php": `<?php
namespace App\\Queries;
use App\\Models\\Club;
use App\\Models\\Player;
class ClubQuery {
  public function withFitPlayers() {
    return Club::query()
      ->whereHas('players', function (Builder $q) {
        /** @var Builder<Player> $q */
        $q->fit();
      })
      ->orderBy('name')
      ->get(['id', 'name']);
  }
}
`,
      };
      for (const [name, text] of Object.entries(files)) {
        await mkdir(dirname(join(dir, "src", name)), { recursive: true });
        await writeFile(join(dir, "src", name), text);
      }
      await analyze({ projectRoot: join(dir, "src"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
      const project = await loadReportSummary(join(dir, "out"));
      expect(project.symbolLinks!.filter((l) => l.targetFile.endsWith("Player.php"))).toEqual([]);
      const entities = project.dataAccessGraph!.edges.filter((e) => e.source.endsWith("ClubQuery.php")).map((e) => e.target);
      expect(entities).toEqual(["entity::Club::Club"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

/** The links of one project, as `caller > target confidence`. */
async function linksOf(files: Record<string, string>): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "comment-links-"));
  try {
    for (const [name, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, "src", name)), { recursive: true });
      await writeFile(join(dir, "src", name), text);
    }
    await analyze({ projectRoot: join(dir, "src"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    return (await loadReportSummary(join(dir, "out"))).symbolLinks!
      .map((l) => `${l.sourceSymbol} > ${l.targetSymbol} ${l.targetLine} ${l.confidence}`).sort();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("a long comment in a short chain argument", () => {
  const note = `// the first choice of the board for this season, ${"agreed with the sponsors and the supporters trust, ".repeat(4)}then confirmed`;
  const java = (c: string) => ({
    "league/Car.java": "package league;\npublic class Car {\n  public int wheels() { return 4; }\n  public Car tuned() { return this; }\n}\n",
    "league/Garage.java": `package league;\npublic class Garage {\n  void park(int n) {}\n  void park(String s) {}\n  void run(Car car) {\n    park(car.tuned()${c}\n      .tuned().wheels());\n  }\n}\n`,
  });
  const cs = (c: string) => ({
    "Garage.cs": `namespace League;\npublic class Car {\n  public int Wheels() { return 4; }\n  public Car Tuned() { return this; }\n}\npublic class Garage {\n  void Park(int n) {}\n  void Park(string s) {}\n  void Run(Car car) {\n    Park(car.Tuned()${c}\n      .Tuned().Wheels());\n  }\n}\n`,
  });
  it.each([["Java", java, "Garage.park(int) 3 EXTRACTED"], ["C#", cs, "Garage.Park(int) 7 EXTRACTED"]] as const)("picks the overload the uncommented call picks — %s", async (_language, files, overload) => {
    const plain = await linksOf(files(""));
    expect(plain.join("\n")).toContain(overload);
    expect(await linksOf(files(` ${note}`))).toEqual(plain);
  }, 60_000);
});

describe("a documentation comment between the links of a Dart chain", () => {
  it("leaves the type the container is asked for", async () => {
    const files = (c: string) => ({
      "pubspec.yaml": "name: league\n",
      "lib/use.dart": `import 'package:get_it/get_it.dart';\nfinal getIt = GetIt.instance;\nabstract class Store { void save(); }\nclass ClubStore implements Store { void save() {} }\nclass Stadium { void save() {} }\nvoid setup() {\n  getIt${c}\n    .registerSingleton<Store>(ClubStore());\n}\nvoid use() {\n  getIt${c}\n    .get<Store>()${c}\n    .save();\n}\n`,
    });
    const targets = async (c: string) => (await linksOf(files(c))).map((l) => l.replace(/ \d+ /, " "));
    const plain = await targets("");
    expect(plain.join("\n")).toContain("use > ClubStore.save");
    expect(await targets("\n    // the club, isn't it")).toEqual(plain);
    expect(await targets("\n    /// the club, isn't it")).toEqual(plain);
  }, 60_000);
});
