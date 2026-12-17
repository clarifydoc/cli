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
`,
    holds: [`"entity":"Club"`, `"kind":"db-write"`],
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
