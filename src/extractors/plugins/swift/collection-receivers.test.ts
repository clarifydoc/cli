import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";

/** A subscript or a `first`-like read on a typed collection is typed as its element. */
describe("Swift collection element receivers", () => {
  let dir: string;
  const files: Record<string, string> = {
    "lib/Car.swift": "class Car {\n  func startEngine() {}\n}\n",
    "lib/Waiter.swift": "extension XCUIElement {\n  func pollForExistence() {}\n}\n",
    "lib/Bike.swift": "class Bike {\n  func startEngine() {}\n}\n",
    "lib/Garage.swift": `class Garage {
  var cars: [Car] = []
  var byPlate: [String: Car] = [:]
  var bikes: [Bike] = []
  func param(fleet: [Car]) {
    fleet[0].startEngine()
    fleet.first!.startEngine()
    fleet.last?.startEngine()
    fleet.randomElement()?.startEngine()
  }
  func local(fleet: [Car]) {
    let row: Array<Car> = fleet
    row[1].startEngine()
  }
  func field() {
    cars[0].startEngine()
    cars.first?.startEngine()
    self.cars.popLast()?.startEngine()
    byPlate["a"]?.startEngine()
  }
  func bike() {
    bikes[0].startEngine()
    bikes.first!.startEngine()
  }
  func library() {
    app.buttons[].pollForExistence()
  }
  func unknown(items: [Int]) {
    items[0].startEngine()
  }
}
`,
  };
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-swift-elements-"));
    for (const [f, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, "app", f)), { recursive: true });
      await writeFile(join(dir, "app", f), text);
    }
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("reaches the element's method, never the namesake of another type", async () => {
    const out = join(dir, "out");
    await analyze({ projectRoot: join(dir, "app"), outputDir: out, lsp: false, gitHistory: false });
    const summary = await loadReportSummary(out);
    const links = summary.symbolLinks
      .filter((l) => l.sourceFile === "lib/Garage.swift" && /\.(startEngine|pollForExistence)$/.test(l.callName))
      .map((l) => `${l.sourceSymbol} ${l.callName} -> ${l.targetSymbol}`)
      .sort();
    expect(links).toEqual([
      "Garage.bike bikes.first.startEngine -> Bike.startEngine",
      "Garage.bike bikes[].startEngine -> Bike.startEngine",
      "Garage.field byPlate[].startEngine -> Car.startEngine",
      "Garage.field cars.first.startEngine -> Car.startEngine",
      "Garage.field cars[].startEngine -> Car.startEngine",
      "Garage.field self.cars.popLast().startEngine -> Car.startEngine",
      "Garage.local row[].startEngine -> Car.startEngine",
      "Garage.param fleet.first.startEngine -> Car.startEngine",
      "Garage.param fleet.last.startEngine -> Car.startEngine",
      "Garage.param fleet.randomElement().startEngine -> Car.startEngine",
      "Garage.param fleet[].startEngine -> Car.startEngine",
    ]);
  });
});
