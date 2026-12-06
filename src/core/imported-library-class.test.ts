import { describe, it, expect } from "vitest";
import { scanFiles } from "./scan-testkit.js";

/**
 * A single-type import (`import org.thirdparty.Club;`) binds the simple name to that class, which beats a class of
 * the same name in the caller's own package (JLS 6.4.1); a wildcard import does not (the package's own type wins over
 * an on-demand import). A class no project file declares is a library's: its simple name links no project namesake.
 * (real-repo FP shape: a library type imported beside a same-named project class of another package.)
 */
const CLUB = `package com.example.league;
public class Club { public String getName() { return ""; } public String getKit() { return ""; } }
`;
const REGISTRY = `package com.example.league;
class Registry { <T> T get(Class<T> c) { return null; } }
`;

describe("an imported library class beats a project namesake (Java)", () => {
  it("links no project member through a parameter, field, local or class literal", async () => {
    const scan = await scanFiles({
      "src/com/example/league/Club.java": CLUB,
      "src/com/example/league/Registry.java": REGISTRY,
      "src/com/example/league/Referee.java": `package com.example.league;
import org.thirdparty.Club;
class Referee {
  Club own;
  String name(Club club) { return club.getName(); }
  String kit(Registry registry) { return registry.get(Club.class).getKit(); }
  String field() { return own.getKit(); }
  String local() { Club c = null; return c.getName(); }
}
`,
      "src/com/example/league/Linesman.java": `package com.example.league;
class Linesman {
  Club own;
  String name(Club club) { return club.getName(); }
  String field() { return own.getKit(); }
}
`,
      "src/com/example/league/Steward.java": `package com.example.league;
import org.thirdparty.*;
class Steward {
  String name(Club club) { return club.getName(); }
}
`,
    });
    try {
      const into = (file: string) => scan.summary.symbolLinks.filter((l) => l.sourceFile.endsWith(file) && l.targetFile.endsWith("Club.java"));
      expect(into("Referee.java")).toEqual([]);
      expect(into("Linesman.java").map((l) => l.callName).sort()).toEqual(["club.getName", "own.getKit"]);
      expect(into("Steward.java").map((l) => l.callName)).toEqual(["club.getName"]);
    } finally {
      await scan.done();
    }
  });

  it("keeps the link of a single-type import that names the project class, nested ones included", async () => {
    const scan = await scanFiles({
      "src/com/example/league/Club.java": CLUB,
      "src/com/example/league/Fixtures.java": `package com.example.league;
public class Fixtures { public static class Kickoff { public String time() { return ""; } } }
`,
      "src/com/example/cup/Scout.java": `package com.example.cup;
import com.example.league.Club;
import com.example.league.Fixtures.Kickoff;
class Scout {
  String name(Club club) { return club.getName(); }
  String when(Kickoff k) { return k.time(); }
}
`,
    });
    try {
      const calls = scan.summary.symbolLinks.filter((l) => l.sourceFile.endsWith("Scout.java")).map((l) => l.callName).sort();
      expect(calls).toEqual(["Club", "Kickoff", "club.getName", "k.time"]);
    } finally {
      await scan.done();
    }
  });
});

describe("an imported library class beats a project namesake (Kotlin)", () => {
  it("links no project member through a parameter, and keeps a same-package one", async () => {
    const scan = await scanFiles({
      "src/com/example/league/Club.kt": `package com.example.league
class Club { fun getName(): String = "" }
`,
      "src/com/example/league/Referee.kt": `package com.example.league
import org.thirdparty.Club
class Referee { fun name(club: Club): String = club.getName() }
`,
      "src/com/example/league/Linesman.kt": `package com.example.league
class Linesman { fun name(club: Club): String = club.getName() }
`,
    });
    try {
      const into = (file: string) => scan.summary.symbolLinks.filter((l) => l.sourceFile.endsWith(file) && l.targetFile.endsWith("Club.kt"));
      expect(into("Referee.kt")).toEqual([]);
      expect(into("Linesman.kt").map((l) => l.callName)).toEqual(["club.getName"]);
    } finally {
      await scan.done();
    }
  });
});

describe("an imported library class beats a project namesake (Groovy)", () => {
  it("links no project member, construction or import reference through a library import", async () => {
    const scan = await scanFiles({
      "src/main/groovy/league/Club.groovy": `package league
class Club { void kickoff() {} }
`,
      "src/main/groovy/app/Referee.groovy": `package app
import org.thirdparty.Club
class Referee {
  Club own
  void run() { def made = new Club(); own.kickoff(); made.kickoff() }
}
`,
      "src/main/groovy/app/Scout.groovy": `package app
import league.Club
class Scout {
  Club own
  void run() { own.kickoff() }
}
`,
      "src/main/groovy/league/Steward.groovy": `package league
class Steward {
  Club own
  void run() { own.kickoff() }
}
`,
    });
    try {
      const into = (file: string) => scan.summary.symbolLinks.filter((l) => l.sourceFile.endsWith(file) && l.targetFile.endsWith("Club.groovy"));
      expect(into("Referee.groovy")).toEqual([]);
      expect(into("Scout.groovy").map((l) => l.callName).sort()).toEqual(["Club", "own.kickoff"]);
      expect(into("Steward.groovy").map((l) => l.callName)).toEqual(["own.kickoff"]);
    } finally {
      await scan.done();
    }
  });
});

describe("a class no import of the file reaches is a library's (Dart)", () => {
  it("links no project class through a library import, and keeps imports, exports, parts and unknown imports", async () => {
    const scan = await scanFiles({
      "pubspec.yaml": "name: league\ndependencies:\n  http: ^1.0.0\n",
      "lib/client.dart": `class Client {
  void send() {}
}
`,
      "lib/referee.dart": `import 'package:http/http.dart';
class Referee {
  Client client = Client();
  void run(Client c) { c.send(); client.send(); }
}
`,
      "lib/scout.dart": `import 'client.dart';
class Scout {
  void run(Client c) { c.send(); }
}
`,
      "lib/barrel.dart": `export 'client.dart';
`,
      "lib/steward.dart": `import 'package:league/barrel.dart';
class Steward {
  void run(Client c) { c.send(); }
}
`,
      "lib/match.dart": `import 'client.dart';
part 'match_part.dart';
class Match {}
`,
      "lib/match_part.dart": `part of 'match.dart';
class MatchReport {
  void run(Client c) { c.send(); }
}
`,
      "lib/warden.dart": `import 'generated.dart';
class Warden {
  void run(Client c) { c.send(); }
}
`,
    });
    try {
      const into = (file: string) => scan.summary.symbolLinks.filter((l) => l.sourceFile === file && l.targetFile === "lib/client.dart" && l.callName.endsWith("send"));
      expect(into("lib/referee.dart")).toEqual([]);
      for (const file of ["lib/scout.dart", "lib/steward.dart", "lib/match_part.dart", "lib/warden.dart"]) expect(into(file).length, file).toBe(1);
    } finally {
      await scan.done();
    }
  });
});
