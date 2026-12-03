import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";
import "./meta.js";

/**
 * A click handed the callback inside a one-line wrapper — `enabled ? onTap : null`, `onTap ?? () => …`,
 * `onTap?.call`, `widget.onTap as VoidCallback?` — runs what the parent passes, as the bare `onTap: onTap` does.
 */
const FILES: Record<string, string> = {
  "pubspec.yaml": "name: league\ndependencies:\n  dio: ^5.0.0\n  flutter:\n    sdk: flutter\n",
  "lib/garage_api.dart": `import 'package:dio/dio.dart';

class GarageApi {
  Future<void> parkCar(String id) async { await Dio().post('/api/v2/garages/cars'); }
  Future<void> sellCar(String id) async { await Dio().delete('/api/v2/garages/cars'); }
  Future<void> washCar(String id) async { await Dio().put('/api/v2/garages/wash'); }
  Future<void> fuelCar(String id) async { await Dio().patch('/api/v2/garages/fuel'); }
}
`,
  "lib/util.dart": `import 'package:dio/dio.dart';

void onTap() { Dio().delete('/api/decoy'); }
`,
  "lib/car_tiles.dart": `import 'package:flutter/material.dart';

class ParkTile extends StatelessWidget {
  const ParkTile({super.key, required this.onTap, this.enabled = true});
  final VoidCallback onTap;
  final bool enabled;
  @override
  Widget build(BuildContext context) {
    return InkWell(onTap: enabled ? onTap : null, child: const Text('park'));
  }
}

class SellTile extends StatelessWidget {
  const SellTile({super.key, this.onTap});
  final VoidCallback? onTap;
  @override
  Widget build(BuildContext context) {
    return InkWell(onTap: onTap ?? () => Navigator.of(context).pop(), child: const Text('sell'));
  }
}

class WashTile extends StatelessWidget {
  const WashTile({super.key, this.onTap, this.disabled = false});
  final VoidCallback? onTap;
  final bool disabled;
  @override
  Widget build(BuildContext context) {
    return InkWell(onTap: disabled ? null : onTap, child: const Text('wash'));
  }
}

class FuelTile extends StatefulWidget {
  const FuelTile({super.key, this.onTap});
  final VoidCallback? onTap;
  @override
  State<FuelTile> createState() => _FuelTileState();
}

class _FuelTileState extends State<FuelTile> {
  @override
  Widget build(BuildContext context) {
    return InkWell(onTap: widget.onTap as void Function()?, child: const Text('fuel'));
  }
}

class CallTile extends StatelessWidget {
  const CallTile({super.key, this.onTap});
  final VoidCallback? onTap;
  @override
  Widget build(BuildContext context) {
    return InkWell(onTap: onTap?.call, child: const Text('call'));
  }
}

class AliasTile extends StatelessWidget {
  const AliasTile({super.key, this.onTap, this.isAlias = false});
  final VoidCallback? onTap;
  final bool isAlias;
  @override
  Widget build(BuildContext context) {
    return InkWell(onTap: isAlias ? onTap : null, child: const Text('alias'));
  }
}

class SplitTile extends StatelessWidget {
  const SplitTile({super.key, this.onTap, this.enabled = true});
  final VoidCallback? onTap;
  final bool enabled;
  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: enabled ? onTap
          : () { Navigator.of(context).pop(); },
      child: const Text('split'),
    );
  }
}
`,
  "lib/garage_page.dart": `import 'package:flutter/material.dart';
import 'garage_api.dart';
import 'car_tiles.dart';

class GaragePage extends StatefulWidget {
  const GaragePage({super.key});
  @override
  State<GaragePage> createState() => _GaragePageState();
}

class _GaragePageState extends State<GaragePage> {
  final GarageApi _api = GarageApi();

  Future<void> _park() async { await _api.parkCar('7'); }
  Future<void> _sell() async { await _api.sellCar('7'); }
  Future<void> _wash() async { await _api.washCar('7'); }
  Future<void> _fuel() async { await _api.fuelCar('7'); }

  @override
  Widget build(BuildContext context) {
    return Column(children: [
      ParkTile(onTap: _park),
      SellTile(onTap: _sell),
      WashTile(onTap: _wash),
      FuelTile(onTap: _fuel),
    ]);
  }
}
`,
};

describe.each([["tree-sitter", undefined], ["regex", "no-tree-sitter:dart"]])("Dart callbacks inside a one-line wrapper (%s front end)", (name, features) => {
  let dir = "";
  let summary: ProjectAnalysis;
  let saved: string | undefined;
  beforeAll(async () => {
    saved = process.env.CLARIFYDOC_FEATURES;
    if (features) process.env.CLARIFYDOC_FEATURES = features;
    else delete process.env.CLARIFYDOC_FEATURES;
    dir = await mkdtemp(join(tmpdir(), "cd-dart-callback-wrapped-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
      await writeFile(join(dir, "app", rel), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 120_000);
  afterAll(async () => {
    if (saved === undefined) delete process.env.CLARIFYDOC_FEATURES;
    else process.env.CLARIFYDOC_FEATURES = saved;
    await rm(dir, { recursive: true, force: true });
  });

  it("names each wrapped callback a click runs as a function of its own", () => {
    const handlers = (summary.interactiveElements ?? []).filter((e) => e.filePath === "lib/car_tiles.dart").map((e) => `${e.event}=${e.handler}`);
    for (const line of [9, 18, 28, 42, 51, 61]) expect(handlers.some((h) => h === `onTap=<onTap@${line}>`), JSON.stringify(handlers)).toBe(true);
    // A condition continued on the next line is the element's own expansion, not a wrapped callback.
    expect(handlers.some((h) => /^onTap=<onTap@72>$/.test(h)), JSON.stringify(handlers)).toBe(false);
  });

  if (name === "tree-sitter") {
    it("links each click to the function the parent passes, never to the top-level namesake", () => {
      const reach = (line: number) =>
        summary.symbolLinks.filter((l) => l.sourceFile === "lib/car_tiles.dart" && l.sourceSymbol.endsWith(`<onTap@${line}>`) && l.relation !== "reference").map((l) => `${l.targetFile}::${l.targetSymbol}`);
      expect(reach(9)).toEqual(["lib/garage_page.dart::_GaragePageState._park"]);
      expect(reach(18)).toEqual(["lib/garage_page.dart::_GaragePageState._sell"]);
      expect(reach(28)).toEqual(["lib/garage_page.dart::_GaragePageState._wash"]);
      expect(reach(42)).toEqual(["lib/garage_page.dart::_GaragePageState._fuel"]);
    });
  }
});
