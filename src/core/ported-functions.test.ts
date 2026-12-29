import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

// The scripts are plain JavaScript; a variable path keeps tsc out of them.
const [ledgerPath, functionsPath] = ["../../scripts/ported-functions.mjs", "../../scripts/lib/ts-functions.mjs"];
interface Entry { file: string; name: string; hash: string; why?: string; now?: string; rust?: string; line?: number }
interface StopEntry { rust: string; file?: string; line?: number; now?: number; name?: string; why?: string }
interface Stops { count: number; moved: StopEntry[]; changed: StopEntry[]; unclear: StopEntry[]; unknown: StopEntry[]; added: StopEntry[]; echoes: number; writes: Map<string, string> }
const { fullLedger, ledger, unported } = (await import(/* @vite-ignore */ ledgerPath)) as {
  ledger: (options: { root: string; files?: string[] }) => Promise<{ ported: number; stale: Entry[]; gone: Entry[]; new: Entry[]; unreadable: Array<{ rust: string }> }>;
  fullLedger: (options: { root: string; take?: string[] }) => Promise<{ stale: Entry[]; stops: Stops }>;
  unported: (options: { root: string }) => Promise<Array<{ file: string; functions: number }>>;
};
const stopsPath = "../../scripts/lib/stop-lines.mjs";
const { writeStops } = (await import(/* @vite-ignore */ stopsPath)) as { writeStops: (stops: Stops) => void };
const { constantsOf, functionsOf } = (await import(/* @vite-ignore */ functionsPath)) as {
  constantsOf: (source: string) => Promise<Map<string, { line: number; hash: string }>>;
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

  it("reads the constants at the top, each by what it holds", async () => {
    const source = `export const COLOURS: readonly RegExp[] = [/red/i, /blue/]; // of a car
const wash = () => 1, BAYS = 4;
let { lift } = hoist;
function park() { const inner = 1; return inner; }
`;
    const found = await constantsOf(source);
    expect([...found].map(([name, { line }]) => [name, line])).toEqual([["COLOURS", 1], ["BAYS", 2]]);
    const changed = async (from: string, to: string) => {
      const now = await constantsOf(source.replace(from, to));
      return [...found].filter(([name, { hash }]) => now.get(name)?.hash !== hash).map(([name]) => name);
    };
    expect(await changed("of a car", "of a bus")).toEqual([]);
    expect(await changed("/blue/]", "/blue/, /green/]")).toEqual(["COLOURS"]);
    expect(await changed("/red/i", "/red/")).toEqual(["COLOURS"]);
    expect(await changed("/blue/", "/blue|green/")).toEqual(["COLOURS"]);
    expect(await changed("BAYS = 4", "BAYS = 5")).toEqual(["BAYS"]);
  });
});

describe("scripts/ported-functions.mjs", () => {
  let root: string;
  const GARAGE = "export const BAYS = [1, 2];\nexport function park() { return 1; }\nexport function wash() { return 2; }\nexport function fuel() { return 3; }\nexport function tow() { const hook = () => 4; return hook; }\n";
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "clarifydoc-ported-"));
    const hash = async (name: string) => await hashOf(GARAGE, name);
    const bays = (await constantsOf(GARAGE)).get("BAYS")!.hash;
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
        `// port: src/core/garage.ts#BAYS@${bays}`, "const BAYS: [i32; 2] = [1, 2];",
        `// port: src/core/garage.ts#BAYS@${"0".repeat(12)}`, "const LIFTS: [i32; 2] = [1, 2];",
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
    // A function and a constant.
    expect(result.ported).toBe(2);
    expect(result.stale).toEqual([
      expect.objectContaining({ name: "wash", line: 3, rust: "native/garage/src/lib.rs:3", now: await hashOf(GARAGE, "wash") }),
      expect.objectContaining({ name: "BAYS", line: 1, rust: "native/garage/src/lib.rs:17" }),
    ]);
    expect(result.gone.map((c) => [c.file, c.name, c.why])).toEqual([
      ["src/core/garage.ts", "repaint", "no function or constant of this name"],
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

describe("the lines a stop states", () => {
  let root: string;
  // Four digits, as a number of a comment or a test is only then taken for a line.
  const LINKER = `${"//\n".repeat(1000)}export function park(car: Car) {
  if (car.towed) return null;
  const free = car.bays.filter((bay) => {
    return bay.open;
  });
  // the nearest

  return free[0];
}

export const wash = (car: Car) => {
  return car.clean;
};
`;
  const GARAGE = "export class Garage {\n  open() {\n    return this.door;\n  }\n}\n";
  const BODY = `fn park(car: &Car) -> Res<Bay> {
    never!(car.towed, 1002);
    never!(
        car.bays.iter().any(|bay| {
            bay.open(1002, "garage", 3) // not the line: 77
        }),
        1_004,
    );
    let Some(bay) = bays.first() else { outside!(1008) };
    never!(garage.is_shut("a, b"), "garage", 3);
}
`;
  const write = (name: string, text: string) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  };
  const read = (name: string) => readFileSync(join(root, name), "utf8");
  const [linkerPath, garagePath, bodyPath, table] = ["src/core/symbol-linker.ts", "src/core/garage.ts", "native/link/src/body.rs", "native/stops.txt"];
  const look = async (...take: string[]) => (await fullLedger({ root, take })).stops;
  const fix = async (...take: string[]) => {
    const stops = await look(...take);
    writeStops(stops);
    return stops;
  };
  const lines = (list: StopEntry[]) => list.map((s) => [s.rust.replace("native/link/src/", ""), s.line, ...(s.now ? [s.now] : [])]);

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "clarifydoc-stops-"));
    write(linkerPath, LINKER);
    write(garagePath, GARAGE);
    write(bodyPath, BODY);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("records where each stands, without a value written by hand", async () => {
    const first = await fix();
    expect([first.count, lines(first.added), first.unknown]).toEqual([4, [["body.rs:2", 1002], ["body.rs:7", 1004], ["body.rs:9", 1008], ["body.rs:10", 3]], []]);
    const park = await hashOf(LINKER, "park");
    const rows = read(table).split("\n").filter((row) => row && !row.startsWith("#"));
    // Sorted by file, place and line; a line inside a callback belongs to the function around it.
    expect(rows.map((row) => row.replace(/\+\d+$/, ""))).toEqual([
      `link/src/body.rs garage 3 Garage.open@${await hashOf(GARAGE, "Garage.open")}`,
      ...[1002, 1004, 1008].map((line) => `link/src/body.rs symbol-linker ${line} park@${park}`),
    ]);
    const again = await look();
    expect([again.added, again.moved, again.writes.size]).toEqual([[], [], 0]);
    expect(read(bodyPath)).toBe(BODY);
  });

  it("writes the new line of a function that moved, in every file that names one", async () => {
    write("native/link/src/tables.rs", 'fn doors() { outside!("garage", 3) }\nfn wash() { never!(car.name == "garage", 1012) }\n');
    await fix();
    write(linkerPath, `//\n//\n${LINKER}`);
    write(garagePath, `\n${GARAGE}`);
    expect(lines((await look()).moved)).toEqual([["body.rs:2", 1002, 1004], ["body.rs:7", 1004, 1006], ["body.rs:9", 1008, 1010], ["body.rs:10", 3, 4], ["tables.rs:1", 3, 4], ["tables.rs:2", 1012, 1014]]);
    await fix();
    // 1002 became 1004 and 1004 became 1006; the arguments of the test are no lines.
    expect(read(bodyPath)).toBe(BODY.replace("1_004,", "1006,").replace("towed, 1002", "towed, 1004").replace("outside!(1008)", "outside!(1010)").replace('b"), "garage", 3', 'b"), "garage", 4'));
    expect(read("native/link/src/tables.rs")).toBe('fn doors() { outside!("garage", 4) }\nfn wash() { never!(car.name == "garage", 1014) }\n');
    expect((await look()).writes.size).toBe(0);
  });

  it("follows a line past a comment and another layout, which do not change the hash", async () => {
    await fix();
    write(linkerPath, LINKER.replace("  const free", "  // why\n  const free").replace("filter((bay) => {\n    return bay.open;\n  })", "filter((bay) => { return bay.open; })"));
    // One line more and two less: what `return` begins is on 1004 as before.
    expect(lines((await fix()).moved)).toEqual([["body.rs:9", 1008, 1007]]);
  });

  it("guesses no line of a function that changed, until its stops were read again", async () => {
    write("native/link/src/port.rs", `// port: ${linkerPath}#park@${await hashOf(LINKER, "park")}\nfn wash() { outside!(1012) }\n`);
    await fix();
    const recorded = read(table);
    write(linkerPath, `//\n${LINKER.replace("free[0]", "free[1]")}`);
    const { stale, stops } = await fullLedger({ root });
    expect(stale.map((c) => c.name)).toEqual(["park"]);
    expect([lines(stops.changed), lines(stops.moved)]).toEqual([[["body.rs:2", 1002], ["body.rs:7", 1004], ["body.rs:9", 1008]], [["port.rs:2", 1012, 1013]]]);
    await fix();
    expect([read(bodyPath), read(table)]).toEqual([BODY, recorded.replace(" 1012 ", " 1013 ")]);
    // One that is new is not trusted either while its function is stale: which text was it read from?
    write("native/link/src/late.rs", "fn late() { outside!(1005) }\n");
    expect(lines((await look()).changed)).toContainEqual(["late.rs:1", 1005]);
    // Somebody reads them again.
    write(bodyPath, BODY.replace("towed, 1002", "towed, 1003").replace("1_004", "1005").replace("outside!(1008)", "outside!(1009)"));
    const read2 = await fix(`${linkerPath}#park`);
    expect([read2.changed, read2.unclear, read2.unknown, (await look()).writes.size]).toEqual([[], [], [], 0]);
  });

  it("names a number that is on no code of a function, and one it cannot read", async () => {
    const odd = ["outside!(500)", "outside!(1006)", "outside!(1007)", "outside!(9999)", 'outside!("showroom", 3)', "outside!(LINE)", "never!(car.towed, 1002u32)", 'Stop::Outside(("garage", 3))'];
    write("native/link/src/odd.rs", odd.map((stop) => `fn odd() { ${stop} }\n`).join(""));
    const { unknown, added } = await fix();
    expect(unknown.map((s) => [Number(/odd\.rs:(\d+)/.exec(s.rust)![1]), s.why]).sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual([
      [1, "outside every function"],
      [2, "no code begins on this line of park"],
      [3, "no code begins on this line of park"],
      [4, "outside every function"],
      [5, "there is no such file"],
      [6, "cannot read the line of outside!(LINE)"],
      [7, "cannot read the line of never!(car.towed, 1002u32)"],
      [8, 'cannot read the line of Stop::Outside(("garage", 3)), without outside! or never!'],
    ]);
    expect(added).toHaveLength(4);
    expect(read(table)).not.toContain("odd.rs");
  });

  it("takes no comment, text or macro definition for a stop", async () => {
    write(bodyPath, `// outside!(5)
/* never!(car.towed, 6); */
macro_rules! outside {
    ($line:literal) => { outside!("symbol-linker", $line) };
    ($file:literal, $line:literal) => { return Err($crate::Stop::Outside(($file, $line))) };
}
const SAID: &str = "outside!(7)";
const RAW: &str = r#"never!(car.towed, "garage", 8)"#;
fn outside(line: u32) { outside(9); never_seen!(10); }
`);
    expect(await look()).toMatchObject({ count: 0, unknown: [], writes: new Map() });
  });

  it("changes the numbers of tests and comments with the stop they repeat, and no other number", async () => {
    const tests = (a: number, b: number, c: number) => `use crate::Stop;
fn stop(line: u32) -> Stop { Stop::Outside(("symbol-linker", line)) }
#[test]
fn stops() {
    assert_eq!(of("bay 1002"), [stop(${a}), at("garage", ${b}), Stop::Outside(("garage", ${b}))]);
    assert_eq!(seats("garage", 1002), of("bay", ${a}));
    assert_eq!(count(3, 1003, 11002), [${c}, ${a}].map(stop));
}
`;
    write("native/link/src/tests.rs", tests(1002, 3, 1008));
    write("native/link/src/other.rs", "fn other() {\n    // 1012 ends it as well, 10120, 1002 and 3 do not.\n    outside!(1012)\n}\nconst SEATS: u32 = 1002;\n");
    write("native/reader/src/lib.rs", "// 1002 seats\nuse garage::Outside;\n#[cfg(test)]\nmod tests { const SEATS: u32 = 1002; }\n");
    await fix();
    write(linkerPath, `//\n${LINKER}`);
    write(garagePath, `\n${GARAGE}`);
    expect((await fix()).echoes).toBe(7);
    expect(read("native/link/src/tests.rs")).toBe(tests(1003, 4, 1009));
    expect(read("native/link/src/other.rs")).toBe("fn other() {\n    // 1013 ends it as well, 10120, 1002 and 3 do not.\n    outside!(1013)\n}\nconst SEATS: u32 = 1002;\n");
    expect(read("native/reader/src/lib.rs")).toContain("// 1002 seats");
  });

  it("does not choose between two meanings of a number", async () => {
    await fix();
    const before = read(table);
    write(linkerPath, `//\n//\n${LINKER}`);
    // Written from the text of today, on a number that stood for another line when it was recorded.
    write(bodyPath, BODY.replace("}\n", "    outside!(1004);\n}\n"));
    expect(lines((await look()).unclear)).toHaveLength(2);
    // A merge of a branch from before the lines were written with one from after it keeps the rows of both.
    write(bodyPath, BODY);
    await fix();
    write(table, before + read(table));
    const { unclear, writes } = await look();
    expect(lines(unclear)).toEqual([["body.rs:2", 1004]]);
    expect([...writes.keys()].map((path) => path.endsWith("stops.txt"))).toEqual([true]);
    // One file has the line of before still and the other that of now, which a test repeats.
    write(table, before);
    write(bodyPath, BODY);
    write("native/link/src/late.rs", "fn late() { outside!(1004) }\n#[test]\nfn late_stops() { assert_eq!(late(), Stop::Outside((\"symbol-linker\", 1004))) }\n");
    expect(lines((await look()).unclear)).toEqual([["late.rs:3", 1004]]);
    rmSync(join(root, "native/link/src/late.rs"));
    await fix();
    // Nor does reading one function again decide for a stop of another one.
    write(bodyPath, `${read(bodyPath)}fn wash() { outside!(1014) }\n`);
    await fix();
    write(linkerPath, `//\n//\n//\n//\n//\n//\n${LINKER.replace("free[0]", "free[1]")}`);
    write(bodyPath, read(bodyPath).replace("outside!(1010)", "outside!(1014)"));
    expect(lines((await look(`${linkerPath}#park`)).unclear)).toEqual([["body.rs:9", 1014], ["body.rs:12", 1014]]);
  });
});
