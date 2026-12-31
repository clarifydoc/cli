import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";

/** The word after `select` on every line that request input reaches. */
async function reached(language: string, rel: string, src: string): Promise<string[]> {
  const root = await mkdtemp(join(tmpdir(), "nested-taint-"));
  await mkdir(join(root, dirname(rel)), { recursive: true });
  await writeFile(join(root, rel), src);
  const result = await analyzeFile({
    file: { absolutePath: join(root, rel), relativePath: rel, language },
    frameworkIds: [],
    projectId: "root",
    outputOpts: { outputDir: await mkdtemp(join(tmpdir(), "nested-taint-out-")), pretty: false },
    verbose: false,
    projectRoot: root,
    tsconfigAliases: new Map(),
  } as never);
  const lines = src.split("\n");
  const found = (result!.analysis.securityIssues ?? []).filter((i) => i.message.startsWith("Request input"));
  return found.map((i) => /select (\w+)/.exec(lines[i.line - 1]!)?.[1] ?? `line ${i.line}`).sort();
}

describe("handler taint — a nested function's own parameter has the name of a value from the request", () => {
  const js = (body: string) => reached("javascript", "src/garage.js", `app.get("/kits", (req, res) => {\n  const kit = req.body.kit;\n${body}\n});\n`);

  it("is another value in JavaScript, as a name and in a pattern", async () => {
    expect(await js(`
  list.map((kit) => db.query("select name " + kit));
  list.map(kit => db.query("select single " + kit));
  list.map(({ kit }) => db.query("select field " + kit));
  list.map(({ bay: kit }) => db.query("select renamed " + kit));
  list.map(({ kit = "red" }) => db.query("select preset " + kit));
  list.map(function ([bay, kit]) { db.query("select item " + kit); });
  list.map((bay, ...kit) => db.query("select rest " + kit));
  function* wash(kit) { db.query("select generator " + kit); }
  load(kit).then((kit) => db.query("select loaded " + kit));
  Club.find(kit, (err, kit) => db.query("select callback " + kit));
  (function (kit) { db.query("select called " + kit); })(5);`)).toEqual([]);
  });

  it("is the outer value again behind the function, and in one that does not name it", async () => {
    expect(await js(`
  list.map((kit) => kit.name);
  db.query("select behind " + kit);
  list.map((bay) => db.query("select inside " + kit));
  list.map((bay = kit) => db.query("select preset " + kit));
  list.map(({ kit: bay }) => db.query("select key " + kit));`)).toEqual(["behind", "inside", "key", "preset"]);
  });

  it("is the outer value where the function is given that", async () => {
    expect(await js(`
  kit.split(",").forEach((kit) => db.query("select each " + kit));
  (function (kit) { db.query("select called " + kit); })(kit);
  list.reduce((kit, bay) => db.query("select first " + kit), kit);
  list.map((kit = kit) => db.query("select preset " + kit));`)).toEqual(["called", "each", "first", "preset"]);
  });

  it("does not hand out what the function gives its own parameter", async () => {
    expect(await reached("javascript", "src/garage.js", `app.get("/kits", (req, res) => {
  const kit = "red";
  list.map((kit) => { kit = req.body.kit; });
  db.query("select behind " + kit);
});
`)).toEqual([]);
  });

  it("keeps what a check has cleared to the name it checked", async () => {
    expect(await js(`
  if (!isValid(kit)) { return; }
  list.map((kit) => { kit = req.body.kit; db.query("select own " + kit); });
  db.query("select checked " + kit);`)).toEqual(["own"]);
  });

  it("in Python, unless the outer value is its default", async () => {
    expect(await reached("python", "app/views.py", `
@app.route("/kits")
def kits():
    kit = request.args["kit"]
    run(lambda kit: db.execute("select hidden " + kit))
    def wash(kit: str, bay=1):
        db.execute("select hidden " + kit)
    run(lambda kit=kit: db.execute("select preset " + kit))
    run(lambda bay: db.execute("select inside " + kit))
    map(lambda kit: db.execute("select mapped " + kit), kit)
    db.execute("select behind " + kit)
`)).toEqual(["behind", "inside", "mapped", "preset"]);
  });

  it("in Java", async () => {
    expect(await reached("java", "src/Garage.java", `
@RestController
public class Garage {
  @GetMapping("/kits")
  public void kits(@RequestParam String kit) {
    bays.run(new Washer() {
      public void wash(String kit) { jdbcTemplate.query("select hidden " + kit); }
      public void dry(String bay) { jdbcTemplate.query("select inside " + kit); }
    });
    bays.forEach(kit -> jdbcTemplate.query("select hidden " + kit));
    bays.forEach((bay, kit) -> jdbcTemplate.query("select hidden " + kit));
    bays.forEach((String kit) -> jdbcTemplate.query("select hidden " + kit));
    bays.forEach(bay -> jdbcTemplate.query("select lambda " + kit));
    jdbcTemplate.query("select behind " + kit);
  }
}
`)).toEqual(["behind", "inside", "lambda"]);
  });

  it("in Kotlin", async () => {
    expect(await reached("kotlin", "src/Garage.kt", `
@RestController
class Garage {
  @GetMapping("/kits")
  fun kits(@RequestParam kit: String) {
    bays.map { kit -> jdbcTemplate.query("select hidden $kit") }
    bays.map { (kit, bay) -> jdbcTemplate.query("select hidden $kit") }
    bays.map(fun(kit: String) { jdbcTemplate.query("select hidden $kit") })
    fun wash(kit: String) { jdbcTemplate.query("select hidden $kit") }
    kit?.let { kit -> jdbcTemplate.query("select each $kit") }
    bays.map { bay -> jdbcTemplate.query("select inside $kit") }
    jdbcTemplate.query("select behind $kit")
  }
}
`)).toEqual(["behind", "each", "inside"]);
  });

  it("in C#", async () => {
    expect(await reached("csharp", "src/GarageController.cs", `
public class GarageController : Controller {
  [HttpGet("kits")]
  public void Kits([FromQuery] string kit) {
    bays.Select(kit => db.Execute("select hidden " + kit));
    bays.Select((kit, i) => db.Execute("select hidden " + kit));
    bays.Select((string kit) => db.Execute("select hidden " + kit));
    bays.Each(delegate (string kit) { db.Execute("select hidden " + kit); });
    void Wash(string kit) { db.Execute("select hidden " + kit); }
    kit.Split(',').Select(kit => db.Execute("select each " + kit));
    bays.Select(bay => db.Execute("select inside " + kit));
    void Dry(string bay) { db.Execute("select local " + kit); }
    db.Execute("select behind " + kit);
  }
}
`)).toEqual(["behind", "each", "inside", "local"]);
  });

  it("in PHP", async () => {
    expect(await reached("php", "garage.php", `<?php
$kit = $_GET['kit'];
array_map(function ($kit) { $db->query("select hidden $kit"); }, $bays);
array_map(fn(string $kit) => $db->query("select hidden $kit"), $bays);
class Bay { function dry(string ...$kit) { $db->query("select hidden $kit"); } }
array_map(function ($bay) use ($kit) { $db->query("select inside $kit"); }, $bays);
array_map(fn($bay) => $db->query("select arrow $kit"), $bays);
array_map(fn($kit) => $db->query("select mapped $kit"), $kit);
$db->query("select behind $kit");
`)).toEqual(["arrow", "behind", "inside", "mapped"]);
  });

  it("in Ruby", async () => {
    expect(await reached("ruby", "app/controllers/garage_controller.rb", `class GarageController < ApplicationController
  def index
    kit = params[:kit]
    bays.each { |kit| Car.where("select hidden #{kit}") }
    bays.each do |bay, kit|
      Car.where("select hidden #{kit}")
    end
    bays.each { |(kit, bay)| Car.where("select hidden #{kit}") }
    wash = ->(kit) { Car.where("select hidden #{kit}") }
    kit.split(",").each { |kit| Car.where("select each #{kit}") }
    bays.each { |bay| Car.where("select inside #{kit}") }
    Car.where("select behind #{kit}")
  end
end
`)).toEqual(["behind", "each", "inside"]);
  });

  it("in Go, with the fields of a bound value", async () => {
    expect(await reached("go", "garage/kits.go", `package garage

func Kits(c *gin.Context) {
	kit := c.Query("kit")
	each(func(kit string) { db.Query("select hidden " + kit) })
	each(func(bay, kit string) { db.Query("select hidden " + kit) })
	go func(kit string) { db.Query("select hidden " + kit) }("red")
	go func(kit string) { db.Query("select called " + kit) }(kit)
	each(func(bay string) { db.Query("select inside " + kit) })
	db.Query("select behind " + kit)
}

func Wash(c *gin.Context) {
	var form Wash
	c.ShouldBindJSON(&form)
	each(func(form Wash) { db.Query("select hidden " + form.Name) })
	db.Query("select field " + form.Name)
}
`)).toEqual(["behind", "called", "field", "inside"]);
  });

  it("in Rust", async () => {
    expect(await reached("rust", "src/garage.rs", `use axum::extract::Query;

#[derive(Deserialize)]
struct Wash { kit: String }

async fn kits(Query(wash): Query<Wash>) -> String {
    let kit = wash.kit;
    bays.iter().map(|kit| sqlx::query(&format!("select hidden {}", kit)));
    bays.iter().map(|(kit, bay)| sqlx::query(&format!("select hidden {}", kit)));
    bays.iter().map(|&kit: &&str| sqlx::query(&format!("select hidden {kit}")));
    bays.iter().map(|wash| sqlx::query(&format!("select hidden {}", wash.kit)));
    fn dry(kit: &str) { sqlx::query(&format!("select hidden {kit}")); }
    kit.split(",").map(|kit| sqlx::query(&format!("select each {}", kit)));
    bays.iter().map(|bay| sqlx::query(&format!("select inside {}", kit)));
    sqlx::query(&format!("select behind {}", kit));
    String::new()
}
`)).toEqual(["behind", "each", "inside"]);
  });
});
