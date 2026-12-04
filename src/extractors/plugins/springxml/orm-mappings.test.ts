import { describe, it, expect } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { parseSource } from "../../../parsers/parser-manager.js";
import { JavaKotlinExtractor } from "../java-kotlin/functions-classes.js";
import { ormMappingFunctions } from "./orm-mappings.js";

const XML = `<entity-mappings version="2.1">
  <named-query name="club.matches"><query>select m from Match m</query></named-query>
  <entity class="com.example.league.Player">
    <named-native-query name="player.retired" result-class="com.example.league.Player"><query>SELECT * FROM players</query></named-native-query>
  </entity>
</entity-mappings>`;

describe("ormMappingFunctions", () => {
  it("states a mapping file's queries and their entity as markers, with no decorator", () => {
    const fns = ormMappingFunctions(XML.split("\n"));
    expect(fns.map((f) => f.decorators)).toEqual([[], []]);
    expect(fns[0]!.markers).toEqual(['NamedQuery(name = "club.matches", query = "select m from Match m")']);
    expect(fns[1]!.markers).toEqual([
      'NamedNativeQuery(name = "player.retired", query = "SELECT * FROM players", resultClass = Player.class)',
      '@entity("Player")',
    ]);
  });

  it("leaves a real Java @Entity class a decorator", async () => {
    const src = "package x;\n@Entity\n@NamedQuery(name = \"club.all\", query = \"select c from Club c\")\nclass Club {}\n";
    const tree = await parseSource(src, "java" as any, "Club.java");
    const club = new JavaKotlinExtractor().extractClasses(tree, src).find((c) => c.name === "Club")!;
    expect(club.decorators).toEqual(expect.arrayContaining(["Entity"]));
    expect(club.decorators.some((d) => d.startsWith("NamedQuery("))).toBe(true);
    expect(club.markers ?? []).not.toContain("Entity");
  });
});
