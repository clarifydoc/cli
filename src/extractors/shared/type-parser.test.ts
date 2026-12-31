import { beforeAll, describe, expect, it } from "vitest";
import { ensureLanguagesLoaded } from "../registry.js";
import { parseTypeRefs, stripTypeModifiers } from "./type-parser.js";

describe("the types a declaration names", () => {
  const names = (type: string, language: Parameters<typeof parseTypeRefs>[1]): string[] => parseTypeRefs(type, language).map((r) => r.typeName);

  it("reads a path from the top level by the class it names, in a type argument too", () => {
    expect(names("::Club", "ruby")).toEqual(["Club"]);
    expect(names("::Club&", "cpp")).toEqual(["Club"]);
    expect(names("::std::collections::HashMap<::std::string::String, Player>", "rust")).toContain("Player");
  });

  it("reads a name of any script whole, never its ASCII part", () => {
    expect(names("Clubé", "python")).toEqual(["Clubé"]);
    expect(names("list[league.Clubé]", "python")).toContain("Clubé");
    expect(names("Clubé?", "csharp")).toEqual(["Clubé"]);
  });

  it("reads a list whose `!` says that it is never null", () => {
    for (const type of ["[Club]!", "[Club!]!", "[[Club!]!]!"]) expect(names(type, "graphql"), type).toEqual(["Club"]);
    expect(names("[Club]!", "swift")).toEqual(["Club"]);
    expect(names("!", "graphql")).toEqual([]);
    // The type of what does not return.
    for (const type of ["!", "fn() -> !", "fn()->!"]) expect(stripTypeModifiers(type, "rust")).toBe(type);
  });

  describe("in a tuple", () => {
    beforeAll(() => ensureLanguagesLoaded(["swift", "csharp"]));

    it("names each element's type and no label, where the language's plugin reads its tuples", () => {
      expect(names("(home: Player, judge: Referee)", "swift")).toEqual(["Player", "Referee"]);
      expect(names("[(player: Player, minute: Int)]?", "swift")).toEqual(["Player"]);
      expect(names("(home: Player?, benches: [Bench], done: (Club) -> Void)?", "swift")).toEqual(["Player", "Bench"]);
      expect(names("(Player home, List<Referee> judges)?", "csharp")).toContain("Referee");
      expect(names("(Player home, List<Referee> judges)?", "csharp")).toContain("Player");
    });

    it("leaves one type in parentheses as it was", () => {
      expect(names("(Player)", "swift")).toEqual(["Player"]);
      expect(names("(any Player)?", "swift")).toEqual(parseTypeRefs("any Player", "swift").map((r) => r.typeName));
    });
  });
});
