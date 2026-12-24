import { describe, it, expect } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars + call hooks
import { parseSource } from "../../../parsers/parser-manager.js";
import { JavaKotlinExtractor } from "./functions-classes.js";
import type { CallInfo } from "../../../types/analysis.js";

async function callsOf(src: string): Promise<CallInfo[]> {
  const tree = await parseSource(src, "java", "Bay.java");
  const extractor = new JavaKotlinExtractor();
  return extractor.extractClasses(tree, src).flatMap((c) => c.methods).flatMap((m) => m.calls);
}
/** The path each call of `kit` states, one entry per call in source order. */
async function paths(members: string, before = "class Bay {"): Promise<(string | null)[]> {
  const calls = await callsOf(`${before}\n${members}\n}`);
  return calls.filter((c) => /^(?:this\.)?kit\b.*\.wash$/.test(c.name)).map((c) => c.receiverDeclared?.path ?? null);
}
const GEAR = "org.example.gear.Kit";

describe("the package a Java receiver's type is written through", () => {
  it("is read from the declaration in scope at the call", async () => {
    expect(await paths(`private ${GEAR} kit; void a() { kit.wash(); this.kit.wash(); }`)).toEqual([GEAR, GEAR]);
    expect(await paths(`void a(${GEAR} kit) { kit.wash(); }`)).toEqual([GEAR]);
    expect(await paths(`void a(${GEAR}<Bag>[] kit) { kit[0].wash(); }`)).toEqual([GEAR]);
    expect(await paths(`void a() { try { go(); } catch (${GEAR} kit) { kit.wash(); } }`)).toEqual([GEAR]);
    expect(await paths(`void a() { for (${GEAR} kit = first(); ; ) { kit.wash(); } }`)).toEqual([GEAR]);
    expect(await paths(`void a() { try (${GEAR} kit = open()) { kit.wash(); } }`)).toEqual([GEAR]);
    expect(await paths("void a() { kit.wash(); }", `record Bay(${GEAR} kit) {`)).toEqual([GEAR]);
  });

  it("is the nearer declaration's, and none where that one writes no package", async () => {
    expect(await paths(`${GEAR} kit; void a(Kit kit) { kit.wash(); this.kit.wash(); }`)).toEqual([null, GEAR]);
    expect(await paths(`Kit kit; void a(${GEAR} kit) { kit.wash(); this.kit.wash(); }`)).toEqual([GEAR, null]);
    expect(await paths(`${GEAR} kit; void a() { var kit = spare(); kit.wash(); }`)).toEqual([null]);
    expect(await paths(`${GEAR} kit; void a() { run(kit -> kit.wash()); }`)).toEqual([null]);
  });

  it("holds only as far as the block that declares it", async () => {
    expect(await paths(`Kit kit; void a(boolean b) { if (b) { ${GEAR} kit = first(); kit.wash(); } kit.wash(); }`)).toEqual([GEAR, null]);
    expect(await paths(`Kit kit; void a() { kit.wash(); ${GEAR} kit = first(); kit.wash(); }`)).toEqual([null, GEAR]);
  });

  it("is not stated where another declaration may be meant", async () => {
    // A pattern's reach is a matter of flow, a base class or an anonymous body may hold a member of the name.
    expect(await paths(`${GEAR} kit; void a(Object o) { if (!(o instanceof Kit kit)) return; kit.wash(); }`)).toEqual([null]);
    expect(await paths(`${GEAR} kit; class Rack extends Shelf { void a() { kit.wash(); } }`)).toEqual([null]);
    expect(await paths(`${GEAR} kit; class Rack { void a() { kit.wash(); } }`)).toEqual([GEAR]);
    expect(await paths(`${GEAR} kit; void a() { new Shelf() { void b() { kit.wash(); } }; }`).then((p) => p.every((x) => x === null))).toBe(true);
    expect(await paths(`${GEAR} kit; void a(int i) { switch (i) { case 1: Kit kit = first(); break; default: kit = first(); kit.wash(); } }`)).toEqual([null]);
    // An annotation between the `...` and the name is read as a binder too.
    expect(await paths(`${GEAR} kit; void a(Bag... @kit bags) { kit.wash(); }`)).toEqual([null]);
    expect(await paths(`${GEAR} kit; void a(Bag... @Worn bags) { kit.wash(); }`)).toEqual([GEAR]);
  });
});

describe("the JDK classes a Java receiver's value was read through", () => {
  /** What each call of `waitFor` in `body` states. */
  const library = async (body: string, members = ""): Promise<(string | null)[]> =>
    (await callsOf(`class Bay {\n${members}\n${body}\n}`)).filter((c) => c.name.endsWith(".waitFor")).map((c) => c.receiverDeclared?.library?.join(" ") ?? null);
  const START = 'new ProcessBuilder("a").start()';

  it("are read from a construction or a declared type, call by call", async () => {
    expect(await library(`void a() { var job = ${START}; job.waitFor(); }`)).toEqual(["ProcessBuilder Process"]);
    expect(await library(`void a() { ${START}.waitFor(); }`)).toEqual(["ProcessBuilder Process"]);
    expect(await library("void a() { this.shift.start().waitFor(); }", "java.lang.ProcessBuilder shift;")).toEqual(["ProcessBuilder Process"]);
    expect(await library(`void a() { var shift = new ProcessBuilder().directory(yard); var job = (shift).start(); job.waitFor(); }`)).toEqual(["ProcessBuilder ProcessBuilder Process"]);
  });

  it("are none for a member's value, a type argument's, an overload with another result and a class body of its own", async () => {
    expect(await library(`void a() { var job = ${START}; this.job.waitFor(); }`, "Object job;")).toEqual([null]);
    expect(await library("void a(java.util.List<ProcessBuilder> shifts) { shifts.get(0).waitFor(); }")).toEqual([null]);
    expect(await library("void a() { new ProcessBuilder().directory(/* none */).waitFor(); }")).toEqual([null]);
    expect(await library("void a() { new ProcessBuilder() { Process start() { return null; } }.start().waitFor(); }")).toEqual([null]);
    // A value no call gave is the declared type's own matter.
    expect(await library("void a(Process job) { job.waitFor(); }")).toEqual([null]);
  });
});

describe("a member read through this", () => {
  it("has the field's type under a parameter of its name", async () => {
    const calls = await callsOf("class Bay { private Kit kit; void a(Bag kit) { this.kit.wash(); kit.carry(); } }");
    expect(calls.find((c) => c.name === "this.kit.wash")?.receiverType).not.toBe("Bag");
  });
});
