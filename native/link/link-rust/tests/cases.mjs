import { FILES } from "../../link-plugins/tests/answers.mjs";

/** A workspace: crates by their package, by their folder and by the end of their name, and a crate in each folder of extra ones. */
const garage = [
  {
    path: "crates/garage/src/lib.rs",
    imports: [["self", "tools", "bay", "parts", "tests"], ["club_kit::cars", "cars"], ["crate::tools::*", "*"], ["./doors/gate.rs", "gate_"], ["self", "fleet"]],
    functions: ["open", "pitch::helper"],
  },
  {
    path: "crates/garage/src/tools.rs",
    imports: [["self", "wrench"], ["self::wrench::Torque", "Torque"], ["wrench::*", "*"], ["crate::bay::raise", "raise"]],
    functions: ["tighten", "pitch::helper", "bench::vice::helper"],
  },
  { path: "crates/garage/src/tools/wrench.rs", imports: [["super", "tighten"], ["super::super::bay", "lift"]], functions: ["turn"], classes: ["Torque"] },
  { path: "crates/garage/src/bay/mod.rs", imports: [["self", "lift"], ["lift::*", "*"], ["super::tools::tighten", "tighten"], { source: "self::lift::raise", specifiers: ["hoist"], aliases: { hoist: "raise" } }] },
  { path: "crates/garage/src/bay/lift.rs", functions: ["raise"], imports: [{ source: "crate::tools", specifiers: ["tools"], isType: true }, ["super", "*"]] },
  // loaded by a path: its children lie beside it
  { path: "crates/garage/src/doors/gate.rs", imports: [["self", "hinge", "gate"], ["self::hinge::*", "*"], ["hinge::Hinge", "Hinge"]] },
  { path: "crates/garage/src/doors/hinge.rs", classes: ["Hinge"], functions: ["swing"] },
  { path: "crates/garage/src/doors/gate/lock.rs", functions: ["swing"] },
  // `fleet` declares one of the two files in its folder by a path
  { path: "crates/garage/src/fleet.rs", imports: [["./fleet/van.rs", "van"], ["./fleet/none.rs", "none"], ["../src/tools.rs", "again", "van"]], functions: ["count"] },
  { path: "crates/garage/src/fleet/van.rs", imports: [["super", "count"]], functions: ["load"] },
  { path: "crates/garage/src/fleet/bus.rs", imports: [["super", "count"]], functions: ["load"] },
  // a module folder of the crate, no folder of extra crates
  { path: "crates/garage/src/tests/mod.rs", imports: [["self", "support"], ["super", "*"]] },
  { path: "crates/garage/src/tests/support.rs", functions: ["setup"] },
  { path: "crates/garage/src/parts/mod.rs", imports: [["club_kit", "*"], ["club_kit::cars::Car", "Car"]] },
  { path: "crates/garage/src/parts/bolt.rs", functions: ["fix"] },
  { path: "crates/garage/tests/service.rs", imports: [["self", "support"], ["garage", "*"]] },
  { path: "crates/garage/tests/support/mod.rs", imports: [["self", "auth"]] },
  { path: "crates/garage/tests/support/auth.rs", functions: ["login"] },
  { path: "crates/garage/benches/speed/main.rs", imports: [["self", "lap"]] },
  { path: "crates/garage/benches/speed/lap.rs", functions: ["run"] },
  { path: "crates/club-kit/src/lib.rs", imports: [["self", "cars"], ["cars::*", "*"], ["self", "self"]], functions: ["kick"] },
  { path: "crates/club-kit/src/cars.rs", classes: ["Car"], functions: ["drive"] },
  { path: "crates/clubs/src/main.rs", imports: [["self", "referee"]] },
  { path: "crates/clubs/src/referee.rs", functions: ["whistle"] },
  { path: "crates/api/api_utils/src/lib.rs", functions: ["ping"] },
  { path: "crates/api/utils/src/lib.rs", functions: ["ping"] },
  { path: "home/stadium/src/lib.rs" },
  { path: "away/stadium/src/lib.rs" },
];

const PATHS = [
  ...["crate", "crate::", "crate::tools", "crate::tools::wrench", "crate::tools::wrench::Torque", "crate::tools::tighten", "crate::bay", "crate::bay::lift", "crate::bay::lift::*", "crate::bay::*"],
  ...["crate::tools::pitch", "crate::tools::pitch::*", "crate::tools::bench::vice", "crate::tools::bench", "crate::tools.wrench", "crate.tools", "crate::none", "crate::none::deeper", "crate::cars", "crate::cars::Car"],
  ...["crate::parts::Car", "crate::parts::bolt", "crate::parts::bolt::fix", "crate::doors::gate", "crate::doors::gate::hinge", "crate::gate_", "crate::tests::support", "crate::support::auth", "crate::fleet::van", "crate::*"],
  ...["self", "self::", "self::wrench", "self::lift::raise", "self::hinge", "self::none", "self::self", "super", "super::", "super::tools", "super::super", "super::super::tools", "super::super::super::super", "super::fleet"],
  ...["super::*", "tools", "wrench", "hinge", "hinge::Hinge", "lift::*", "gate", "van", "*", "", "::", "::club_kit", "club_kit", "club_kit::cars", "club_kit::cars::Car", "club_kit::*", "club-kit", "club-kit::cars"],
  ...["league_clubs::referee", "league-clubs::referee::whistle", "clubs", "clubs::referee", "league_api_utils", "league_api_utils::ping", "old_utils", "utils::x", "_utils", "api_utils_", "stadium", "old_stadium::seat", "serde::Serialize"],
  ...["./doors/gate.rs", "./doors/gate.rs::hinge", "./doors/gate.rs::hinge::Hinge", "./doors/gate.rs::gate::lock", "./doors/gate.rs::*", "./doors/none.rs", "./fleet/van.rs", "../src/tools.rs", "../../../../src/tools.rs", "./", ".", "..", "./tools.rs::wrench", ".tools"],
  ...["crate:::tools", "crate::::tools", "crate::tools::", "self.wrench", "Crate::tools", "crate::Tools", "crate::tools ::wrench"],
];
const NAMES = [null, "", "wrench", "Torque", "tighten", "raise", "hinge", "helper", "Car", "*"];
const SOME = ["crates/garage/src/lib.rs", "crates/garage/src/tools.rs", "crates/garage/src/bay/lift.rs", "crates/garage/tests/service.rs", "crates/clubs/src/main.rs"];

/** Folders with other characters, a crate at the root, and files that lie in no crate. */
const odd = [
  { path: "src/main.rs", imports: [["self", "club", "köln"]], functions: ["main"] },
  { path: "src/club.rs", functions: ["İzmir", "goal::ß"] },
  { path: "src/köln.rs", functions: ["tor"] },
  { path: "crates/küche/src/lib.rs", functions: ["kochen"] },
  { path: "crates/\u{1f697}/src/lib.rs", functions: ["drive"] },
  { path: "crates/\u{1f698}/src/lib.rs", functions: ["drive"] },
  { path: "crates/two\nlines/src/lib.rs", functions: ["drive"] },
  { path: "crates/two\nlines/deep-end/src/lib.rs", functions: ["drive"] },
  { path: "crates/a.b/src/lib.rs", functions: ["dot"] },
  { path: "build.rs", imports: [["self", "helper"]] },
  { path: "helper.rs", functions: ["help"] },
  { path: "helper/kit.rs", functions: ["help"] },
  { path: "tools/kit.rs", imports: [["self", "mod"]] },
  { path: "tools/mod.rs" },
  { path: "tests.rs", imports: [["self", "helper"], ["./tests/x.rs", "x"]] },
  { path: "tests/x.rs", imports: [["self", "y"], ["super", "x"]] },
  { path: "tests/y.rs", imports: [["super", "x"]] },
];
const ODD_PATHS = [
  ...["crate::club", "crate::köln", "crate::köln::tor", "self::köln", "küche", "küche::kochen", "k\u{fc}che", "ku\u{308}che", "old_küche", "\u{1f697}", "\u{1f698}::x", "alt_\u{1f697}", "\u{1f699}", "two\nlines", "deep_end", "deep-end", "very_deep_end"],
  ...["a.b", "a_b", "crate::goal", "crate::club::goal", "helper", "helper::kit", "crate::helper", "self::helper", "super", "super::super", "super::helper", "super::x", "super::y", "crate::x", "crate::tests::x", "self", "mod", "tools::kit"],
  ...["./tests/x.rs", "./tests/x.rs::y", "../helper.rs", "./src/../helper.rs", "./src//club.rs"],
];

/** Items handed on from module to module: further than they are followed, under another name, to a child or a crate. */
const league = [
  { path: "league/src/lib.rs", imports: [["self", "first", "rows"], ["first::kick", "kick"], ["rows::sweep", "sweep"], ["kit::pad", "pad"]] },
  { path: "league/src/first.rs", imports: [["crate::second::kick", "kick"], ["self", "kit"], ["kit::pad", "pad"]] },
  { path: "league/src/first/kit.rs", functions: ["pad"] },
  { path: "league/src/second.rs", imports: [["crate::third::kick", "kick"], ["kit::pad", "pad"]] },
  { path: "league/src/third.rs", imports: [["crate::fourth::kick", "kick"]] },
  { path: "league/src/fourth.rs", imports: [["crate::fifth::kick", "kick"]] },
  { path: "league/src/fifth.rs", imports: [["crate::sixth::kick", "kick"]] },
  { path: "league/src/sixth.rs", functions: ["kick"] },
  { path: "league/src/rows.rs", imports: [{ source: "crate::rows::seat::brush", specifiers: ["sweep"], aliases: { sweep: "brush" } }, ["./rows/seat/mod.rs", "seat"]] },
  { path: "league/src/rows/seat/mod.rs", functions: ["brush", "sweep"], imports: [["super", "sweep"]] },
  { path: "kit/src/lib.rs", functions: ["pad"] },
  { path: ".rs" },
  { path: "bay/lift.rs" },
];
const LEAGUE_PATHS = [
  ...["crate", "crate::first", "crate::second", "crate::third", "crate::fourth", "crate::fifth", "crate::rows", "crate::rows::seat", "crate::first::pad", "crate::second::pad", "crate::first::kit::pad"],
  ...["crate::first::kick", "crate::rows::sweep", "super", "super::super", "super::super::x", "super::super::super", "kit", "seat", "first::kit"],
];

/** Folders with a root file of every kind, two globs that bring names, twin crates and folders of extra crates below no `src/`. */
const cup = [
  { path: "crates/cup/src/lib.rs", imports: [["self", "draw", "round", "table"], ["draw::*", "*"], ["round::*", "*"]] },
  { path: "crates/cup/src/main.rs", functions: ["start"] },
  { path: "crates/cup/src/mod.rs" },
  { path: "crates/cup/src/draw.rs", functions: ["seed", "pitch::seed"] },
  { path: "crates/cup/src/round.rs", functions: ["pair"] },
  { path: "crates/cup/src/table/mod.rs", functions: ["sort"] },
  { path: "crates/cup/src/table/main.rs", functions: ["sort"] },
  { path: "home/club_shop/src/lib.rs" },
  { path: "away/club-shop/src/lib.rs" },
  { path: "crates/shop/src/lib.rs", functions: ["sell"] },
  { path: "kit/lib.rs" },
  ...["tests", "benches", "examples"].flatMap((folder) => [
    { path: `kit/${folder}/wash.rs`, imports: [["self", "iron"]] },
    { path: `kit/${folder}/iron.rs`, functions: ["press"] },
    { path: `kit/${folder}/deep/examples/fold.rs`, imports: [["self", "pack"]] },
    { path: `kit/${folder}/deep/examples/pack.rs`, functions: ["press"] },
  ]),
];
const CUP_PATHS = [
  ...["crate", "crate::draw", "crate::draw::pitch", "crate::round", "crate::table", "crate::iron", "crate::pack", "crate::deep::examples::pack", "self::iron", "super", "super::super", "iron", "pack"],
  ...["cup", "cup::draw", "club_shop", "old_club_shop", "shop::sell", "league_shop"],
];

/** Where one rule alone decides: what the file above the last `super` declares, a sibling that imports its own path, a module written twice. */
const bay = [
  { path: "club/src/lib.rs", imports: [["self", "bay"]] },
  { path: "club/src/bay.rs", imports: [["self", "lift"]] },
  { path: "club/src/bay/lift.rs", imports: [["self", "motor"]] },
  { path: "club/src/bay/lift/motor.rs" },
];
const doors = [
  { path: "club/src/lib.rs" },
  { path: "club/src/doors/gate.rs", imports: [["crate::doors::hinge", "hinge"]] },
  { path: "club/src/doors/hinge.rs" },
];
const twice = [{ path: "club/src/lib.rs" }, { path: "club/src/bay.rs" }, { path: "club/src/bay/mod.rs" }];

export const worlds = [
  {
    files: garage,
    packages: [
      ["cargo", "garage", "crates/garage"],
      ["cargo", "club-kit", "crates/club-kit"],
      ["cargo", "league-clubs", "crates/clubs"],
      ["cargo", "utils", "crates/none"],
      ["cargo", "stadium", "home/stadium"],
      ["cargo", "stadium", "away/stadium"],
      ["cargo", "serde", "crates/garage", true],
    ],
    ask: [
      ["childModules", FILES],
      ["resolveImport", FILES, PATHS, NAMES],
      ["importConfinement", SOME, PATHS],
      ["importedItemName", SOME, PATHS, ["helper", "Torque", "ping"], ["crates/garage/src/tools.rs", "crates/garage/src/lib.rs"]],
    ],
  },
  // without the sub-projects a crate is known by its folder alone
  { files: garage, ask: [["resolveImport", SOME, PATHS, [null, "helper"]], ["importConfinement", SOME, PATHS]] },
  {
    files: odd,
    packages: [["cargo", "kit", ""], ["cargo", "old-küche", "crates/küche"]],
    ask: [
      ["childModules", FILES],
      ["resolveImport", FILES, ODD_PATHS, [null, "İzmir", "x"]],
      ["importConfinement", FILES, ["crate::club", "crate::köln::x", "crate::x::y", "crate::helper"]],
      ["importedItemName", ["src/main.rs"], ODD_PATHS, ["ß"], ["src/club.rs", "src/köln.rs"]],
    ],
  },
  {
    files: league,
    packages: [["cargo", "league", "league"], ["cargo", "kit", "kit"]],
    ask: [["childModules", FILES], ["resolveImport", FILES, LEAGUE_PATHS, [null, "kick", "sweep", "pad"]], ["importConfinement", FILES, LEAGUE_PATHS]],
  },
  {
    files: cup,
    ask: [
      ["childModules", FILES],
      ["resolveImport", FILES, CUP_PATHS, [null, "seed", "pair", "press"]],
      ["importConfinement", FILES, CUP_PATHS],
      ["importedItemName", ["crates/cup/src/round.rs"], CUP_PATHS, ["seed", "pair"], ["crates/cup/src/draw.rs", "crates/cup/src/round.rs"]],
    ],
  },
  { files: bay, ask: [["resolveImport", FILES, ["super", "super::super", "super::super::lift"], [null]]] },
  { files: doors, ask: [["resolveImport", FILES, ["hinge", "hinge::Hinge", "crate::doors::hinge"], [null]]] },
  { files: twice, ask: [["resolveImport", FILES, ["crate::bay", "bay"], [null]]] },
];
