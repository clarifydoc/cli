/**
 * A method reference or method group writes no arguments (`clubs.map(this::toDto)`, `clubs.Select(ToDto)`): the overload it
 * means is the one taking what the call around it hands over, never the last one declared, nor the overload it is written in.
 * Where nothing says what is handed, every overload is a candidate and the link says so. (real-repo FP)
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles } from "./scan-testkit.js";

const J = "src/main/java/com/example/league";
const cls = (name: string, body = " "): string => `package com.example.league;\nimport java.util.*;\npublic class ${name} {${body}}\n`;
const FILES: Record<string, string> = {
  [`${J}/Player.java`]: cls("Player"),
  [`${J}/Keeper.java`]: cls("Keeper", "\n    int saves() { return 0; }\n    int saves(Object half) { return 1; }\n"),
  [`${J}/Captain.java`]: "package com.example.league;\npublic class Captain extends Keeper { }\n",
  [`${J}/Referee.java`]: cls("Referee"),
  [`${J}/Squad.java`]: cls("Squad", "\n    List<Player> players;\n    List<Player> getPlayers() { return players; }\n    Referee getReferee() { return null; }\n"),
  [`${J}/PlayerStore.java`]: "package com.example.league;\nimport org.springframework.data.domain.Page;\npublic interface PlayerStore {\n    Page<Player> page(int n);\n    <T> Row<T> open(Class<T> type);\n}\n",
  [`${J}/SquadMapper.java`]: `package com.example.league;
import java.util.*;
import java.util.stream.*;
public class SquadMapper {
    public String toDto(Player player) { return "p"; }
    public String toDto(Referee referee) { return "r"; }
    public String toDto(Player player, int number) { return "n"; }
    public String toDto(Throwable failure) { return "f"; }
    public String toDto() { return "none"; }
    public List<String> toDto(List<Player> players) {
        return players.stream().map(this::toDto).collect(Collectors.toList());
    }
    List<String> referees(List<Referee> referees) {
        return referees.stream().filter(r -> r != null).map(this::toDto).collect(Collectors.toList());
    }
    List<String> ofSquad(Squad squad) {
        return squad.getPlayers().stream().map(this::toDto).collect(Collectors.toList());
    }
    List<List<String>> groups(List<List<Player>> groups) {
        return groups.stream().map(this::toDto).collect(Collectors.toList());
    }
    void unknownHolder(Whistle whistle) {
        whistle.onBlow(this::toDto);
    }
    void ownConsumer(Drill drill) {
        drill.map(this::toDto);
    }
    Object recovered(Match match) {
        return match.play().onErrorResume(this::toDto);
    }
    String fallback(Optional<String> name) {
        return name.orElseGet(this::toDto);
    }
}
`,
  [`${J}/CardMapper.java`]: `package com.example.league;
import java.util.*;
public class CardMapper {
    String toDto(Player player) { return "p"; }
    String toDto(Whistle whistle) {
        whistle.onBlow(this::toDto);
        return "w";
    }
    void shadowed(List<Player> rows, List<List<Referee>> all) {
        all.forEach(rows2 -> rows2.forEach(this::toDto));
    }
    void nested(List<Player> rows, List<Match> matches) {
        matches.forEach(match -> match.rows().map(this::toDto));
    }
}
`,
  [`${J}/Armband.java`]: cls("Armband", "\n    Armband(String text) { }\n    Armband(Player captain) { }\n    Armband() { }\n"),
  [`${J}/Armbands.java`]: `package com.example.league;
import java.util.*;
import java.util.stream.*;
public class Armbands {
    Stream<Armband> ofNames(List<String> names) {
        return names.stream().map(Armband::new);
    }
    Stream<Armband> ofPlayers(List<Player> players) {
        return players.stream().map(Armband::new);
    }
}
`,
  [`${J}/Drill.java`]: "package com.example.league;\nimport java.util.function.*;\npublic class Drill {\n    Drill map(BiFunction<Player, Integer, String> step) { return this; }\n}\n",
  [`${J}/SquadCatalog.java`]: `package com.example.league;
import java.util.*;
import org.springframework.data.domain.Page;
public class SquadCatalog {
    private final SquadMapper squadMapper;
    private PlayerStore store;
    SquadCatalog(SquadMapper squadMapper) { this.squadMapper = squadMapper; }
    Page<String> paged(int n) {
        Page<Player> players = store.page(n);
        return players.map(squadMapper::toDto);
    }
    Optional<String> referee(Squad squad) {
        return Optional.of(squad.getReferee()).map(squadMapper::toDto);
    }
    Optional<List<String>> whole(List<Player> players) {
        return Optional.of(players).map(squadMapper::toDto);
    }
    void saves(List<Keeper> keepers) {
        keepers.stream().mapToInt(Keeper::saves).sum();
    }
    void inherited(List<Captain> captains) {
        captains.stream().mapToInt(Captain::saves).sum();
    }
}
`,
  [`${J}/ShirtStore.java`]: cls("ShirtStore", "\n    Map<String, Player> byShirt;\n    Map<String, Player> byShirt() { return byShirt; }\n    List<Player> all() { return null; }\n"),
  [`${J}/ShirtBoard.java`]: `package com.example.league;
import java.util.*;
import org.springframework.web.reactive.function.client.*;
public class ShirtBoard {
    private ShirtStore store;
    void show(Player player) { }
    void show(String shirt, Player player) { }
    void show(String shirt, Referee referee) { }
    void byCall() { store.byShirt().forEach(this::show); }
    void byField() { store.byShirt.forEach(this::show); }
    void byLocal() {
        var shirts = store.byShirt();
        shirts.forEach(this::show);
    }
    void byList() { store.all().forEach(this::show); }
    void unread() { Whistle.shirts().forEach(this::show); }
    void streamed() { Whistle.shirts().stream().forEach(this::show); }
    void collected() { Whistle.shirts().stream().collect(Whistle.toMap()).forEach(this::show); }
    WebClient client() { return WebClient.builder().baseUrl("x").filter(this::audit).build(); }
    Object audit(ClientResponse response) { return null; }
    Object audit(ClientRequest request, ExchangeFunction next) { return null; }
}
`,
  [`${J}/MatchSheet.java`]: `package com.example.league;
import java.util.*;
import java.util.function.*;
public class MatchSheet {
    void both(List<Player> players, List<Referee> referees, List<Player> bench) {
        players.stream().map(this::toDto).toList();
        referees.stream().map(this::toDto).toList();
        players.stream().map(this::toDto).toList();
    }
    void logged(List<Player> players) { players.forEach(this::log); }
    Function<Player, String> stored() { return this::toDto; }
    String toDto(Player player) { return "p"; }
    String toDto(Referee referee) { return "r"; }
    void log(Player player) { }
    void log(Referee referee) { }
}
`,
  "League/ShirtSheet.cs": `using System.Collections.Generic;
using System.Linq;
namespace League
{
    public class Shirt { }
    public class ShirtSheet
    {
        private List<Shirt> _shirts;
        private List<Badge> _badges;
        string Row(Badge badge) { return ""; }
        string Row(Shirt shirt, int index) { return ""; }
        public void Indexed() { _shirts.Select(Row).ToList(); }
        public void Plain() { _badges.Select(Row).ToList(); }
        public void Unread() { Whistle.Shirts().Select(Row).ToList(); }
        public void Listed() { Whistle.Shirts().ConvertAll(Row); }
        public void Both()
        {
            _shirts.ConvertAll(Name);
            _badges.ConvertAll(Name);
        }
        string Name(Shirt shirt) { return ""; }
        string Name(Badge badge) { return ""; }
        string Size(Badge badge) { return ""; }
        string Size(HomeKit kit, int index) { return ""; }
        public void NoneTakes() { _shirts.Select(Size).ToList(); }
        public List<string> Names => _shirts.Select(Name).ToList();
    }
}
`,
  "League/KitMapper.cs": `using System.Collections.Generic;
using System.Linq;
namespace League
{
    public class HomeKit { public List<Badge> Badges { get; set; } }
    public class AwayKit { }
    public class Badge { }
    public static class KitMapper
    {
        public static string ToDto(this HomeKit kit)
        {
            return string.Join(",", kit.Badges.ConvertAll(ToDto));
        }
        public static string ToDto(this AwayKit kit) { return ""; }
        public static string ToDto(Badge badge) { return ""; }
        public static List<string> ToDto(this IEnumerable<HomeKit> kits)
        {
            return kits.Select(ToDto).ToList();
        }
        public static List<string> ToDto(this IEnumerable<AwayKit> kits)
        {
            return kits.Where(k => k != null).Select(ToDto).ToList();
        }
        public static void Watch(Whistle whistle)
        {
            whistle.OnBlow(ToDto);
        }
    }
}
`,
};

describe("a method reference among overloads", () => {
  let scan: Awaited<ReturnType<typeof scanFiles>>;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  }, 180_000);
  afterAll(async () => {
    await scan.done();
  });

  /** `line` of the overload the reference written on `at` of a file reaches, `~n` for a tie of n. */
  const reached = (file: string, at: number, callName: string) =>
    (scan.summary.symbolLinks ?? [])
      .filter((l) => l.sourceFile.endsWith(`/${file}`) && l.sourceLine === at && l.callName === callName)
      .map((l) => `${l.targetLine}${l.overloadsFit ? `~${l.overloadsFit}` : ""}`);

  it("takes the element of a list, a stream over it and a getter's list (Java)", () => {
    expect(reached("SquadMapper.java", 11, "this.toDto")).toEqual(["5"]);
    expect(reached("SquadMapper.java", 14, "this.toDto")).toEqual(["6"]);
    expect(reached("SquadMapper.java", 17, "this.toDto")).toEqual(["5"]);
  });

  it("reaches the overload it is written in only where that one takes the element", () => {
    expect(reached("SquadMapper.java", 20, "this.toDto")).toEqual(["10"]);
  });

  it("takes the element of a page a local holds, and the value of an optional", () => {
    expect(reached("SquadCatalog.java", 10, "squadMapper.toDto")).toEqual(["5"]);
    expect(reached("SquadCatalog.java", 13, "squadMapper.toDto")).toEqual(["6"]);
    expect(reached("SquadCatalog.java", 16, "squadMapper.toDto")).toEqual(["10"]);
  });

  it("takes the error an operator hands on, and nothing for a supplier", () => {
    expect(reached("SquadMapper.java", 29, "this.toDto")).toEqual(["8"]);
    expect(reached("SquadMapper.java", 32, "this.toDto")).toEqual(["9"]);
  });

  it("ties every overload where the consumer is unknown, or is a method of the project", () => {
    expect(reached("SquadMapper.java", 23, "this.toDto")).toEqual(["10~6"]);
    expect(reached("SquadMapper.java", 26, "this.toDto")).toEqual(["10~6"]);
  });

  it("rests a tie on a sibling of the overload it is written in", () => {
    expect(reached("CardMapper.java", 6, "this.toDto")).toEqual(["4~2"]);
  });

  it("states no type for a receiver a lambda binds", () => {
    expect(reached("CardMapper.java", 13, "this.toDto")).toEqual(["5~2"]);
  });

  it("chooses a constructor as it chooses a method", () => {
    expect(reached("Armbands.java", 6, "Armband")).toEqual(["4"]);
    expect(reached("Armbands.java", 9, "Armband")).toEqual(["5"]);
  });

  it("hands the instance first to a reference through the class", () => {
    expect(reached("SquadCatalog.java", 19, "Keeper.saves")).toEqual(["4"]);
    expect(reached("SquadCatalog.java", 22, "Captain.saves")).toEqual(["4"]);
  });

  it("takes the element of the sequence, an extension's receiver included (C#)", () => {
    expect(reached("KitMapper.cs", 12, "ToDto")).toEqual(["15"]);
    expect(reached("KitMapper.cs", 18, "ToDto")).toEqual(["10"]);
    expect(reached("KitMapper.cs", 22, "ToDto")).toEqual(["14"]);
    expect(reached("KitMapper.cs", 26, "ToDto")).toEqual(["20~5"]);
  });

  it("hands a map's key and value to a reference on its `forEach`, whichever way the map is reached", () => {
    expect(reached("ShirtBoard.java", 9, "this.show")).toEqual(["7"]);
    expect(reached("ShirtBoard.java", 10, "this.show")).toEqual(["7"]);
    expect(reached("ShirtBoard.java", 13, "this.show")).toEqual(["7"]);
    expect(reached("ShirtBoard.java", 15, "this.show")).toEqual(["6"]);
  });

  it("never chooses by a count the unread receiver decides", () => {
    expect(reached("ShirtBoard.java", 16, "this.show")).toEqual(["8~3"]);
    expect(reached("ShirtBoard.java", 17, "this.show")).toEqual(["6"]);
    expect(reached("ShirtBoard.java", 18, "this.show")).toEqual(["8~3"]);
    expect(reached("ShirtBoard.java", 19, "this.audit")).toEqual(["21~2"]);
  });

  it("links every overload a name used twice in a method means", () => {
    expect(reached("MatchSheet.java", 6, "this.toDto")).toEqual(["12"]);
    expect(reached("MatchSheet.java", 7, "this.toDto")).toEqual(["13"]);
    expect(reached("MatchSheet.java", 8, "this.toDto")).toEqual([]);
    expect(reached("ShirtSheet.cs", 18, "Name")).toEqual(["21"]);
    expect(reached("ShirtSheet.cs", 19, "Name")).toEqual(["22"]);
  });

  it("reads a reference to a method named like a logger's, and one in a body that calls nothing", () => {
    expect(reached("MatchSheet.java", 10, "this.log")).toEqual(["14"]);
    expect(reached("MatchSheet.java", 11, "this.toDto")).toEqual(["13~2"]);
  });

  it("reads the index a LINQ operator may hand after the element (C#)", () => {
    expect(reached("ShirtSheet.cs", 12, "Row")).toEqual(["11"]);
    expect(reached("ShirtSheet.cs", 13, "Row")).toEqual(["10"]);
    expect(reached("ShirtSheet.cs", 14, "Row")).toEqual(["11~2"]);
    expect(reached("ShirtSheet.cs", 15, "Row")).toEqual(["10"]);
  });

  it("reads a method group in a property's body (C#)", () => {
    expect(reached("ShirtSheet.cs", 26, "Name")).toEqual(["21"]);
  });

  it("ties overloads whose one of the count cannot take the element (C#)", () => {
    expect(reached("ShirtSheet.cs", 25, "Size")).toEqual(["24~2"]);
  });
});
