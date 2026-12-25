import { describe, it, expect } from "vitest";
import { extractFunctionsWithSpec } from "../shared/regex-base.js";
import { scalaSpec } from "./index.js";

const classes = (src: string) => scalaSpec.extractClasses!(src.split("\n"), []);
const functions = (src: string) => extractFunctionsWithSpec(src.split("\n"), scalaSpec);

describe("scala class declarations", () => {
  it("reads none out of a string or a comment", () => {
    const src = `object Club {\n  val a = s"no object Garage here"\n  /* a class Match */\n  case class Kit(size: Int)\n}`;
    expect(classes(src).map((c) => c.name)).toEqual(["Club", "Kit"]);
  });

  it("states the object a class's own line opens, where the file declares the name twice", () => {
    const owners = (src: string) => classes(src).map((c) => [c.name, c.owner]);
    expect(owners(`object HomeCup { case class Tie(a: Int, b: Int = 0) }\nobject AwayCup { object Deep { case class Tie(a: Int) } }`))
      .toEqual([["Tie", "HomeCup"], ["Tie", "AwayCup.Deep"]]);
    expect(owners(`object Shut { def a = { 1 } }; class Tie(a: Int)\nobject Cup { def make(n: Int = 1) = { case class Tie(b: Int) } }`).filter(([name]) => name === "Tie"))
      .toEqual([["Tie", undefined], ["Tie", "Cup"]]);
    expect(owners(`object Trophy { case class Shelf(a: Int) }`)).toEqual([["Shelf", undefined]]);
  });

  it("states the types an object names for others, not one a function's body or a type parameter list makes", () => {
    const names = (src: string) => classes(src).map((c) => [c.name, c.typeMembers]);
    expect(names(`object Types {\n  type Player = league.Player\n  private[league] type Clubs = Repo[Club]\n  type Open\n  type Of[A] = Repo[A]\n  type Pair = (Int, Club)\n  // type Old = Club\n  def squad(): Int = {\n    type Local = Club\n    1\n  }\n}\nclass Plain(a: Int) {\n}`))
      .toEqual([["Types", { Player: "league.Player", Clubs: "Repo[Club]" }], ["Plain", undefined]]);
  });

  it("states the path of a class its object's own line opens, where the file declares the name once", () => {
    const paths = (src: string) => classes(src).map((c) => [c.name, c.nestedPath]);
    expect(paths(`object Trophy { case class Shelf(a: Int) }\nobject Cup { object Deep { case class Tie(a: Int) } }\nclass Club(a: Int) { }`))
      .toEqual([["Shelf", "Trophy.Shelf"], ["Tie", "Cup.Deep.Tie"], ["Club", undefined]]);
  });

  it("reads the class a line declares, not one its comment or a string names", () => {
    const names = (src: string) => classes(src).map((c) => c.name);
    expect(names(`object Note { // the class Helper is gone\n  def open() = 1\n}`)).toEqual(["Note"]);
    expect(names(`object Referee extends Fault("no class Found") {\n  def open() = 1\n}`)).toEqual(["Referee"]);
    expect(names(`object Desk {\n  val lost = "no object Club here"\n}`)).toEqual(["Desk"]);
  });
});

describe("scala heritage", () => {
  it("reads `extends` and every `with` mixin", () => {
    const [cls] = classes(`class CarService(repo: Repo) extends BaseService with Logging with Metrics {\n}`);
    expect(cls.extends).toBe("BaseService");
    expect(cls.implements).toEqual(["Logging", "Metrics"]);
  });

  it("reads heritage wrapped onto a continuation line", () => {
    const [cls] = classes(
      [
        "class CarController(cc: ControllerComponents, service: CarService)",
        "    extends AbstractController(cc) with Logging {",
        "}",
      ].join("\n"),
    );
    expect(cls.extends).toBe("AbstractController");
    expect(cls.implements).toEqual(["Logging"]);
  });

  it("covers traits and objects, not just classes", () => {
    const found = classes(
      ["sealed trait CarStatus extends Product", "case object Pending extends CarStatus"].join("\n"),
    );
    expect(found.map((c) => [c.name, c.extends])).toEqual([
      ["CarStatus", "Product"],
      ["Pending", "CarStatus"],
    ]);
  });
});

describe("scala declarations without a body", () => {
  it("keeps a one-line case class from adopting the next declaration", () => {
    const found = classes(
      ["case class Car(id: Long)", "", "class CarService {", "  def place(o: Car): Unit = {}", "}"].join("\n"),
    );
    const car = found.find((c) => c.name === "Car")!;
    expect(car.endLine).toBe(1);
    expect(car.methods).toEqual([]);
    expect(found.find((c) => c.name === "CarService")!.methods.map((m) => m.name)).toEqual(["place"]);
  });

  it("gives an abstract def no calls from the code that follows it", () => {
    const [findById] = functions(
      ["def findById(id: Long): Future[Option[Car]]", "", "class Impl {", "  def run(): Unit = compute()", "}"].join("\n"),
    );
    expect(findById.calls).toEqual([]);
    expect(findById.returnType).toBe("Future[Option[Car]]");
  });

  it("reads the result of a def whose parameter lists wrap over lines", () => {
    const src = [
      "object RGarage {",
      "  def updateBay(",
      "      id: Long,",
      "      label: String = \"a: b\"",
      "  )(implicit log: Log): ConnectionIO[Int] = {",
      "    run(id)",
      "  }",
      "  def park[A](",
      "      car: Car,",
      "      bay: (Int, Int)",
      "  ): Stream[ConnectionIO, A] =",
      "    stream(car)",
      "  def wash(",
      "      car: Car",
      "  ) = clean(car)",
      "  def tune(",
      "      car: Car",
      "  ): F[Car => F[Int]] = {",
      "    ???",
      "  }",
      "  def garage(",
      "      cfg: Config",
      "  ): Resource[",
      "    F,",
      "    (Garage, Car)",
      "  ] =",
      "    ???",
      "}",
    ].join("\n");
    const [cls] = scalaSpec.postProcessClasses!(src.split("\n"), classes(src));
    expect(cls!.methods.map((m) => [m.name, m.returnType])).toEqual([
      ["updateBay", "ConnectionIO[Int]"],
      ["park", "Stream[ConnectionIO, A]"],
      ["wash", null],
      ["tune", "F[Car => F[Int]]"],
      ["garage", "Resource[F, (Garage, Car)]"],
    ]);
  });

  it("reads no result from a wrapped def whose signature holds a block comment", () => {
    const src = [
      "object Pits {",
      "  def lap(",
      "      car: String /* ) : Wrong */",
      "  ): Int = 1",
      "  def stint(",
      "      car: String",
      "  ): /* the lap */ Int = 1",
      "}",
    ].join("\n");
    const [cls] = scalaSpec.postProcessClasses!(src.split("\n"), classes(src));
    expect(cls!.methods.map((m) => [m.name, m.returnType])).toEqual([
      ["lap", null],
      ["stint", null],
    ]);
  });
});

describe("scala members", () => {
  it("takes annotated val/var fields and leaves method locals alone", () => {
    const [cls] = classes(
      [
        "class CarService {",
        "  private val tableName: String = \"cars\"",
        "  var retries: Int = 3",
        "  def place(o: Car): Car = {",
        "    val validated = validate(o)",
        "    validated",
        "  }",
        "}",
      ].join("\n"),
    );
    expect(cls.properties.map((p) => [p.name, p.type, p.visibility, p.isReadonly])).toEqual([
      ["tableName", "String", "private", true],
      ["retries", "Int", "public", false],
    ]);
  });

  it("parses `name: Type` parameters", () => {
    const [fn] = functions("def place(car: Car, retries: Int = 3): Future[Car] = {\n}");
    expect(fn.params).toEqual([
      { name: "car", type: "Car", defaultValue: null },
      { name: "retries", type: "Int", defaultValue: "3" },
    ]);
  });
});

describe("scala package clause", () => {
  const pkg = (src: string) => scalaSpec.extractPackageName!(src.split("\n"), "modules/clubs/src/main/Table.scala");
  it("joins chained clauses and stops at the first declaration", () => {
    expect(pkg(`// header\npackage league\npackage clubs\n\nimport league.stats.Pair\nobject Table`)).toBe("league.clubs");
    expect(pkg(`package league.clubs\n\nfinal class ClubApi`)).toBe("league.clubs");
  });
  it("reads no package from a package object or a file without one", () => {
    expect(pkg(`package object clubs {\n}`)).toBeNull();
    expect(pkg(`object Main`)).toBeNull();
  });
});

describe("scala renaming imports", () => {
  it("binds the new name and maps it to the declared one, in Scala 2 and 3 spellings", async () => {
    const { extractImportsWithSpec } = await import("../shared/regex-base.js");
    const src = [
      "import league.model.{Club => Team, Fixture}",
      "import league.model.{Player as Footballer}",
      "import league.garage.Car as Motor",
      "import league.legacy.{Coach => _}",
      "import league.util.Format",
    ].join("\n");
    expect(extractImportsWithSpec(src.split("\n"), scalaSpec).map((i) => [i.source, i.specifiers, i.aliases])).toEqual([
      ["league.model", ["Team", "Fixture"], { Team: "Club" }],
      ["league.model", ["Footballer"], { Footballer: "Player" }],
      ["league.garage.Car", ["Motor"], { Motor: "Car" }],
      // A rename to `_` hides the name: nothing is bound under another one.
      ["league.legacy", ["_"], undefined],
      ["league.util.Format", ["Format"], undefined],
    ]);
  });
});

describe("scala JAX-RS resources", () => {
  const src = `package com.example.league
import javax.ws.rs.{GET, POST, Path}

@Path("/fixtures")
class FixtureResource {
  @GET
  @Path("/{id}")
  def one(id: Int): String = "x"

  @POST def create(): String = "y"

  def helper(): Int = 1
}

class PlainService {
  @GET def notAResource(): Int = 1
}

@Path("/garage") trait GarageApi {
  @DELETE @Path("{car}") def sell(car: String): Unit
}
`;

  it("reads class and method @Path with the verb markers, handler Class#method", () => {
    const routes = scalaSpec.extractRoutes!(src.split("\n"), [], "src/FixtureResource.scala");
    expect(routes.map((r) => `${r.httpMethod} ${r.path} ${r.handler}`)).toEqual([
      "GET /fixtures/{id} FixtureResource#one",
      "POST /fixtures FixtureResource#create",
      "DELETE /garage/{car} GarageApi#sell",
    ]);
  });

  it("reads nothing from a file that does not import JAX-RS", () => {
    expect(scalaSpec.extractRoutes!(src.replace("javax.ws.rs", "other.rs").split("\n"), [], "src/X.scala")).toEqual([]);
  });
});
