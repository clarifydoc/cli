import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The scripts are plain JavaScript; a variable path keeps tsc out of them.
const [ledgerPath, functionsPath] = ["../../scripts/ported-functions.mjs", "../../scripts/lib/ts-functions.mjs"];
interface Entry { file: string; name: string; hash: string; why?: string; now?: string; rust?: string; line?: number }
const { ledger, unported } = (await import(/* @vite-ignore */ ledgerPath)) as {
  ledger: (options: { root: string; files?: string[] }) => Promise<{ ported: number; stale: Entry[]; gone: Entry[]; new: Entry[]; unreadable: Array<{ rust: string }> }>;
  unported: (options: { root: string }) => Promise<Array<{ file: string; functions: number }>>;
};
const { functionsOf } = (await import(/* @vite-ignore */ functionsPath)) as {
  functionsOf: (source: string) => Promise<Array<{ name: string; line: number; nested: boolean; hash: string | null }>>;
};

const hashOf = async (source: string, name: string) => (await functionsOf(source)).find((f) => f.name === name)!.hash!;

describe("scripts/lib/ts-functions.mjs", () => {
  it("names every function, by its class, its variable or the function around it", async () => {
    const source = `export function park(car: Car): void { const beep = () => car.horn(); [1].map((n) => n); }
export const wash = (car: Car) => car;
class Garage { open() {} static close = () => {}; }
const doors = { lift() {}, drop: () => {} };
function park(car: Car, bay: number) {}
declare function honk(): void;
`;
    expect((await functionsOf(source)).map((f) => (f.nested ? `(${f.name})` : f.name))).toEqual([
      "park", "(park.beep)", "(park.(map))", "wash", "Garage.open", "Garage.close", "doors.lift", "doors.drop", "park~2",
    ]);
  });

  it("names a function without a name by what it is handed to, wherever it stands", async () => {
    const source = `cars.filter((car) => car.parked).filter((car) => car.washed);
new Promise((done) => done(1));
const queue = [(car: Car) => car];
const { lift, drop } = hoist(() => 1);
const BY = { "car wash": () => 1, ["pit" + 1]: () => 2 };
class Garage { #lock() {} ["on open"]() {} static { cars.on(() => 1); } }
`;
    const names = (await functionsOf(source)).map((f) => f.name);
    expect(names).toEqual(["(filter)", "(filter)~2", "(Promise)", "(fn)", "{lift,drop}.(hoist)", 'BY."carwash"', 'BY.["pit"+1]', "Garage.#lock", 'Garage.["onopen"]', "Garage.(on)"]);
    expect((await functionsOf(`// a line more\n\n${source}`)).map((f) => f.name)).toEqual(names);
  });

  it("finds a function the grammar stumbles over", async () => {
    // `using` is a keyword to the grammar and a name to the language.
    const source = `export function park(car: Car) {
  const using = (n: number) => n;
  for (const u of using(1)) { car.go(u); }
  return using.length;
}
function wash(car: Car) {
  return car;
}
`;
    const found = await functionsOf(source);
    expect(found.filter((f) => !f.nested).map((f) => [f.name, f.line])).toEqual([["park", 1], ["wash", 6]]);
    const changed = await functionsOf(source.replace("car.go(u)", "car.go(u, u)"));
    expect(changed.filter((f) => !f.nested).map((f) => f.hash === found.find((o) => o.name === f.name)!.hash)).toEqual([false, true]);
  });

  it("hashes the code and neither a comment nor the layout", async () => {
    const plain = await hashOf("function park(car: Car) { return car.bay + 1; }", "park");
    expect(await hashOf("/** Doc. */\nfunction park(\n  car: Car\n) {\n  // why\n  return car.bay + 1;\n}", "park")).toBe(plain);
    expect(await hashOf("function park(car: Car) { return car.bay + 2; }", "park")).not.toBe(plain);
    expect(await hashOf("function park(car: Car) { return car.bay + `1`; }", "park")).not.toBe(plain);
  });
});

describe("scripts/ported-functions.mjs", () => {
  let root: string;
  const GARAGE = "export function park() { return 1; }\nexport function wash() { return 2; }\nexport function fuel() { return 3; }\nexport function tow() { const hook = () => 4; return hook; }\n";
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "clarifydoc-ported-"));
    const hash = async (name: string) => await hashOf(GARAGE, name);
    const files: Record<string, string> = {
      "src/core/garage.ts": GARAGE,
      "src/core/pit-stop.ts": "export function change() {}\n",
      "src/core/pit-stop.test.ts": "test('x', () => {});\n",
      "src/core/kinds.ts": "export type Kind = 'car';\n",
      "src/mcp/server.ts": "export function serve() {}\n",
      "src/types/car.ts": "export interface Car {}\nexport const isCar = (x: unknown) => !!x;\n",
      "src/types/garage.ts": "export interface Garage {}\n",
      "native/garage/src/lib.rs": [
        `// port: src/core/garage.ts#park@${await hash("park")}`, "fn park() -> i32 { 1 }",
        `/// port: src/core/garage.ts#wash@${"0".repeat(12)}`, "fn wash() -> i32 { 2 }",
        `    // port: src/core/garage.ts#repaint@${await hash("park")}`, "fn repaint() {}",
        `// port: src/core/showroom.ts#sell@${await hash("park")}`, "fn sell() {}",
        "// port: src/core/garage.ts tow", "fn tow() {}",
        `/* port: src/core/garage.ts#fuel@${await hash("fuel")} */`, "fn fuel() {}",
        "// the port: 80", 'let gate = ("http://garage", port: 80);',
        "",
      ].join("\n"),
      "native/target/debug/build.rs": "// port: src/core/pit-stop.ts#change@123456789abc\n",
    };
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), text);
    }
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("lists what changed, what is gone and what has no partner in a file that has some", async () => {
    const result = await ledger({ root });
    expect(result.ported).toBe(1);
    expect(result.stale).toEqual([expect.objectContaining({ name: "wash", line: 2, rust: "native/garage/src/lib.rs:3", now: await hashOf(GARAGE, "wash") })]);
    expect(result.gone.map((c) => [c.file, c.name, c.why])).toEqual([
      ["src/core/garage.ts", "repaint", "no function of this name"],
      ["src/core/showroom.ts", "sell", "the file is gone"],
    ]);
    expect(result.new.map((f) => f.name)).toEqual(["fuel", "tow"]);
    // A comment it cannot read names no function: said, not passed over.
    expect(result.unreadable.map((c) => c.rust)).toEqual(["native/garage/src/lib.rs:9", "native/garage/src/lib.rs:11"]);
  });

  it("takes a file as ported before a comment names it", async () => {
    expect((await ledger({ root, files: ["src/core/pit-stop.ts"] })).new.map((f) => f.name)).toEqual(["fuel", "tow", "change"]);
  });

  it("writes the comment of a private method, and refuses a path that is not there", async () => {
    const run = (...args: string[]) => spawnSync(process.execPath, [join(import.meta.dirname, "../../scripts/ported-functions.mjs"), ...args], { encoding: "utf8" });
    const path = join(root, "src/core/lift.ts");
    writeFileSync(path, "export class Lift { #raise() { return 1; } }\n");
    const { stdout } = run("--hash", `${path}#Lift.#raise`);
    expect(stdout.trim()).toBe(`// port: ${path}#Lift.#raise@${await hashOf("class Lift { #raise() { return 1; } }", "Lift.#raise")}`);
    rmSync(path);
    expect([run("--file", path), run("--rust", join(root, "nowhere")), run("--rust")].map((r) => [r.status, r.stderr.startsWith("no such file or folder")])).toEqual([[2, true], [2, true], [2, true]]);
    expect(run("--hash")).toMatchObject({ status: 2, stderr: expect.stringContaining("--hash needs a file") });
  });

  it("stays quiet where another program loads it, whatever that one was started with", () => {
    const load = `await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, "../../scripts/ported-functions.mjs")).href)})`;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", load, "season-2026"], { encoding: "utf8" });
    expect(run).toMatchObject({ status: 0, stdout: "", stderr: "" });
  });

  it("lists every analysis file no comment names", async () => {
    expect(await unported({ root })).toEqual([{ file: "src/core/kinds.ts", functions: 0 }, { file: "src/core/pit-stop.ts", functions: 1 }, { file: "src/types/car.ts", functions: 1 }]);
  });
});
