/** Mappers of MyBatis: how the namespace is written, and interfaces that are at its path, elsewhere, twice or not there. */
import { numbered } from "../../link-plugins/tests/worlds.mjs";

const { next, type: typeOf } = numbered();
const statement = (name, ...markers) => ({ name, line: next(), markers });
const mapper = (path, namespace, ...ids) => ({ path, language: "springxml", functions: ids.map((id) => statement(id, "select", `namespace = "${namespace}"`)) });
const type = (name, kind, ...methods) => typeOf(name, methods, { kind });
const code = (path, language, ...classes) => ({ path, language, classes });
const ask = [["dispatch", ["mybatis.springxml"]]];

const league = [
  mapper("web/ClubMapper.xml", "com.league.ClubMapper", "findClub", "saveClub", "missing", "findClub", "constructor"), mapper("web/PlayerMapper.xml", "com.league.PlayerMapper", "findPlayer"), mapper("web/CoachMapper.xml", "com.league.CoachMapper", "findCoach"),
  mapper("web/TwiceMapper.xml", "com.league.TwiceMapper", "find"), mapper("web/PathlessMapper.xml", "com.league.PathlessMapper", "find"), mapper("web/ClassMapper.xml", "com.league.ClassMapper", "find"), mapper("web/GoneMapper.xml", "com.league.GoneMapper", "find"), mapper("web/Short.xml", "ShortMapper", "find"), mapper("web/Dot.xml", "com.league.", "find"), mapper("web/ScriptMapper.xml", "com.league.ScriptMapper", "find"), mapper("web/PairMapper.xml", "com.league.PairMapper", "find", "save"), mapper("web/NearMapper.xml", "com.league.NearMapper", "find"),
  {
    path: "web/Written.xml", language: "springxml",
    functions: [
      statement("none"), { name: "findClub", line: next() }, statement("findClub", 'namespace = ""', 'x namespace = "" namespace = "com.league.ClubMapper"'), statement("findClub", 'namespace="com.league.ClubMapper"'), statement("saveClub", "namespace = \"com.league.ClubMapper"),
      statement("saveClub", 'namespace = "com.league.PlayerMapper"', 'namespace = "com.league.ClubMapper"'), statement("saveClub", 'namespace = "com.league.ClubMapper" namespace = "com.league.PlayerMapper"'),
    ],
  },
  { path: "web/beans.xml", language: "springxml", functions: [statement("findClub", "bean")] },
  code("src/com/league/ClubMapper.java", "java", type("ClubMapper", "interface", "findClub", "findClub", "saveClub")), code("old/org/league/ClubMapper.java", "java", type("ClubMapper", "interface", "findClub", "missing")),
  code("src/com/league/PlayerMapper.kt", "kotlin", type("PlayerMapper", "interface", "findPlayer"), type("Player", "class", "findPlayer")), code("other/Mappers.java", "java", type("CoachMapper", "interface", "findCoach"), type("ShortMapper", "interface", "find"), type("", "interface", "find")),
  code("a/com/league/TwiceMapper.java", "java", type("TwiceMapper", "interface", "find")), code("b/com/league/TwiceMapper.java", "java", type("TwiceMapper", "interface", "find")), code("a/PathlessMapper.java", "java", type("PathlessMapper", "interface", "find")), code("b/PathlessMapper.java", "java", type("PathlessMapper", "interface", "find")),
  code("src/com/league/ClassMapper.java", "java", type("ClassMapper", "class", "find")), code("src/com/league/ScriptMapper.kts", "kotlin", type("ScriptMapper", "interface", "find")), code("src/com/league/PairMapper.java", "java", type("PairMapper", "interface", "find"), type("PairMapper", "interface", "find")), code("src/telecom/league/NearMapper.java", "java", type("NearMapper", "interface", "find")), code("src/com/league/NearMapper.JAVA", "java", type("NearMapper", "interface", "find")),
];

// Garages: one interface for two mappers, and the statements of one mapper in two languages.
const garage = [
  mapper("garage/CarMapper.xml", "garage.CarMapper", "park", "wash", "sell"), mapper("garage/fleet/CarMapper.xml", "garage.CarMapper", "park", "count"), mapper("garage/fleet/FleetMapper.xml", "garage.fleet.FleetMapper", "count", "park"),
  code("garage/CarMapper.java", "java", type("CarMapper", "interface", "park", "wash", "count")), code("garage/fleet/FleetMapper.kt", "kotlin", type("FleetMapper", "interface", "count")), code("garage/fleet/FleetMapper.java", "java", type("FleetMapper", "class", "park")), code("garage/Fleet.java", "java", type("Fleet", "interface", "count")),
];

export const MAPPERS = [{ files: league, ask }, { files: garage, ask }, { files: [mapper("web/ClubMapper.xml", "com.league.ClubMapper", "findClub")], ask }, { files: league.filter(({ language }) => language !== "springxml"), ask }];
