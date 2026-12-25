import { describe, it, expect } from "vitest";
import "../../registry.js";
import { regexSpecFor } from "../../registry.js";
import type { Language } from "../../../types/analysis.js";
import { blankCode, type BraceLexicon } from "./brace-code.js";
import { blankStringAwareComments } from "./text-scan.js";

/**
 * Characters outside ASCII before a call on the same line. A column counts UTF-16 units, so an emoji is two and half of
 * one (a string cut in its middle) is one; blanking keeps each unit's place.
 */
const PREFIXES: Array<[string, string]> = [
  ["a comment", "/* é🚗 maç */ "],
  ["a comment with an emoji of several parts", "/* 👩🏽‍🚀 */ "],
  ["a string", 'var s = "ağ 🏆"; '],
  ["a string with half of an emoji", 'var s = "🏆\ud83c"; '],
  ["a name", "var maçSayısı = 1; "],
  ["a name past the first 65,536 characters", "var 𝒢ol = 1; "],
];

const LEXICON: BraceLexicon = {
  lineComments: ["//"],
  blockComment: { open: "/*", close: "*/" },
  strings: [{ open: '"', close: '"', escapes: true, multiline: false }],
};

const MASKERS: Array<[string, (text: string) => string]> = [
  ["blankCode", (text) => blankCode(text, LEXICON)],
  ["blankStringAwareComments", (text) => blankStringAwareComments(text, { strings: "blank" })],
];

describe("blanked text keeps the place of what follows a character outside ASCII", () => {
  for (const [name, blank] of MASKERS) {
    it.each(PREFIXES)(`${name}: %s`, (_, prefix) => {
      const source = `// çok 🚗\n${prefix}kick(ball); // 🏆\ngoal();`;
      const blanked = blank(source);
      expect(blanked.length).toBe(source.length);
      expect(blanked.indexOf("kick(ball)")).toBe(source.indexOf("kick(ball)"));
      expect(blanked.indexOf("goal()")).toBe(source.indexOf("goal()"));
      expect(blanked.split("\n").map((line) => line.length)).toEqual(source.split("\n").map((line) => line.length));
    });
  }

  it("leaves nothing of a comment or a string, half an emoji included", () => {
    const source = 'x("é🏆\ud83c"); /* é🚗 */ // 🏆';
    expect(MASKERS.map(([, blank]) => blank(source).replace(/ /g, ""))).toEqual(["x();", 'x("");']);
  });
});

describe("a call after a character outside ASCII has the column of its first unit", () => {
  const calls: Array<[Language, string]> = [
    ["haxe", 'Http.requestUrl("https://clubs.example/api/clubs");'],
    ["dlang", 'requestHTTP("https://clubs.example/api/clubs", (scope req) {});'],
  ];
  for (const [language, call] of calls) {
    it.each(PREFIXES)(`${language}: %s`, (_, prefix) => {
      const lines = ["", prefix + call];
      const rows = (regexSpecFor(language)!.extractDataSources?.(lines, []) ?? []).filter((d) => d.kind === "api-call");
      expect(rows.map((row) => [row.line, row.column])).toEqual([[2, prefix.length]]);
    });
  }
});
