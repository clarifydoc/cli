import { dispatchWorlds } from "./dispatch.mjs";
import { FILES } from "../../link-plugins/tests/answers.mjs";
import { IMPORT_SOURCES } from "../../link-plugins/tests/import-sources.mjs";

const at = (name, line, endLine, more) => ({ name, line, endLine, ...more });

/** Bodies in bodies, a compact path, a name from the top, and bodies that share a line or all of them. */
const files = [
  {
    path: "app/models/report.rb",
    classes: [
      at("Cup", 1, 40),
      at("League::Report", 2, 20),
      at("Row", 3, 10),
      at("::Report", 11, 15),
      at("Line", 12, 13),
      at("Table", 22, 30, { fromTopLevel: true }),
      at("Cell", 23, 24),
      at("Garage", 50, 60),
    ],
  },
  { path: "app/models/one_line.rb", classes: [at("Car", 1, 1), at("Wheel", 1, 1), at("Kit", 1, 9), at("Boot", 1, 5), at("Lace", 2, 5), at("Sole", 2, 5), at("Tip", 3, 3)] },
  // A body that begins inside another one and ends behind it, and the outer one listed last.
  { path: "app/models/crossed.rb", classes: [at("Away", 5, 12), at("Goal", 6, 7), at("Home", 1, 8), at("Home", 20, 28), at("Goal", 21, 22)] },
  { path: "app/models/empty.rb" },
];

/** The load path of a gem and of an app, namesakes below other directories, and a directory beside the file of its name. */
const required = [
  ...["lib/league.rb", "lib/league/club.rb", "lib/league/cup/tie.rb", "app/lib/league/club.rb", "app/models/match.rb", "app/models/league/club.rb", "app/match.rb"],
  ...["spec/spec_helper.rb", "spec/models/match_spec.rb", "spec/support/kit.rb", "engines/cup/lib/cup.rb", "engines/cup/spec/spec_helper.rb", "engines/cup/lib/pads.rb"],
  ...["tools/pads.rb", "tools/xpads.rb", "tools/deep/seed.rb", "main.rb", "Rakefile", "tools/seed.py", "tools/v1.2/garage-door.rb", "tools/tie.rb.rb"],
].map((path) => ({ path, language: path.endsWith(".py") ? "python" : "ruby" }));

const REQUIRES = [
  ...["league", "league.rb", "league/club", "league/club.rb", "club", "cup/tie", "tie", "tie.rb", "tie.rb.rb", "match", "models/match", "spec_helper", "support/kit", "kit", "pads", "xpads", "seed", "deep/seed"],
  ...["./club", "./league/club", "./match", "./kit", "./spec_helper", ".", "./", "..", "../", ".rb", "./.rb", "././club", "../support/kit", "../match", "../../lib/league", "../../../main", "../../../../main", "../models/../match"],
  ...["", "/lib/league", "json", "active_record/railtie", "garage-door", "v1.2/garage-door", "league club", "league/club\n", "küche", "league\\club", "lib/league", "main", "Rakefile", "seed.py", "League", "league//club", "league/"],
];
const RUBY = required.map((file) => file.path).filter((path) => !path.endsWith(".py"));

/** An application, an engine in it and a library: constants named as types, by calls and by what a class extends. */
const loaded = [
  {
    path: "app/models/cup/round.rb",
    classes: [
      { name: "Cup::Round", extends: "ApplicationRecord", implements: ["Drawable", "::Club"], methods: [{ name: "draw", calls: ["Tie.new", "shuffle", "XGModel.find"] }] },
      { name: "::Kit", methods: [] },
    ],
    functions: [{ name: "report", calls: ["Club::MatchReport.build", " Seed::pick", "Cup::Round.first"] }],
    typeReferences: ["Pitch", "Club", "Array[Boot]", "Lib2Go"],
  },
  { path: "app/jobs/plain.rb", functions: [{ name: "run", calls: ["Tie.new", "Round.new", "Cup.new"] }] },
  // A name with one colon too many keeps it in its last part, so the class is open in `League`.
  { path: "app/jobs/colons.rb", classes: [{ name: "League:::Club", methods: [{ name: "run", calls: ["Tie.new"] }] }] },
  { path: "app/models/league/tie.rb" },
  { path: "lib/empty.rb" },
  { path: "lib/draws.rb", classes: [{ name: "Cup", methods: [] }], functions: [{ name: "run", calls: ["Round.new", "Tie.new", "Empty.new"] }] },
  ...["app/models/application_record.rb", "app/models/concerns/drawable.rb", "app/concerns/drawable.rb", "app/models/club.rb", "engines/away/app/models/club.rb", "app/models/club/club.rb"].map((path) => ({ path })),
  ...["app/models/tie.rb", "app/models/cup/tie.rb", "app/models/cup/round/tie.rb", "app/tie.rb", "tie.rb", "spec/tie.rb", "app/models/club/match_report.rb", "app/services/xg_model.rb", "lib/seed.rb", "engines/away/lib/seed.rb"].map((path) => ({ path })),
  ...["glib/seed.rb", "lib/pitch.rb", "lib/deep/pitch.rb", "lib/array.rb", "lib/boot.rb", "lib/lib2_go.rb", "app/models/kit/pitch.rb"].map((path) => ({ path })),
];
const RECEIVERS = ["club", "match_report", "@match_report", "@@match_report", "@@@match_report", "match__report", "_club", "club_", "club2_v3", "match_2", "Club", "matchReport", "", "@", "club.gate", "2club", "clüb", "club\n"];

export const worlds = [
  { files: loaded, ask: [["autoloadedFiles", FILES], ["typeNamedByReceiver", ["ruby"], RECEIVERS]] },
  { files: required, ask: [["resolveImport", RUBY, REQUIRES, [null, "Club"]]] },
  { files, ask: [["constantPaths", FILES], ["constantNesting", FILES, [0, 1, 2, 3, 5, 6, 9, 12, 21, 23, 40, 41, 55]], ["importKey", ["rubygems"], IMPORT_SOURCES]] },
  ...dispatchWorlds,
];
