import { dispatchWorlds } from "./dispatch.mjs";
import { IMPORT_SOURCES } from "../../link-plugins/tests/import-sources.mjs";

/** Modules under paths that do not say their name, nested ones, namesakes near and far, and one that another language declares. */
const files = [
  { path: "lib/league.ex", classes: ["League"] },
  { path: "lib/league/clubs.ex", classes: ["League.Clubs", "Report", "Table.Row"] },
  { path: "lib/league/clubs/match_report.ex", classes: ["League.Clubs.MatchReport"] },
  { path: "lib/league/audit/repo.ex", classes: ["League.Audit.Repo"] },
  { path: "lib/league/repo.ex", classes: ["League.Repo", "Inner"] },
  { path: "apps/one/lib/kit.ex", classes: ["Kit", "Pads"] },
  { path: "apps/two/lib/kit.ex", classes: ["Kit", "Pads"] },
  { path: "apps/two/test/kit_test.exs", classes: ["KitTest", "Kit"] },
  { path: "apps/two/lib/deep/user.ex", classes: ["Two.User"], functions: ["Helper"] },
  { path: "priv/cup.rb", language: "ruby", classes: ["Cup", "Tie"] },
  { path: "lib/cup.ex", classes: ["Cup.Tie", "Seed_2"] },
  { path: "main.exs", classes: ["Main", "League.Clubs"] },
];
const ELIXIR = files.map((file) => file.path).filter((path) => !path.endsWith(".rb"));

const MODULES = [
  ...["League", "League.Clubs", "League.Clubs.MatchReport", "MatchReport", "League.Repo", "Repo", "League.Audit.Repo", "League.Clubs.Report", "League.Clubs.Table.Row", "League.Clubs.Table", "League.Repo.Inner"],
  ...["Kit", "Kit.Pads", "KitTest", "KitTest.Kit", "Two.User", "Two.User.Helper", "Helper", "Cup", "Cup.Tie", "Tie", "Seed_2", "Main", "Main.League.Clubs", "Ecto.Query", "Ecto"],
  ...["", ".", "League.", ".League", "League..Clubs", "league", "League.clubs", ":league", "League.Clubs\n", "League Clubs", "League.Über", "Über", "League.{Clubs, Repo}", "__MODULE__.Clubs", "2League"],
];

export const worlds = [
  { files, ask: [["resolveImport", ELIXIR, MODULES, [null, "Report"]], ["importKey", ["hex"], IMPORT_SOURCES]] },
  ...dispatchWorlds,
];
