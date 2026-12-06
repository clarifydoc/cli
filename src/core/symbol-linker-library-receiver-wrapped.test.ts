/**
 * The library-receiver veto reads the type the author wrote on the variable, peeled of its wrappers: `Option<Arc<Club>>`
 * is a `Club`, a bare `Arc` states no type, `ReturnType<typeof setup>['ctx']` computes one. A chain the call name cuts
 * (`state.group.board.add` named `board.add`) has no head the caller binds, and a category of a library class
 * (`@implementation NSArray (Mapping)`) is an extension. A written `Vec<u8>` still vetoes.
 */
import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { FileAnalysis, Language } from "../types/analysis.js";
import { analyzeEach } from "./scan-testkit.js";

async function linksOf(files: Record<string, string>, language: Language, file: string): Promise<string[]> {
  const analyses: FileAnalysis[] = await analyzeEach(files, { language });
  return buildSymbolLinks(analyses)
    .filter((l) => l.sourceFile === file && l.relation === "calls")
    .map((l) => `${l.callName} -> ${l.targetFile}::${l.targetSymbol}`)
    .sort();
}

const RUST_LEAGUE = {
  "src/club.rs": "pub struct Club { pub n: u32 }\nimpl Club { pub fn promote(&self) {} pub fn relegate(&self) {} }\n",
  "src/board.rs": "pub struct Board { pub n: u32 }\nimpl Board { pub fn sign_all(&mut self, e: u32) {} pub fn tally(&self) {} }\npub type Roster = Board;\n",
};

describe("Rust: wrappers around a project type are not a library receiver", () => {
  it("peels Option<Arc<Club>> (a field bound by a let chain) and a bare Arc of `Arc::new(Board::new())`", async () => {
    const links = await linksOf({
      ...RUST_LEAGUE,
      "src/desk.rs": [
        "use std::sync::{Arc, Mutex};",
        "use crate::club::Club;",
        "use crate::board::{Board, Roster};",
        "pub struct Desk { club: Option<Arc<Club>>, roster: Mutex<Option<Arc<Roster>>> }",
        "impl Desk {",
        "    pub fn go(&self, first: bool) {",
        "        if first && let Some(club) = &self.club { club.promote(); }",
        "        let board = std::sync::Arc::new(crate::board::Board::new(",
        "            1,",
        "        ));",
        "        board.tally();",
        "    }",
        "    pub fn stop(&self) {",
        "        if let Some(roster) = self.roster.lock().unwrap().as_ref() { roster.tally(); }",
        "    }",
        "}",
      ].join("\n"),
    }, "rust", "src/desk.rs");
    expect(links).toEqual([
      "board.tally -> src/board.rs::Board.tally",
      "club.promote -> src/club.rs::Club.promote",
      "roster.tally -> src/board.rs::Board.tally",
    ]);
  });

  it("still refuses a written Vec, also behind an Arc", async () => {
    const links = await linksOf({
      ...RUST_LEAGUE,
      "src/desk.rs": [
        "use std::sync::Arc;",
        "pub fn go(names: Vec<u8>, shared: Arc<Vec<u8>>) {",
        "    names.relegate();",
        "    shared.relegate();",
        "}",
      ].join("\n"),
    }, "rust", "src/desk.rs");
    expect(links).toEqual([]);
  });

  it("states no veto on the head of a cut chain: `state.group.board.sign_all` is not the Vec parameter `board`", async () => {
    const links = await linksOf({
      ...RUST_LEAGUE,
      "src/desk.rs": [
        "use crate::board::Board;",
        "pub struct Group { pub board: Board }",
        "pub struct State { pub group: Group }",
        "pub fn go(state: &mut State, board: Vec<u32>) {",
        "    for e in board { state.group.board.sign_all(e); }",
        "}",
      ].join("\n"),
    }, "rust", "src/desk.rs");
    expect(links).toEqual(["board.sign_all -> src/board.rs::Board.sign_all"]);
  });
});

describe("TypeScript: a computed type is no library type", () => {
  it("ReturnType<typeof setup>['ctx'] and Pick<Garage, ...> keep the unique-name guess; a written Array still vetoes", async () => {
    const links = await linksOf({
      "src/garage.ts": "export class Garage { park(n: number) {} refuel() {} }\n",
      "src/desk.ts": [
        "declare function setup(): { ctx: unknown };",
        "export function go(ctx: ReturnType<typeof setup>['ctx'], bay: Pick<Garage, 'park'>, cars: Array<string>) {",
        "  ctx.park(1);",
        "  bay.park(2);",
        "  cars.refuel();",
        "}",
      ].join("\n"),
    }, "typescript", "src/desk.ts");
    expect(links).toEqual(["bay.park -> src/garage.ts::Garage.park", "ctx.park -> src/garage.ts::Garage.park"]);
  });
});

describe("Objective-C: a category of a library class is an extension", () => {
  it("[mutableList mapItems:] reaches `@implementation NSArray (Mapping)`", async () => {
    const links = await linksOf({
      "src/Mapping.m": [
        "@implementation NSArray (Mapping)",
        "- (NSArray *)mapItems:(id)block { return self; }",
        "@end",
      ].join("\n"),
      "src/DeskTest.m": [
        "@implementation DeskTest",
        "- (void)testMap {",
        "    NSMutableArray *list = [NSMutableArray arrayWithCapacity:3];",
        "    [list mapItems:nil];",
        "}",
        "@end",
      ].join("\n"),
    }, "objc", "src/DeskTest.m");
    expect(links).toEqual(["list.mapItems -> src/Mapping.m::NSArray.mapItems"]);
  });
});
