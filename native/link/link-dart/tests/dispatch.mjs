/** Worlds for the queries of `.drift` files: accessors by the name of the file, one name of two files, and calls that only look so. */

const method = (name, line, calls = []) => ({ name, line, endLine: line + 3, calls });
const klass = (name, line, methods) => ({ name, extends: null, implements: [], line, endLine: line + 40, methods });
const queries = (path, ...names) => ({ path, language: "sql", functions: names.map((name, at) => method(name, at * 4 + 1)) });

const files = [
  queries("lib/db/match_report.drift", "playedMatches", "goals_2", "playedMatches", "Odd"), queries("lib/db/club.drift", "all"), queries("lib/other/kit-shirts.drift", "worn"), queries("lib/kit_shirts.drift", "worn"), queries("lib/third/kitShirts.drift", "worn"),
  queries("lib/db/cup__2-draw.drift", "drawn"), queries("lib/db/Stadium.drift", "seats"), queries("lib/db/.drift", "none"), queries("lib/db/player.sql", "all"), queries("lib/db/player.drift.sql", "all"), queries("root.drift", "all"), queries("lib/club_.drift", "all"),
  { path: "lib/db/coach.drift", language: "dart", functions: [method("all", 1, ["db.clubDrift.all"])] },
  {
    path: "lib/store.dart",
    functions: [method("load", 1, ["_db.matchReportDrift.playedMatches", "matchReportDrift.goals_2", "matchReportDrift.goals_2", "matchReportDrift.missing", "matchReportDrift.playedMatches.get", "db.MatchReportDrift.playedMatches", "matchreportDrift.playedMatches", "matchReportDrift.", "matchReportDrift.Odd", "my-matchReportDrift.playedMatches"])],
    classes: [klass("ClubStore", 20, [method("all", 21, ["this.db.clubDrift.all", "clubDrift.all", "db.kitShirtsDrift.worn", "cup2DrawDrift.drawn", "stadiumDrift.seats", "StadiumDrift.seats", "Drift.none", "playerDrift.all", "coachDrift.all", "rootDrift.all", "club_Drift.all", "clubDrift.all\n"])])],
  },
  { path: "lib/other.sql", functions: [method("run", 1, ["clubDrift.all"])] },
];

const asked = (worlds) => ({ files: worlds, ask: [["dispatch", ["drift-query.dart"]]] });
export const dispatchWorlds = [asked(files), asked(files.filter((file) => !file.path.endsWith(".drift")))];
