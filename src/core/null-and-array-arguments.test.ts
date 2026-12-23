/**
 * What `null` and an array may be passed as, and which overloads a call through an interface can mean: `null` fills a boxed
 * or nullable value parameter (Java `Integer`, C# `int?`) though it is keyed as the value, an array fills no library class,
 * a private overload is out of another class's sight, and a call through an interface means an overload the interface
 * declares. The overload a wrong pick lands on is declared last in each group. (real-repo FP)
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles } from "./scan-testkit.js";

const J = "src/main/java/com/example/league";
const FILES: Record<string, string> = {
  [`${J}/Fabric.java`]: "package com.example.league;\npublic class Fabric { }\n",
  [`${J}/Kit.java`]: "package com.example.league;\npublic class Kit extends Fabric { }\n",
  [`${J}/Tray.java`]: `package com.example.league;
import java.util.*;
public class Tray {
    void bay(String club, Integer number) { }
    void bay(String club, Kit kit) { }

    void row(int number) { }
    void row(Kit kit) { }

    void slot(Number number) { }
    void slot(String club) { }

    void pack(String club, Object[] parts) { }
    void pack(String club, Date day) { }
    void pack(String club, List<Kit> kits) { }

    void nullForBox() { bay("home", null); }
    void nullForPrimitive() { row(null); }
    void nullForAny() { slot(null); }
    void arrayWhole(String[] parts) { pack("home", parts); }
    void dayOnly(Date day) { pack("home", day); }
}
`,
  [`${J}/MatchCheck.java`]: `package com.example.league;
public class MatchCheck extends org.whistle.Check {
    void same(int[] home, int[] away) { }
    void same(long[] home, long[] away) { }
}
`,
  [`${J}/CupCheck.java`]: `package com.example.league;
import java.sql.*;
public class CupCheck extends MatchCheck {
    void same(Blob home, Blob away) { }
    void same(Clob home, Clob away) { }
}
`,
  [`${J}/FinalCheck.java`]: `package com.example.league;
public class FinalCheck extends CupCheck {
    void goals(int[] home, int[] away) { same(home, away); }
}
`,
  [`${J}/Shelf.java`]: "package com.example.league;\npublic interface Shelf {\n    void put(Fabric fabric);\n}\n",
  [`${J}/Rack.java`]: "package com.example.league;\npublic interface Rack {\n    void put(Fabric fabric);\n    void put(Kit kit);\n}\n",
  [`${J}/WallShelf.java`]: `package com.example.league;
public class WallShelf implements Shelf {
    public void put(Fabric fabric) { }
    public void put(Kit kit) { }
}
`,
  [`${J}/WallRack.java`]: `package com.example.league;
public class WallRack implements Rack {
    public void put(Fabric fabric) { }
    public void put(Kit kit) { }
}
`,
  [`${J}/KitRoom.java`]: `package com.example.league;
public class KitRoom {
    private Shelf shelf;
    private WallShelf wall;
    private Rack rack;
    void throughInterface(Kit kit) { shelf.put(kit); }
    void onTheClass(Kit kit) { wall.put(kit); }
    void bothDeclared(Kit kit) { rack.put(kit); }
}
`,
  "scripts/Locker.groovy": `package com.example.lockers
interface Locker {
    void stow(Boot boot)
}
class Boot { }
class Stud extends Boot { }
class WallLocker implements Locker {
    void stow(Boot boot) { }
    void stow(Stud stud) { }
}
class BootRoom {
    Locker locker
    void tidy(Stud stud) { locker.stow(stud) }
}
`,
  "League/ReportService.cs": `namespace League
{
    public class Match { }
    public class Coach { }
    public interface IReportService
    {
        void Report(Match match, int? bay);
    }
    public class ReportService : IReportService
    {
        public void Report(Match match, int? bay)
        {
            Report(match, new Coach());
        }
        public void Rate(int stars) { }
        public void Rate(Coach coach) { }
        private void Report(Match match, Coach coach) { }
    }
}
`,
  "League/ReportController.cs": `namespace League
{
    public class ReportController
    {
        private readonly IReportService _service;
        public ReportController(IReportService service) { _service = service; }
        public void Grab(Match match) { _service.Report(match, null); }
        public void Direct(ReportService service, Match match) { service.Report(match, null); }
        public void Unrated(ReportService service) { service.Rate(null); }
    }
}
`,
};

describe("null, array and interface calls among overloads", () => {
  let scan: Awaited<ReturnType<typeof scanFiles>>;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  }, 180_000);
  afterAll(async () => {
    await scan.done();
  });

  /** `line` of each overload the symbol's calls of the name reach, `~n` for a tie of n. */
  const reached = (symbol: string, callName: string) =>
    (scan.summary.symbolLinks ?? [])
      .filter((l) => l.sourceSymbol === symbol && l.callName === callName && l.relation !== "reference")
      .map((l) => `${l.targetLine}${l.overloadsFit ? `~${l.overloadsFit}` : ""}`);

  it("ties a null between a boxed parameter and a class, and refuses it to a primitive", () => {
    expect(reached("Tray.nullForBox", "bay")).toEqual(["5~2"]);
    expect(reached("Tray.nullForPrimitive", "row")).toEqual(["8"]);
    expect(reached("Tray.nullForAny", "slot")).toEqual(["11~2"]);
  });

  it("passes an array to the array parameter, never to a library class", () => {
    expect(reached("Tray.arrayWhole", "pack")).toEqual(["13"]);
    expect(reached("Tray.dayOnly", "pack")).toEqual(["14"]);
  });

  it("climbs with an array to the superclass overload that takes it", () => {
    expect(reached("FinalCheck.goals", "same")).toEqual(["3"]);
  });

  it("means the overload the interface declares, unless the receiver is the class", () => {
    expect(reached("KitRoom.throughInterface", "shelf.put")).toEqual(["3"]);
    expect(reached("KitRoom.onTheClass", "wall.put")).toEqual(["4"]);
    expect(reached("KitRoom.bothDeclared", "rack.put")).toEqual(["4"]);
  });

  it("keeps the class's own overload where the language chooses at run time (Groovy)", () => {
    expect(reached("BootRoom.tidy", "locker.stow")).toEqual(["9"]);
  });

  it("reaches the nullable overload from another C# class, never the private one", () => {
    expect(reached("ReportController.Grab", "_service.Report")).toEqual(["11"]);
    expect(reached("ReportController.Direct", "service.Report")).toEqual(["11"]);
    expect(reached("ReportService.Report(Match,int?)", "Report")).toEqual(["17"]);
    expect(reached("ReportController.Unrated", "service.Rate")).toEqual(["16"]);
  });
});
