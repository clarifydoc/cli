import { readFileSync } from "node:fs";
import { FILES } from "../../link-plugins/tests/answers.mjs";
import { flows } from "./dispatch-flows.mjs";
import { SHARED_TYPES, TUPLES } from "../../link-plugins/tests/written-types.mjs";
import { storeWorlds } from "./dispatch-stores.mjs";
import { worlds as tags } from "./dispatch-tags.mjs";

/** Every name in Node's list, of either side: one that only one of them has is asked for as well. */
const listed = (file, start) => {
  const list = readFileSync(new URL(`../../../../${file}`, import.meta.url), "utf-8").split(start)[1].split("]")[0];
  return [...list.matchAll(/"([^"]+)"/g)].map((name) => name[1]);
};
const BUILTINS = [...new Set([
  ...listed("src/extractors/plugins/javascript/node-builtins.ts", "new Set(["),
  ...listed("native/link/link-javascript/src/imports.rs", "NODE_BUILTINS: &[&str] = &["),
])];

/** Imports of a web page, of Node and of a class of another language; near misses beside them. */
const SOURCES = [
  ...["assert", "assert/strict", "fs/promises", "node:test", "node:club", "node:", "path", "path/", "/path", "Path", "path.js", "./path", "test", "testing", "", "/", "club", "@league/path"],
  ...["@salesforce/apex/ClubController.getClubs", "@salesforce/apex/league.ClubController.getClubs", "@salesforce/apex/league.cup.Clubs.get_1", "@salesforce/apexContinuation/Clubs.load"],
  ...["@salesforce/apex/ClubController", "@salesforce/apex/1Club.get", "@salesforce/apex/Club.get\n", "x@salesforce/apex/Club.get", "@salesforce/apex/Club..get", "@salesforce/apex/league.Klüb.get", "@salesforce/schema/Club.Name"],
];

const reExport = (name, source, sourceName) => ({ name, kind: "re-export", line: 1, source, ...(sourceName ? { sourceName } : {}) });
const literal = (value) => ({ kind: "literal", value });
const bound = (component, prop, line, origin) => ({ component, prop, line, origin });
const used = (name, importSource) => ({ name, importSource, props: [], line: 1 });
const exported = (name) => ({ name, kind: "function", line: 1 });
/** A tag of a namespace: `<UI.Dialog />`. */
const member = (head, name, source, through) => ({ ...used(`${head}.${name}`, null), namespaceMember: { source, member: name, ...(through === undefined ? {} : { through }) } });
const registered = (name, importSource, more) => ({ ...used(name, importSource), global: true, ...more });

const MODULE_FUNCTIONS = ["clubRoutes", "League.clubRoutes", "Cup.clubRoutes", "carRoutes", "default", "League.default", "defaults", ""];

export const worlds = [
  {
    files: [{ path: "src/path.ts" }, { path: "src/club.js" }, { path: "assert.js" }],
    ask: [["importedFile", FILES, SOURCES], ["standardImport", FILES, SOURCES], ["foreignImportTarget", FILES, SOURCES], ["standardImport", ["src/path.ts"], BUILTINS]],
  },
  { files: [{ path: "src/club.js" }], ask: [["importKey", ["npm"], [...SOURCES, "@league", "@league/", "@league/kit", "@League/Kit/pads", "@/clubs", "@", "~", "~/clubs", "~league", ".", "..", "./club", "/club", "Kit/pads", "kit//pads", "node:fs", "KÜCHE/pan", "kit.js"]]] },
  { files: [{ path: "kits.js" }, { path: "kits.ts" }], ask: [["collectionElementOf", ["javascript", "typescript"], SHARED_TYPES, [null]], ["tupleElementsOf", ["javascript", "typescript"], TUPLES]] },
  {
    // The constants of modules, by the import that brings them: those behind more than three modules are not found.
    files: [
      { path: "src/kinds.ts", facts: { exports: [], stringConstants: { CLUB: "club", "Kind.Club": "kind/club", "Kind.Player": "kind/player", default: "own", "default.Cup": "own/cup", "Outer.Kind.Car": "car" } } },
      { path: "src/hand1.ts", facts: { exports: [reExport("CLUB", "./kinds"), reExport("Team", "./kinds", "CLUB"), reExport("Kinds", "./kinds", "Kind"), { name: "Kind", kind: "variable", line: 4 }, reExport("Gone", "./nowhere"), reExport("Gone", "./kinds", "CLUB")] } },
      { path: "src/hand2.ts", facts: { exports: [reExport("*", "./empty"), reExport("*", "./hand1")] } },
      { path: "src/hand3.ts", facts: { exports: [reExport("*", "./hand2")] } },
      { path: "src/hand4.ts", facts: { exports: [reExport("*", "./hand3")] } },
      { path: "src/empty.ts", facts: { exports: [reExport("*", "./empty"), reExport("CLUB", "")] } },
      {
        path: "src/page.ts",
        imports: [
          { source: "./hand2", specifiers: ["Type"], isType: true },
          { source: "./kinds", specifiers: ["CLUB", "Kind", "Outer"], executes: true },
          ["./hand1", "CLUB", "Team", "Kinds", "Kind", "Gone"],
          { source: "./kinds", specifiers: ["Renamed", "Own"], aliases: { Renamed: "Kind", Own: "CLUB" } },
          { source: "./kinds", specifiers: ["all"], isNamespace: true },
          { source: "./hand2", specifiers: ["two"], isNamespace: true },
          { source: "./hand3", specifiers: ["three"], isNamespace: true },
          { source: "./hand4", specifiers: ["four"], isNamespace: true },
          { source: "./kinds", specifiers: ["Whole"], isDefault: true },
          ["league-kit", "Kit"],
          ["./empty", "Nothing"],
        ],
        facts: { stringConstants: { HERE: "here", "Mine.Club": "mine", EMPTY: "" } },
      },
    ],
    ask: [["constantValue", ["src/page.ts"], ["HERE", "Mine.Club", "EMPTY", "Mine", "CLUB", "Team", "Kinds.Club", "Kinds.Car", "Kind.Club", "Gone", "Renamed.Player", "Renamed", "Own", "all", "all.CLUB", "all.Kind.Club", "all.Outer.Kind.Car", "two.CLUB", "two.Kinds.Player", "three.CLUB", "four.CLUB", "four.Kinds.Club", "Whole", "Whole.Cup", "Kit.Club", "Nothing", "Type.Club", "Outer.Kind.Car", "", ".", "all.", "unknown.Club"]]],
  },
  {
    // The users of components: imports of their own before what the app registers, and that before what Nuxt finds.
    files: [
      { path: "web/nuxt.config.ts", project: "web" },
      { path: "web/components/club/ClubCard.vue", project: "web" },
      { path: "web/components/club/index.vue", project: "web" },
      { path: "web/components/index.vue", project: "web" },
      { path: "web/components/player/team-sheet/Line.vue", project: "web" },
      { path: "web/components/garage/Line.vue", project: "web" },
      { path: "web/shared/Picker.vue", project: "web", imports: [["../kinds", "Kind"]], facts: { componentName: "MatchPicker" } },
      { path: "web/shared/Nameless.vue", project: "web" },
      { path: "web/shared/Badge.vue", project: "web", facts: { propBindings: [bound("picker", "kind", 3, { kind: "prop", name: "shade" })], subComponents: [used("Picker", "./Picker.vue")] } },
      { path: "web/kinds.ts", project: "web", facts: { exports: [], stringConstants: { "Kind.Club": "club" } } },
      {
        path: "web/main.ts", project: "web",
        facts: { subComponents: [registered("ClubBadge", "./shared/Badge.vue"), registered("card", "./shared/Picker.vue", { registeredByName: true }), registered("other", "./shared/Nameless.vue", { registeredByName: true }), registered("Twice", "./shared/Badge.vue"), registered("twice", "./shared/Picker.vue"), registered("Lost", "./shared/Lost.vue"), registered("Bare", null), registered("Same", "./shared/Badge.vue"), registered("same", "./shared/Badge.vue"), registered("Line", "./shared/Badge.vue")] },
      },
      {
        path: "web/pages/match.vue", project: "web",
        imports: [["../kinds", "Kind"]],
        facts: {
          subComponents: [used("ClubBadge", null), used("Picker", "../shared/Nameless.vue"), used("picker", "../shared/Picker.vue"), registered("Badge", "../shared/Badge.vue")],
          propBindings: [
            bound("match-picker", "kind", 4, literal("cup")), bound("MatchPicker", "kind", 5, literal("cup")), bound("MatchPicker", "kind", 5, literal("cup")), bound("Picker", "kind", 6, { kind: "constant", ref: "Kind.Club" }),
            bound("club-badge", "shade", 7, literal("league")), bound("ClubBadge", "shade", 8, literal("cup")), bound("Badge", "shade", 9, literal("badge")), bound("ClubCard", "kind", 10, literal("card")),
            bound("ClubCard", "size", 11, { kind: "constant", ref: "Kind.Gone" }), bound("ClubCard", "wide", 12, { kind: "param", name: "wide" }), bound("Unknown", "kind", 13, literal("lost")), bound("line", "shade", 14, literal("line")),
          ],
          unreadPropBindings: [{ component: "ClubCard", prop: "kind", line: 10 }, { component: "Unknown", prop: "kind", line: 11 }],
        },
      },
      { path: "web/pages/cup.vue", project: "web", facts: { unreadPropBindings: [{ component: "ClubBadge", prop: "tone", line: 2 }] } },
      { path: "app/components/ClubCard.vue", project: "app" },
      { path: "app/pages/match.vue", project: "app", facts: { propBindings: [bound("ClubCard", "kind", 3, literal("app"))] } },
    ],
    ask: [
      ["globalComponent", ["clubbadge", "ClubBadge", "matchpicker", "card", "other", "twice", "lost", "bare", "same", "line", "badge"]],
      ["autoImportedComponent", ["web", "app", ""], ["clubcard", "clubclubcard", "club", "index", "line", "playerteamsheetline", "garageline", "clubindex"]],
      ["propLiterals", ["web/shared/Picker.vue", "web/shared/Badge.vue", "web/components/club/ClubCard.vue", "app/components/ClubCard.vue", "web/shared/Nameless.vue"], ["kind", "shade", "size", "wide", "tone"]],
      ["recordChoice", ["web/shared/Picker.vue", "web/shared/Badge.vue", "web/components/club/ClubCard.vue"], ["kind", "shade", "size"], [
        ["'club'", "'cup'"], ["'cup'", "'player'", "'cup'"], ["Kind.Club", "Kind.Player"], ["Kind.Club", "'club'", "'cup'"], ["'cup'", "Kind.Gone"], ["cup"], ["'player'"], ["'cup'\n"], ["''", "'"], [],
      ]],
      ["tagKey", ["ClubCard", "club-card", "-Club--Card-", "ÜBER-Klub", ""]],
    ],
  },
  {
    // A prop handed on from one component to the next: up to four levels, and in a ring.
    files: [
      ...[1, 2, 3, 4, 5, 6].map((level) => ({
        path: `src/Level${level}.vue`,
        facts: { subComponents: [used("Next", `./Level${level - 1}.vue`)], propBindings: [bound("Next", "kind", level, { kind: "prop", name: "kind" }), bound("Next", "kind", level + 10, literal(`level ${level}`))] },
      })),
      { path: "src/Level0.vue", facts: { subComponents: [used("Ring", "./Level2.vue")], propBindings: [bound("Ring", "ring", 1, { kind: "prop", name: "kind" })] } },
      { path: "src/RingA.vue", facts: { subComponents: [used("B", "./RingB.vue")], propBindings: [bound("B", "kind", 1, { kind: "prop", name: "kind" }), bound("B", "kind", 2, literal("a"))] } },
      { path: "src/RingB.vue", facts: { subComponents: [used("A", "./RingA.vue")], propBindings: [bound("A", "kind", 1, { kind: "prop", name: "kind" }), bound("A", "kind", 2, literal("b"))] } },
    ],
    ask: [["propLiterals", FILES, ["kind", "ring"]]],
  },
  {
    // What a tag stands for behind a module that only hands it on: a member of a namespace, and a plain import from a barrel.
    files: [
      { path: "src/ui/index.ts", facts: { exports: [
        reExport("ConfirmDialog", "./ConfirmDialog"), reExport("Sheet", "./Sheet.vue", "default"), reExport("Kit", "./Kit.vue", "default"), reExport("Referee", "./people", "Umpire"), reExport("Lost", "./Lost"),
        reExport("*", "./stars"), reExport("*", "./moreStars"), reExport("*", ""), reExport("Forms", "./forms", "*"), reExport("Tables", "./people", "Lists"), reExport("Bare", "./Bare.vue", "default"), exported("Here"),
      ] } },
      { path: "src/ui/ConfirmDialog.tsx", facts: { exports: [exported("ConfirmDialog"), { name: "default", kind: "default", line: 2 }] } },
      { path: "src/ui/Sheet.vue" },
      { path: "src/ui/Kit.vue", facts: { exports: [reExport("default", "./Kits.svelte")] } },
      { path: "src/ui/Kits.svelte", language: "typescript" },
      { path: "src/ui/Bare.vue", facts: { exports: [{ name: "default", kind: "default", line: 1 }] } },
      { path: "src/ui/people.ts", facts: { exports: [exported("Umpire"), reExport("Lists", "./forms/lists", "*"), reExport("People", "./forms", "Dialogs")] } },
      { path: "src/ui/stars.ts", facts: { exports: [exported("Whistle"), exported("Twice"), exported("default"), reExport("Ring", "./moreStars", "Ring")] } },
      { path: "src/ui/moreStars.ts", facts: { exports: [exported("Twice"), reExport("Ring", "./stars", "Ring"), reExport("*", "./deep1"), reExport("*", "./index")] } },
      ...[1, 2, 3, 4, 5].map((level) => ({ path: `src/ui/deep${level}.jsx`, facts: { exports: [exported(`Deep${level}`), reExport("*", `./deep${level + 1}`)] } })),
      { path: "src/ui/forms/index.ts", facts: { exports: [reExport("Dialogs", "./lists", "*"), exported("Field")] } },
      { path: "src/ui/forms/lists.mts", facts: { exports: [exported("Dialog"), exported("Row")] } },
      { path: "src/ui/own.tsx", imports: [["./own", "Own"], ["./index", "Here"]], facts: { exports: [exported("Own")], subComponents: [used("Own", "./own"), used("Here", "./index"), member("ui", "Own", "./own")] } },
      { path: ".ui/hidden.ts", facts: { exports: [reExport("Hidden", "./parts/Hidden")] } },
      { path: ".ui/parts/Hidden.tsx", facts: { exports: [exported("Hidden")] } },
      { path: "main.ts", imports: [["./.ui/hidden", "Hidden"], ["./src/ui", "Sheet"]], facts: { subComponents: [used("Hidden", "./.ui/hidden"), used("Sheet", "./src/ui")] } },
      { path: "src/pages/form.php" },
      {
        path: "src/pages/club.tsx",
        imports: [
          { source: "../ui", specifiers: ["ConfirmDialog"], isType: true }, { source: "../ui", specifiers: ["Whole"], isNamespace: true }, { source: "../ui", specifiers: ["Lazy"], dynamic: true },
          ["../ui", "ConfirmDialog", "Sheet", "Kit", "Lost", "Whistle", "Twice", "Ring", "Deep1", "Deep2", "Deep3", "Deep4", "Forms", "Here", "Bare", "Unknown"],
          { source: "../ui", specifiers: ["Judge", "Dialog"], aliases: { Judge: "Referee", Dialog: "ConfirmDialog" } }, { source: "../ui/stars", specifiers: ["Star", "Whistle"], isDefault: true },
          { source: "../ui/ConfirmDialog", specifiers: ["Confirm", "Other"], isDefault: true }, ["club-kit", "Crest"], ["../ui/deep1", "Deep5"],
        ],
        facts: { subComponents: [
          ...["ConfirmDialog", "Sheet", "Kit", "Lost", "Whistle", "Twice", "Ring", "Deep1", "Deep2", "Deep3", "Deep4", "Forms", "Here", "Bare", "Unknown", "Judge", "Dialog", "Whole", "Lazy", "NotImported"].map((name) => used(name, "../ui")),
          used("Star", "../ui/stars"), used("Confirm", "../ui/ConfirmDialog"), used("Other", "../ui/ConfirmDialog"), used("Crest", "club-kit"), used("Deep5", "../ui/deep1"), used("None", null), used("Empty", ""), registered("Sheet", "../ui"),
          ...["ConfirmDialog", "Sheet", "Referee", "Whistle", "Twice", "Forms.Field", "Forms.Dialogs.Row", "Forms.Row", "Tables.Dialog", "Forms", "Missing", "Missing.Row", "default", "", "Forms.", ".Row", "NoSuchName", "No.Such"].map((name) => member("UI", name, "../ui")),
          member("People", "People.Row", "../ui/people"), member("Forms", "Field", "../ui", "Forms"), member("Forms", "Dialogs.Row", "../ui", "Forms"), member("Forms", "Field", "../ui", "Lost"), member("Forms", "Field", "../ui", "NoSuchModule"),
          member("Forms", "Here", "../ui", ""), member("Kit", "Crest", "club-kit"), { ...member("UI", "ConfirmDialog", "../ui"), importSource: "../ui" }, { ...member("UI", "Whistle", "../ui"), importSource: "" },
        ] },
      },
      { path: "src/app.js", facts: { subComponents: [registered("AppSheet", "./ui"), { ...member("UI", "Sheet", "./ui"), name: "NamedSheet", global: true }] } },
      {
        path: "src/pages/match.vue",
        imports: [["../ui", "ConfirmDialog"]],
        facts: { subComponents: [used("ConfirmDialog", "../ui"), member("UI", "Sheet", "../ui")], propBindings: [bound("ConfirmDialog", "kind", 1, literal("cup")), bound("UI.Sheet", "kind", 2, literal("league")), bound("NamedSheet", "kind", 3, literal("app"))] },
      },
    ],
    ask: [["tagSources", FILES], ["propLiteralsSeen", ["src/ui/ConfirmDialog.tsx", "src/ui/Sheet.vue", "src/ui/index.ts"], ["kind"]], ["propLiterals", ["src/ui/ConfirmDialog.tsx", "src/ui/Sheet.vue", "src/ui/index.ts"], ["kind"]]],
  },
  {
    // Without a barrel among the files a plain import stays as it is, and a namespace is followed all the same.
    files: [
      { path: "src/ui.tsx", facts: { exports: [exported("Badge")] } },
      { path: "src/page.jsx", imports: [["./ui", "Badge"]], facts: { subComponents: [used("Badge", "./ui"), member("UI", "Badge", "./ui"), member("UI", "Badge", "./page")] } },
    ],
    ask: [["tagSources", FILES]],
  },
  { files: [{ path: "src/pages/Club.vue" }, { path: "nuxt.config.mjs" }, { path: "components/Club/Kit.vue" }, { path: "components/kit/Kit.vue" }], ask: [["autoImportedComponent", ["", "web"], ["kit", "clubkit", "kitkit", "club"]]] },
  {
    // The function that a module gives as a whole, by the name that its export states.
    files: ["clubs.js", "clubs.ts"].flatMap((path) => [
      { path, functions: MODULE_FUNCTIONS, facts: { exports: [{ name: "default", kind: "default", line: 1, sourceName: "clubRoutes" }, { name: "carRoutes", kind: "function", line: 2, sourceName: "carRoutes" }] } },
      { path: `whole/${path}`, functions: MODULE_FUNCTIONS, facts: { exports: [{ name: "default", kind: "default", line: 1 }, { name: "default", kind: "default", line: 2, sourceName: "League.clubRoutes" }] } },
      { path: `named/${path}`, functions: MODULE_FUNCTIONS, facts: { exports: [{ name: "default", kind: "function", line: 1, sourceName: "clubRoutes" }] } },
      { path: `none/${path}`, functions: MODULE_FUNCTIONS, facts: { exports: [] } },
    ]),
    ask: [["keepUncalledRoutes", FILES]],
  },
  ...storeWorlds,
  ...flows,
  ...tags,
];
