import { readFileSync } from "node:fs";
import { FILES } from "../../link-plugins/tests/answers.mjs";
import { SHARED_TYPES } from "../../link-plugins/tests/written-types.mjs";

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

export const worlds = [
  {
    files: [{ path: "src/path.ts" }, { path: "src/club.js" }, { path: "assert.js" }],
    ask: [["importedFile", FILES, SOURCES], ["standardImport", FILES, SOURCES], ["foreignImportTarget", FILES, SOURCES], ["standardImport", ["src/path.ts"], BUILTINS]],
  },
  { files: [{ path: "src/club.js" }], ask: [["importKey", ["npm"], [...SOURCES, "@league", "@league/", "@league/kit", "@League/Kit/pads", "@/clubs", "@", "~", "~/clubs", "~league", ".", "..", "./club", "/club", "Kit/pads", "kit//pads", "node:fs", "KÜCHE/pan", "kit.js"]]] },
  { files: [{ path: "kits.js" }, { path: "kits.ts" }], ask: [["collectionElementOf", ["javascript", "typescript"], SHARED_TYPES, [null]]] },
];
