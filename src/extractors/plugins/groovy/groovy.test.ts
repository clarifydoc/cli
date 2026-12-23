import { describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { pluginFor } from "../../registry.js";
import { extractEntities } from "../../entities/index.js";

/** Through the plugin's preprocess, as the analyzer runs it. */
function analyze(src: string, path = "src/main/groovy/App.groovy") {
  const pre = pluginFor("groovy")!.preprocess!(src, path);
  const pre2 = pre && "sourceText" in pre ? pre : null;
  const analysis = extractWithRegex(pre2?.sourceText ?? src, path, "groovy");
  pre2?.postExtract?.(analysis, src);
  return analysis;
}
const method = (a: ReturnType<typeof analyze>, name: string) => a.classes.flatMap((c) => c.methods).find((m) => m.name === name);

describe("Groovy declarations", () => {
  const SRC = [
    "class CarService implements Serializable, Comparable<CarService> {",
    "    def repository",
    "    private final Clock clock",
    "    static int MAX = 5",
    "",
    "    def place(Map params) {",
    "        def fmt = { o -> o.id }",
    "        repository.save params",
    "    }",
    "",
    "    List<Car> recent(int limit = 10, @Named('x') String... tags) {",
    "        transaction(true) {",
    "            println foo(limit)",
    "        }",
    "    }",
    "",
    "    def \"places a car\"() {",
    "        expect: true",
    "    }",
    "",
    "    def list = { render view: 'list' }",
    "}",
  ].join("\n");
  const a = analyze(SRC);
  const cls = a.classes[0]!;

  it("reads def / typed / Spock / closure members, never a call with a trailing closure", () => {
    expect(cls.methods.map((m) => m.name)).toEqual(["place", "recent", "places a car", "list"]);
    expect(cls.implements).toEqual(["Serializable", "Comparable"]);
  });

  it("drops a closure declared inside a method", () => {
    expect(a.functions.map((f) => f.name)).not.toContain("fmt");
    expect(cls.methods.map((m) => m.name)).not.toContain("fmt");
  });

  it("reads parameters, return types and fields", () => {
    expect(method(a, "recent")!.returnType).toBe("List<Car>");
    expect(method(a, "recent")!.params).toEqual([
      { name: "limit", type: "int", defaultValue: "10" },
      { name: "tags", type: "String[]", defaultValue: null },
    ]);
    expect(cls.properties.map((p) => [p.name, p.type, p.isStatic])).toEqual([
      ["repository", null, false], ["clock", "Clock", false], ["MAX", "int", true],
    ]);
  });

  it("reads command calls written without parentheses", () => {
    expect(method(a, "place")!.calls.map((c) => c.name)).toEqual(["repository.save"]);
    // `println` is stdlib noise (CALL_NOISE); its argument call is still read.
    expect(method(a, "recent")!.calls.map((c) => c.name)).toEqual(["transaction", "foo"]);
    expect(method(a, "list")!.calls.map((c) => c.name)).toEqual(["render"]);
  });
});

describe("Groovy scripts", () => {
  it("run their top-level statements as <setup>, skipping annotation lines", () => {
    const a = analyze([
      "@Grab('org.x:y:1')",
      "import groovy.json.JsonSlurper",
      "def data = load 'x.json'",
      "data.each { b ->",
      "    importStadium b",
      "}",
      "def load(String p) { new JsonSlurper().parse(new File(p)) }",
    ].join("\n"), "scripts/run.groovy");
    expect(a.functions.map((f) => f.name)).toEqual(["<setup>", "load"]);
    expect(a.functions[0]!.calls.map((c) => c.name)).toEqual(["load", "importStadium"]);
    expect(a.imports.map((i) => [i.source, i.specifiers])).toEqual([["groovy.json.JsonSlurper", ["JsonSlurper"]]]);
  });
});

describe("Groovy routes", () => {
  it("reads Grails UrlMappings: literals, resources, method maps, groups — never templates or views", () => {
    const src = [
      "class UrlMappings {",
      "  static mappings = {",
      '    "/$controller/$action?/$id?(.$format)?" { constraints { } }',
      '    "/"(view: "/index")',
      '    "/api/stadiums"(resources: "stadium")',
      '    "/api/tags"(controller: "tag") {',
      '      action = [GET: "list", POST: "save"]',
      "    }",
      '    put "/api/scouts/$id"(controller: "scout", action: "update")',
      '    group "/admin", {',
      '      "/stats"(controller: "report")',
      "    }",
      '    "/after"(controller: "page", action: "after")',
      '    "500"(view: "/error")',
      "  }",
      "}",
    ].join("\n");
    const routes = analyze(src, "grails-app/controllers/app/UrlMappings.groovy").routes.map((r) => `${r.httpMethod} ${r.path} ${r.handler}`);
    expect(routes).toEqual([
      "GET /api/stadiums StadiumController.index",
      "GET /api/stadiums/create StadiumController.create",
      "POST /api/stadiums StadiumController.save",
      "GET /api/stadiums/{id} StadiumController.show",
      "GET /api/stadiums/{id}/edit StadiumController.edit",
      "PUT /api/stadiums/{id} StadiumController.update",
      "PATCH /api/stadiums/{id} StadiumController.patch",
      "DELETE /api/stadiums/{id} StadiumController.delete",
      "GET /api/tags TagController.list",
      "POST /api/tags TagController.save",
      "PUT /api/scouts/{id} ScoutController.update",
      "null /admin/stats ReportController.index",
      "null /after PageController.after",
    ]);
  });

  it("routes Grails controller actions by convention, narrowed by allowedMethods", () => {
    const src = [
      "class MyStadiumController {",
      '  static allowedMethods = [save: "POST"]',
      "  def index() { }",
      "  def save() { }",
      "  private helper() { }",
      "  static def util() { }",
      "}",
    ].join("\n");
    const routes = analyze(src, "grails-app/controllers/app/MyStadiumController.groovy").routes.map((r) => `${r.httpMethod} ${r.path} ${r.handler}`);
    expect(routes).toEqual(["null /myStadium/index MyStadiumController.index", "POST /myStadium/save MyStadiumController.save"]);
  });

  it("reads Spring and Micronaut annotations", () => {
    const spring = [
      "@RestController",
      '@RequestMapping("/api/stock")',
      "class StockController {",
      '  @GetMapping("/{sku}")',
      "  Map one(@PathVariable String sku) { [:] }",
      '  @RequestMapping(value = ["/a", "/b"], method = RequestMethod.DELETE) void drop() { }',
      "}",
    ].join("\n");
    expect(analyze(spring).routes.map((r) => `${r.httpMethod} ${r.path}`)).toEqual(["GET /api/stock/{sku}", "DELETE /api/stock/a", "DELETE /api/stock/b"]);
    const micronaut = ['@Controller("/hello")', "class Hello {", '  @Get("/{name}")', "  String greet(String name) { name }", "}"].join("\n");
    expect(analyze(micronaut).routes.map((r) => `${r.httpMethod} ${r.path} ${r.handler}`)).toEqual(["GET /hello/{name} Hello.greet"]);
  });
});

describe("Groovy data access", () => {
  const SRC = [
    "class StadiumService {",
    "  def find(String t) {",
    "    def stadium = Stadium.findByTitle(t)",
    "    stadium.delete()",
    "    Paths.get('/tmp')",
    "    new Scout(name: t).save()",
    "    sql.rows('''",
    "      SELECT id FROM stadium_sales",
    "      WHERE count(id) > 0",
    "    ''')",
    "    sql.execute(\"UPDATE stadiums SET x = 1\")",
    '    restTemplate.getForObject("https://api.example.com/stadiums", Map)',
    "  }",
    "}",
  ].join("\n");
  const a = analyze(SRC, "grails-app/services/StadiumService.groovy");

  it("reads GORM queries and writes with their entity, not library calls", () => {
    expect(a.dataSources.filter((d) => d.kind === "database").map((d) => `${d.name}:${d.access}@${d.line}`)).toEqual([
      // An SQL statement is reported on the line its SQL starts.
      "Stadium.findByTitle:read@3", "Stadium.delete:write@4", "Scout.save:write@6", "SELECT:read@8", "UPDATE:write@11",
    ]);
  });

  it("reads SQL inside a multi-line string without reading its words as calls", () => {
    expect(method(a, "find")!.calls.map((c) => c.name)).not.toContain("count");
  });

  it("reads HTTP clients", () => {
    expect(a.dataSources.filter((d) => d.kind === "api-call").map((d) => d.name)).toEqual(["GET https://api.example.com/stadiums"]);
  });

  it("types locals so the linker can resolve GORM instance calls", () => {
    expect(method(a, "find")!.localTypes).toEqual([{ name: "stadium", type: "Stadium" }]);
  });
});

describe("GORM entities", () => {
  it("a parent written through its package is the entity's by simple name", () => {
    const src = "package com.example.home\nclass Terrace extends com.example.league.Stadium {\n  String title\n  static mapping = { table 'terraces' }\n}\n";
    const analysis = analyze(src);
    expect(analysis.classes[0]!.extends).toBe("com.example.league.Stadium");
    expect(extractEntities(analysis, src, "groovy").entities[0]!.extends).toBe("Stadium");
  });

  it("reads a domain class, its table and relations", () => {
    const src = [
      "class Stadium {",
      "  String title",
      "  Scout scout",
      "  Publisher publisher",
      "  static belongsTo = [scout: Scout]",
      "  static hasMany = [reviews: Review]",
      "  static transients = ['displayName']",
      "  String displayName",
      "  static mapping = { table 'stadiums' }",
      "}",
    ].join("\n");
    // Through the pipeline: entities merge into the class, and the columns a
    // relation holds (scout, publisher) are pruned from it.
    const analysis = analyze(src, "grails-app/domain/app/Stadium.groovy");
    const stadium = analysis.classes.find((c) => c.name === "Stadium")!;
    expect(stadium.markers).toEqual(["entity", "gorm", "table:stadiums"]);
    expect(stadium.properties.filter((p) => !p.isStatic).map((p) => p.name)).toEqual(["title", "displayName"]);
    expect((analysis.entityRelations ?? []).map((r) => `${r.fromField} ${r.cardinality} ${r.toEntity} ${r.confidence}`)).toEqual([
      "reviews one-to-many Review EXTRACTED",
      "scout many-to-one Scout EXTRACTED",
      "publisher many-to-one Publisher INFERRED",
    ]);
  });

  it("ignores ordinary classes outside grails-app/domain", () => {
    const src = "class Helper {\n  String name\n}";
    expect(extractEntities(analyze(src), src, "groovy").entities).toEqual([]);
  });
});

describe("Spock features marked as test cases", () => {
  const SPEC = `package league
import spock.lang.Specification
class ClubSpec extends Specification {
  def squad = new Squad()
  def setup() { squad.release("x") }
  def "signs a player"() {
    when:
    squad.sign("Ann")
    then:
    1 * coach.check(_)
  }
  @Unroll
  def 'releases #name'() { expect: squad.release(name) where: name << ["a"] }
  def helperMethod() { squad.sign("h") }
}
class Plain { def "quoted"() { } }
`;
  it("marks quoted feature methods as cases and setup/cleanup as hooks; a helper and a non-spec class stay unmarked", () => {
    const a = extractWithRegex(SPEC, "src/test/groovy/ClubSpec.groovy", "groovy");
    const marks = (n: string) => a.classes.find((c) => c.name === n)!.methods.map((m) => [m.name, m.testCase?.kind ?? null]);
    expect(marks("ClubSpec")).toEqual([["setup", "hook"], ["signs a player", "case"], ["releases #name", "case"], ["helperMethod", "hook"]]);
    expect(a.classes.find((c) => c.name === "ClubSpec")!.methods[1]!.testCase).toEqual({ title: "signs a player", path: ["ClubSpec"], kind: "case" });
    expect(a.classes.find((c) => c.name === "ClubSpec")!.methods[1]!.calls.map((c) => c.name)).toContain("squad.sign");
    // The other classes of a marked file stand for the spec: hooks, never cases.
    expect(marks("Plain").every(([, k]) => k === "hook")).toBe(true);
  });

  it("marks a spec that extends a project base spec in another file, by the block labels of its features", () => {
    const src = `package league
class GarageSpec extends BaseLeagueSpec {
  def setup() { garage.open() }
  void 'parks a car'() {
    expect:
    garage.park() == 2
  }
  def "no blocks here"() { garage.park() }
  def helper() { when: garage.park() }
  def build() { helper() }
}
class FanSpec extends BaseLeagueSpec {
  def "chants"() { garage.park() }
}
class Plain { def "quoted"() { when: garage.park() } }
`;
    const a = extractWithRegex(src, "src/test/groovy/GarageSpec.groovy", "groovy");
    const marks = (n: string) => a.classes.find((c) => c.name === n)!.methods.map((m) => [m.name, m.testCase?.kind ?? null]);
    expect(marks("GarageSpec")).toEqual([["setup", "hook"], ["parks a car", "case"], ["no blocks here", null], ["helper", null], ["build", "hook"]]);
    expect(marks("FanSpec")).toEqual([["chants", "hook"]]);
    expect(marks("Plain")).toEqual([["quoted", "hook"]]);
  });

  it("keeps the credit of the other classes of a marked spec file: their methods are hooks of the spec", () => {
    const src = `package league
class GarageSpec extends BaseLeagueSpec {
  def "parks"() {
    expect:
    garage.park(new Valet())
  }
  static class Valet implements Handler {
    void execute(Car car) { car.park() }
  }
}
class Helper { def fetch() { 1 } }
`;
    const a = extractWithRegex(src, "src/test/groovy/GarageSpec.groovy", "groovy");
    const marks = (n: string) => a.classes.find((c) => c.name === n)!.methods.map((m) => [m.name, m.testCase?.kind ?? null, m.testCase?.path.join("/") ?? null]);
    expect(marks("Valet")).toEqual([["execute", "hook", "GarageSpec"]]);
    expect(marks("Helper")).toEqual([["fetch", "hook", "GarageSpec"]]);
  });

  it("reads a spec with a base spec only in test code, never in production Groovy", () => {
    const src = `package league
class Roster extends BaseRoster {
  def "rank"() {
    when: [when: 1]
    return 2
  }
}
`;
    const prod = extractWithRegex(src, "src/main/groovy/league/Roster.groovy", "groovy");
    expect(prod.classes.flatMap((c) => c.methods).some((m) => m.testCase)).toBe(false);
    const test = extractWithRegex(src, "src/test/groovy/league/RosterSpec.groovy", "groovy");
    expect(test.classes.flatMap((c) => c.methods).some((m) => m.testCase)).toBe(true);
  });

  it("counts calls on code only: a name a comment or a string mentions is still uncalled", () => {
    const src = `package league
class GarageSpec extends BaseLeagueSpec {
  def "parks"() { expect: garage.park() }
  def buildGarage() { new Garage() }
  // buildGarage() is run by the base spec
  def label() { "buildGarage()" }
}
`;
    const a = extractWithRegex(src, "src/test/groovy/GarageSpec.groovy", "groovy");
    expect(a.classes[0]!.methods.find((m) => m.name === "buildGarage")!.testCase?.kind).toBe("hook");
  });

  it("marks nothing in a file that does not import Spock when no feature opens a block", () => {
    const a = extractWithRegex("class ClubSpec extends Specification {\n  def \"signs\"() { squad.sign(1) }\n}", "src/test/groovy/ClubSpec.groovy", "groovy");
    expect(a.classes.flatMap((c) => c.methods).some((m) => m.testCase)).toBe(false);
  });
});

describe("Groovy method type parameters", () => {
  it("records the names a method's own type-parameter list binds", () => {
    const a = analyze([
      "class Registry {",
      "  static <T> T fetch(Class<T> type) { null }",
      "  public static <K, V extends Club> V pick(K key) { null }",
      "  Club club() { new Club() }",
      "}",
    ].join("\n"));
    expect(method(a, "fetch")?.typeParameterNames).toEqual(["T"]);
    expect(method(a, "pick")?.typeParameterNames).toEqual(["K", "V"]);
    expect(method(a, "club")?.typeParameterNames).toBeUndefined();
  });
});
