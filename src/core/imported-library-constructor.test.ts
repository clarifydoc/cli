import { describe, it, expect } from "vitest";
import { scanFiles } from "./scan-testkit.js";

/**
 * A class constructed by name (`new Club(…)`, `Club(…)`) in a file whose single-type import binds the name to a library
 * class links no project namesake; the same construction in a file with no such import still links it.
 * (real-repo FP shape: a library type constructed beside a same-named project class of another package.)
 */
const into = (summary: { symbolLinks: Array<{ sourceFile: string; targetFile: string; callName: string }> }, file: string, target: string) =>
  summary.symbolLinks.filter((l) => l.sourceFile.endsWith(file) && l.targetFile.endsWith(target)).map((l) => l.callName).sort();

describe("a constructed library class links no project namesake", () => {
  it("Java", async () => {
    const scan = await scanFiles({
      "src/com/example/league/Club.java": `package com.example.league;
public class Club { public Club(String name) {} }
`,
      "src/com/example/league/Referee.java": `package com.example.league;
import org.thirdparty.Club;
import java.util.ArrayList;
class Referee { Object make() { return new Club("x"); } Object list() { return new ArrayList<Linesman>(); } }
`,
      "src/com/example/league/Linesman.java": `package com.example.league;
class Linesman { Object make() { return new Club("x"); } }
`,
      "src/com/example/kit/Bench.java": `package com.example.kit;
public class Bench { public static class List { public List() {} } }
`,
      "src/com/example/league/Steward.java": `package com.example.league;
import java.util.List;
import org.thirdparty.Holder;
class Steward { Object hold() { return new Holder<List<String>>() {}; } }
`,
    });
    try {
      expect(into(scan.summary, "Referee.java", "Club.java")).toEqual([]);
      // a type argument a library import names links no project namesake (`List` under `import java.util.List`)
      expect(into(scan.summary, "Steward.java", "Bench.java")).toEqual([]);
      // the type argument of a library class still links (Strategy 8)
      expect(into(scan.summary, "Referee.java", "Linesman.java")).toEqual(["new ArrayList<Linesman>"]);
      expect(into(scan.summary, "Linesman.java", "Club.java")).toEqual(["new Club"]);
    } finally { await scan.done(); }
  });

  it("Kotlin", async () => {
    const scan = await scanFiles({
      "src/com/example/league/Club.kt": `package com.example.league
class Club(val name: String)
`,
      "src/com/example/league/Referee.kt": `package com.example.league
import org.thirdparty.Club
class Referee { fun make() = Club("x") }
`,
      "src/com/example/league/Linesman.kt": `package com.example.league
class Linesman { fun make() = Club("x") }
`,
    });
    try {
      expect(into(scan.summary, "Referee.kt", "Club.kt")).toEqual([]);
      expect(into(scan.summary, "Linesman.kt", "Club.kt")).toEqual(["Club"]);
    } finally { await scan.done(); }
  });

  it("Scala", async () => {
    const scan = await scanFiles({
      "src/com/example/league/Club.scala": `package com.example.league
case class Club(name: String)
`,
      "src/com/example/league/Referee.scala": `package com.example.league
import org.thirdparty.Club
object Referee { def make() = Club("x") }
`,
      "src/com/example/cup/Scout.scala": `package com.example.cup
import com.example.league.Club
import com.example.league.Fixtures.Kickoff
object Scout { def make() = (Club("x"), Kickoff(1)) }
`,
      "src/com/example/league/Linesman.scala": `package com.example.league
object Linesman { def make() = Club("x") }
`,
      "src/com/example/league/Fixtures.scala": `package com.example.league
object Fixtures { case class Kickoff(time: Int) }
`,
    });
    try {
      expect(into(scan.summary, "Referee.scala", "Club.scala")).toEqual([]);
      expect(into(scan.summary, "Linesman.scala", "Club.scala")).toEqual(["Club"]);
      // A single-type import naming the project class (and one through its object) keeps the link.
      // (the import line's reference and the construction)
      expect(into(scan.summary, "Scout.scala", "Club.scala")).toEqual(["Club", "Club"]);
      expect(into(scan.summary, "Scout.scala", "Fixtures.scala")).toContain("Kickoff");
    } finally { await scan.done(); }
  });

  it("Scala: a relative import of a project class keeps its links", async () => {
    const scan = await scanFiles({
      "src/model/Club.scala": `package com.example.league.model
case class Club(name: String)
`,
      "src/svc/Referee.scala": `package com.example.league
package svc
import model.Club
object Referee { def make() = Club("x") }
`,
      "src/svc/Linesman.scala": `package com.example.league
import model.Club
object Linesman { def make() = Club("x") }
`,
    });
    try {
      expect(into(scan.summary, "Referee.scala", "Club.scala")).toContain("Club");
      expect(into(scan.summary, "Linesman.scala", "Club.scala")).toContain("Club");
    } finally { await scan.done(); }
  });
});
