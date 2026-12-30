import { describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { pluginFor } from "../../registry.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { solidityBlank } from "./index.js";

function analyze(src: string, path = "contracts/src/League.sol"): FileAnalysis {
  return extractWithRegex(solidityBlank(src), path, "solidity");
}
const cls = (a: FileAnalysis, name: string) => a.classes.find((c) => c.name === name);
const method = (a: FileAnalysis, c: string, m: string) => cls(a, c)?.methods.find((f) => f.name === m);
const calls = (a: FileAnalysis, c: string, m: string) => method(a, c, m)?.calls.map((x) => x.name) ?? [];

const SOURCE = [
  "// SPDX-License-Identifier: MIT",
  "pragma solidity ^0.8.20;",
  "",
  'import {Ownable, Ownable2Step as Owned} from "@openzeppelin/contracts/access/Ownable2Step.sol";',
  'import {ClubToken} from "./ClubToken.sol";',
  "import * as Tickets from './LeagueTicket.sol';",
  'import "./Referee.sol";',
  "",
  "/// @title League",
  "/// @dev function ghost() external; is only a comment",
  "interface ILeague {",
  "  function register(address club) external;",
  "  function score(uint256 matchId) external view returns (uint256);",
  "}",
  "",
  "library Table {",
  "  function points(uint256 wins, uint256 draws) internal pure returns (uint256) {",
  "    return wins * 3 + draws;",
  "  }",
  "}",
  "",
  "contract League is Owned, ILeague {",
  "  using Table for uint256;",
  "  address public champion;",
  "  mapping(address club => mapping(uint256 season => uint256 pts)) public standings;",
  "  uint256 private constant MAX_CLUBS = 20;",
  "  uint256 hiddenFee;",
  "  uint256 constant SEASONS = 38;",
  "  mapping(uint256 => mapping(uint256 => mapping(address => uint256))) public deep;",
  "  event ClubRegistered(address indexed club, string name);",
  "  error NotAClub();",
  "  struct Fixture { uint256 home; uint256 away; }",
  "",
  "  constructor(address owner_) Ownable(owner_) {",
  "    champion = address(0);",
  "  }",
  "",
  "  function register(",
  "    address club",
  "  ) external override onlyOwner nonReentrant {",
  "    require(club != address(0), 'no club');",
  "    standings[club][1] = Table.points(0, 0);",
  "    emit ClubRegistered(club, 'x');",
  '    ClubToken(club).mint(msg.sender, 1);',
  "    new ClubToken();",
  "    _record(club);",
  "    if (champion == address(0)) revert NotAClub();",
  "  }",
  "",
  "  function score(uint256 matchId) external view override returns (uint256) {",
  "    return standings[champion][matchId];",
  "  }",
  "",
  "  function _record(address club) internal returns (bool ok, uint256 n) {",
  '    (bool sent, ) = club.call{value: 1}("{");',
  "    return (sent, 1);",
  "  }",
  "",
  "  receive() external payable {}",
  "}",
  "",
  "function freePoints(uint256 w) pure returns (uint256) {",
  "  return w * 3;",
  "}",
].join("\n");

describe("the returned types of a function", () => {
  it("are read to the parenthesis that closes their list", () => {
    const a = analyze([
      "pragma solidity ^0.8.20;", "contract Table {",
      "  function rule() external view returns (function (uint256) external returns (bool) check, uint256 round) {}",
      "  function away(uint256 n) public pure returns (uint256) {}", "}",
    ].join("\n"));
    const methods = a.classes[0]!.methods;
    expect(methods.map((m) => m.returnType)).toEqual(["(function (uint256) external returns (bool), uint256)", "uint256"]);
    expect(methods.map((m) => m.decorators)).toEqual([["view"], ["pure"]]);
  });
});

describe("Solidity contracts, functions and imports", () => {
  const a = analyze(SOURCE);

  it("owns .sol", () => {
    expect(pluginFor("solidity")?.extensions).toEqual([".sol"]);
  });

  it("reads contracts, libraries and interfaces as classes, with their bases", () => {
    expect(a.classes.map((c) => c.name).sort()).toEqual(["ILeague", "League", "Table"]);
    expect(cls(a, "ILeague")?.kind).toBe("interface");
    expect(cls(a, "League")?.extends).toBe("Owned");
    expect(cls(a, "League")?.implements).toEqual(["ILeague"]);
    expect(cls(a, "Table")?.decorators).toContain("library");
  });

  it("reads functions as methods with parameters, visibility, mutability and modifiers", () => {
    const register = method(a, "League", "register")!;
    expect(register.params).toEqual([{ name: "club", type: "address", defaultValue: null }]);
    expect(register.isExported).toBe(true);
    expect(register.decorators).toEqual(expect.arrayContaining(["override", "onlyOwner", "nonReentrant"]));
    expect(register.line).toBe(38);
    expect(register.endLine).toBe(48);
    const score = method(a, "League", "score")!;
    expect(score.decorators).toContain("view");
    expect(score.returnType).toBe("uint256");
    const record = method(a, "League", "_record")!;
    expect(record.isExported).toBe(false);
    expect(record.returnType).toBe("(bool, uint256)");
    expect(method(a, "ILeague", "register")?.endLine).toBe(12);
    expect(method(a, "ILeague", "score")?.endLine).toBe(13);
    expect(method(a, "League", "League")?.params.map((p) => p.name)).toEqual(["owner_"]);
    expect(method(a, "League", "receive")?.decorators).toContain("payable");
    expect(a.functions.map((f) => f.name)).toEqual(["freePoints"]);
  });

  it("reads calls, not casts, events, errors or builtins", () => {
    expect(calls(a, "League", "register")).toEqual(["Table.points", "ClubToken.mint", "ClubToken", "_record"]);
    expect(calls(a, "League", "_record")).toEqual(["club.call"]);
  });

  it("reads storage variables as fields and events by name", () => {
    expect(cls(a, "League")?.properties.map((p) => p.name)).toEqual(["champion", "standings", "MAX_CLUBS", "hiddenFee", "SEASONS", "deep"]);
    // Only `public` makes a getter; no keyword means internal.
    expect(cls(a, "League")?.methods.filter((m) => m.synthetic).map((m) => m.name)).toEqual(["champion", "standings", "deep"]);
    expect(cls(a, "League")?.properties[5]?.type).toBe("mapping(uint256 => mapping(uint256 => mapping(address => uint256)))");
    const standings = cls(a, "League")!.properties[1]!;
    expect(standings.type).toBe("mapping(address club => mapping(uint256 season => uint256 pts))");
    expect(cls(a, "League")?.properties[2]).toMatchObject({ visibility: "private", isReadonly: true });
    expect(cls(a, "League")?.events).toEqual(["ClubRegistered"]);
  });

  it("reads the four import forms", () => {
    expect(a.imports.map((i) => [i.source, i.specifiers, i.isNamespace, i.line])).toEqual([
      ["@openzeppelin/contracts/access/Ownable2Step.sol", ["Ownable", "Owned"], false, 4],
      ["./ClubToken.sol", ["ClubToken"], false, 5],
      ["./LeagueTicket.sol", ["Tickets"], true, 6],
      ["./Referee.sol", [], false, 7],
    ]);
    expect(a.imports[0]!.aliases).toEqual({ Owned: "Ownable2Step" });
  });

  it("does not read a declaration in a comment", () => {
    expect(method(a, "ILeague", "ghost")).toBeUndefined();
  });
});

describe("a public variable's getter", () => {
  it("is marked `view` while a written `view` function keeps its decorator", () => {
    const a = analyze(["pragma solidity ^0.8.20;", "contract Table {", "  uint256 public score;", "  function total() external view returns (uint256) { return score; }", "}"].join("\n"));
    const getter = method(a, "Table", "score")!;
    expect(getter.markers).toEqual(["view"]);
    expect(getter.decorators).toEqual([]);
    const total = method(a, "Table", "total")!;
    expect(total.decorators).toContain("view");
    expect(total.markers ?? []).toEqual([]);
  });
});
