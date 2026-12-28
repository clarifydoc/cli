import { FILES } from "../../link-plugins/tests/answers.mjs";

const files = [
  { path: "match.gd" },
  { path: "club/match.gd" },
  { path: "club/scripts/player.gd" },
  { path: "club/scripts/kit/shirt.gd" },
  { path: "garage/scripts/player.gd" },
  { path: "garage/bay/car.gd" },
  { path: "garage/bay/car.tscn", language: "gdscript" },
  { path: "scripts/keeper.gd" },
];

/** From the folder of the project and from the importing file, above the root too; scenes, near misses and what no file is. */
const SOURCES = [
  ...["res://match.gd", "res://scripts/player.gd", "res://scripts/kit/shirt.gd", "res://bay/car.gd", "res://bay/car.tscn", "res:///match.gd", "res:////scripts/keeper.gd", "res://club/match.gd", "res://none.gd", "res://", "res://../match.gd"],
  ...["match.gd", "./match.gd", "../match.gd", "../../match.gd", "../../../../match.gd", "kit/shirt.gd", "scripts//player.gd", "../bay/car.gd", "../bay/car.tscn", "/match.gd", "player.gd", "player", "player.GD", "match.gd\n", ".gd", "", "user://match.gd"],
];

export const worlds = [{ files, ask: [["resolveImportByFiles", FILES, SOURCES, [null, "Match"]]] }];
