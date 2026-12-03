import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";
import "./meta.js";

/**
 * A click handed a method of a typed receiver itself (`onPressed: controller.sellCar` with `controller` a parameter or
 * a field of a declared class) runs that method of the receiver's class — never a namesake of another class. Labels
 * written by hand from the sources below.
 */
const FILES: Record<string, string> = {
  "pubspec.yaml": "name: league\ndependencies:\n  dio: ^5.0.0\n  flutter:\n    sdk: flutter\n",
  "lib/car_controller.dart": `import 'package:dio/dio.dart';

class CarController {
  Future<void> sellCar() async { await Dio().delete('/api/v2/cars'); }
  Future<void> parkCar() async { await Dio().post('/api/v2/park'); }
}

class RivalController {
  Future<void> sellCar() async { await Dio().delete('/api/decoy-sell'); }
  Future<void> parkCar() async { await Dio().post('/api/decoy-park'); }
}
`,
  "lib/car_page.dart": `import 'package:flutter/material.dart';
import 'car_controller.dart';

class CarPage extends StatelessWidget {
  const CarPage({super.key});
  @override
  Widget build(BuildContext context) {
    return _row(context, CarController());
  }

  Widget _row(BuildContext context, CarController controller) {
    return Row(children: [
      TextButton(onPressed: controller.sellCar, child: const Text('sell')),
    ]);
  }
}

class CarFields extends State<CarPage> {
  final CarController _model = CarController();
  @override
  Widget build(BuildContext context) {
    return TextButton(onPressed: _model.parkCar, child: const Text('park'));
  }
}
`,
};

describe("a method of a typed receiver handed to a widget event", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-dart-tearoff-"));
    for (const [path, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "app", path)), { recursive: true });
      await writeFile(join(dir, "app", path), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 120_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const from = (symbolPrefix: string) =>
    summary.symbolLinks
      .filter((l) => l.sourceFile === "lib/car_page.dart" && l.sourceSymbol.includes(symbolPrefix) && l.relation === "calls")
      .map((l) => `${l.sourceSymbol} -${l.callName}-> ${l.targetFile}:${l.targetSymbol}`)
      .sort();

  it("names a pseudo-function as the click's handler", () => {
    const handlers = (summary.interactiveElements ?? []).filter((e) => e.filePath === "lib/car_page.dart").map((e) => e.handler);
    expect(handlers.every((h) => /^<onPressed@\d+>$/.test(h ?? ""))).toBe(true);
  });
  it("reaches the method of the parameter's class, not the namesake", () => {
    expect(from("<onPressed@13>")).toEqual(["CarPage._row.<onPressed@13> -controller.sellCar-> lib/car_controller.dart:CarController.sellCar"]);
  });
  it("reaches the method of the field's class", () => {
    expect(from("<onPressed@22>")).toEqual(["CarFields.build.<onPressed@22> -_model.parkCar-> lib/car_controller.dart:CarController.parkCar"]);
  });
});
