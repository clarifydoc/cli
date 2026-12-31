import { describe, expect, it } from "vitest";
import { extractGraphqlEntities, extractGraphqlRelations, extractGraphqlRoutes } from "./index.js";
import { extractInlineSdlRoutes } from "../javascript/routes/graphql-sdl-inline.js";

/** Each type with its line and its fields: `Club:3 captain Player`. */
function entities(schema: string): string[] {
  return extractGraphqlEntities(schema.split("\n")).map((e) =>
    [`${e.name}:${e.line}`, ...e.properties.map((p) => `${p.name} ${p.type}`)].join(", "),
  );
}

/** Each route with its line and its arguments. */
function routes(schema: string): string[] {
  return extractGraphqlRoutes(schema.split("\n")).map((r) =>
    [`${r.handler}:${r.line}`, ...(r.params ?? []).map((p) => `${p.name} ${p.type}`)].join(", "),
  );
}

describe("a schema is read by its grammar", () => {
  it("keeps the line of a type below empty lines and comments", () => {
    const schema = "# Clubs of the league\n\n\n# second comment\n\ntype Club {\n\n  # the ground\n  id: ID!\n}\n# end\ntype Query {\n\n  # one\n  club: Club\n}";
    expect(entities(schema)).toEqual(["Club:6, id ID!"]);
    expect(routes(schema)).toEqual(["club:15"]);
  });

  it("keeps a field whose type has a digit in its name", () => {
    expect(entities("type Club {\n  position: Vec2\n  kits: [Kit2D!]!\n}")).toEqual(["Club:1, position Vec2, kits [Kit2D!]!"]);
  });

  it("reads each argument of a list without commas", () => {
    expect(routes("type Query {\n  club(\n    id: ID! # its number\n    season: Int = 1\n    of: [Foot!] = [LEFT]\n    by: Order = { goals: DESC }\n  ): Club\n  clubs(a: Int, b: Int): [Club]\n}")).toEqual([
      "club:2, id ID!, season Int, of [Foot!], by Order",
      "clubs:8, a Int, b Int",
    ]);
  });

  it("reads a type on one line and one whose brace stands on the next", () => {
    expect(entities("type Club { captain: Player goals: Int }\ntype Player implements Named & Dated @key(fields: \"id\")\n{\n  id: ID!\n}\ntype Kit { colour: String }")).toEqual([
      "Club:1, captain Player, goals Int",
      "Player:2, id ID!",
      "Kit:6, colour String",
    ]);
    expect(routes("type Query { club(id: ID!): Club clubs: [Club] }")).toEqual(["club:1, id ID!", "clubs:1"]);
  });

  it("reads a type written over more than one line", () => {
    expect(entities("type Club {\n  players: [\n    Player!\n  ]!\n  captain:\n    Player\n}")).toEqual(["Club:1, players [Player!]!, captain Player"]);
  });

  it("takes a # in a string or a description for no comment", () => {
    expect(entities('type Club {\n  "Kit #9 {" kit: Kit\n  """ # " { """\n  id: ID!\n}')).toEqual(["Club:1, kit Kit, id ID!"]);
    expect(routes('type Query {\n  club: Club @deprecated(reason: "see #9 (old)")\n  clubs: [Club]\n}')).toEqual(["club:2", "clubs:3"]);
  });

  it("leaves a comment out of what a directive is given", () => {
    const [route] = extractGraphqlRoutes('type Query {\n  club: Club @auth(role: "Kit #9", # a ) or a "quote\n    scope: COACH) @deprecated(# old\n reason: "x") # e "f"\n}'.split("\n"));
    expect(route!.middleware).toEqual(['@auth(role: "Kit #9", scope: COACH)', '@deprecated( reason: "x")']);
  });

  it("ends a description where the grammar ends it", () => {
    expect(entities('"""\nWritten as \\""" once\n"""\ntype Club { id: ID }\n# a """ in a comment\ntype Kit { id: ID }\n"""\nsay \\""" and type Ghost { id: ID }\n"""')).toEqual(["Club:4, id ID", "Kit:6, id ID"]);
    expect(routes('type Query {\n  club: Club @deprecated(reason: "\\"""")\n  kit: Kit\n}')).toEqual(["club:2", "kit:3"]);
  });

  it("takes the name of a directive for no type", () => {
    expect(entities("directive @interface on OBJECT\ndirective @input(of: Int) on OBJECT\ndirective @type on FIELD_DEFINITION\ntype Club @input { id: ID }")).toEqual(["Club:4, id ID"]);
  });

  it("ends the interfaces of a type where a definition begins", () => {
    expect(entities("type Coach implements Named\nschema { query: Root }\ntype Kit implements Named & Dated\nextend type Club { id: ID }\ntype Fan implements Named\ndirective @auth(role: Role) on OBJECT\ntype Cup implements Named\nquery Squad { a: b }")).toEqual([
      "Coach:1", "Kit:3", "Club:4, id ID", "Fan:5", "Cup:7",
    ]);
    expect(entities("type Coach implements Named, Dated & Aged { id: ID }")).toEqual(["Coach:1, id ID"]);
  });

  it("reads fields and arguments that are named like a word of the grammar", () => {
    expect(entities("type Club {\n  type: Kind\n  input: String\n  enum(type: Int): Int\n  scalar: Date\n}")).toEqual([
      "Club:1, type Kind, input String, enum Int, scalar Date",
    ]);
  });

  it("gives an enum and a union no fields, and reads what is behind them", () => {
    expect(entities("enum Foot { LEFT RIGHT }\nunion Staff = Coach | Player\nscalar Date @specifiedBy(url: \"d\")\ndirective @auth(role: Role = COACH) on OBJECT\nschema { query: Query }\ntype Club { id: ID }")).toEqual(["Club:6, id ID"]);
  });

  it("reads no type out of an operation", () => {
    const document = "query Squad($type: Kind) {\n  club { type name }\n}\nfragment type on Club {\n  id: name\n}";
    expect(entities(document)).toEqual([]);
    expect(routes(document)).toEqual([]);
  });

  it("loses no more than the field that is not whole", () => {
    expect(entities("type Club {\n  captain:\n  coach: Coach\n  9: Kit\n  id: ID!\n}\ntype Kit {\n  size: Int\ntype Player { id: ID }")).toEqual([
      "Club:1, coach Coach, id ID!",
      "Kit:7, size Int",
      "Player:9, id ID",
    ]);
  });

  it("relates two types on one line each", () => {
    const lines = "type Club { players: [Player!]! }\ntype Player { club: Club }".split("\n");
    expect(extractGraphqlRelations(lines, extractGraphqlEntities(lines)).map((r) => `${r.fromEntity}.${r.fromField} ${r.toEntity} ${r.cardinality}`)).toEqual([
      "Club.players Player one-to-many",
      "Player.club Club many-to-one",
    ]);
  });

  it("gives a schema in code its lines too", () => {
    const code = "const typeDefs = gql`\n  # Clubs\n\n  ${Shared}\n  type Query {\n\n    # one\n    club(\n      id: ID!\n      season: Int\n    ): Club\n  }\n`;";
    expect(extractInlineSdlRoutes(code).map((r) => [r.handler, r.line, r.params?.map((p) => p.name)])).toEqual([["club", 8, ["id", "season"]]]);
  });

  it("reads a long text in one pass", () => {
    const begun = Date.now();
    for (const piece of ["type A { a(", "@auth(", '"', '"""', "{ ", "type A ", "a: B ", "#", "\n", "a(\n", "enum A {", "[", "= "]) {
      extractGraphqlRoutes([piece.repeat(400_000 / piece.length)]);
      extractGraphqlRoutes(["type Query {", piece.repeat(400_000 / piece.length)]);
    }
    expect(Date.now() - begun).toBeLessThan(10_000);
  });
});
