import { describe, it, expect } from "vitest";
import { analyzeEach } from "../../../core/scan-testkit.js";
import { importedPaths } from "./library-locals.js";
import "./meta.js";

/**
 * A local only an initializer call states (`val c = RClub.as("c")`) is typed by the callee the project declares. Where the
 * call's head is the library's (an explicit `java.*` import, a `String` parameter) no declaration exists, so no row is kept.
 */
describe("Scala library-headed initializer locals", () => {
  const SOURCE = `package league

import java.nio.file.{Files, Paths => P}
import java.time.Instant
import league.model.Club
import league.util.Files2

object Kickoff {
  def stamp(): Long = {
    val now = Instant.now()
    val tmp = Files.createTempFile("a", "b")
    val home = P.get("/x")
    val squad = Club.load()
    val short = name.substring(1)
    now.toEpochMilli
  }
  def label(name: String, club: Club): String = {
    val short = name.substring(1)
    val rival = club.rival()
    short + rival
  }
}
`;

  it("drops a head imported from the standard library and one typed as a String, keeps a project head", async () => {
    const [analysis] = await analyzeEach({ "src/main/scala/league/Kickoff.scala": SOURCE }, { language: "scala" });
    const fns = analysis!.classes.flatMap((c) => c.methods);
    const locals = (name: string) => fns.find((f) => f.name === name)!.localTypes?.map((l) => `${l.name}=${l.from}`) ?? [];
    expect(locals("stamp")).toEqual(["squad=Club.load()", "short=name.substring()"]);
    expect(locals("label")).toEqual(["rival=club.rival()"]);
  });

  it("reads explicit imports, renames and multi-line selectors", () => {
    const bound = importedPaths(["import java.nio.file.{", "  Files,", "  Paths => P }", "import league.Club as Team", "import a.b.C, a.b.D"]);
    expect(bound.get("Files")).toBe("java.nio.file.Files");
    expect(bound.get("P")).toBe("java.nio.file.Paths");
    expect(bound.get("Team")).toBe("league.Club");
    expect(bound.get("D")).toBe("a.b.D");
  });
});
