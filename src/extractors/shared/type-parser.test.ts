import { describe, expect, it } from "vitest";
import { parseTypeRefs } from "./type-parser.js";

describe("the types a declaration names", () => {
  const names = (type: string, language: Parameters<typeof parseTypeRefs>[1]): string[] => parseTypeRefs(type, language).map((r) => r.typeName);

  it("reads a path from the top level by the class it names, in a type argument too", () => {
    expect(names("::Club", "ruby")).toEqual(["Club"]);
    expect(names("::Club&", "cpp")).toEqual(["Club"]);
    expect(names("::std::collections::HashMap<::std::string::String, Player>", "rust")).toContain("Player");
  });
});
