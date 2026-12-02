import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";
import "./meta.js";

/**
 * A closure that pops a dialog or sheet with a value (`onTap: () => Navigator.of(ctx).pop(true)`) inside the call an
 * enclosing method awaits hands that value to the code after the call: the click goes on to what the method does
 * with the answer. A pop with no value, a sheet nobody awaits and a closure written in `build` (which never awaits)
 * give the click no such way on.
 */
const FILES: Record<string, string> = {
  "pubspec.yaml": "name: league\ndependencies:\n  dio: ^5.0.0\n  flutter:\n    sdk: flutter\n",
  "lib/club_api.dart": `import 'package:dio/dio.dart';

class ClubApi {
  Future<void> sellPlayer(String id) async { await Dio().delete('/api/v2/clubs/players'); }
}
`,
  "lib/squad_page.dart": `import 'package:flutter/material.dart';
import 'club_api.dart';

class SquadPage extends StatefulWidget {
  const SquadPage({super.key});
  @override
  State<SquadPage> createState() => _SquadPageState();
}

class _SquadPageState extends State<SquadPage> {
  final ClubApi _api = ClubApi();

  Future<void> _confirmSale() async {
    final sure = await showAlertSheet<bool>(
      context: context,
      actions: [
        ButtonComponent(
          onTap: () => Navigator.of(context).pop(true),
        ),
      ],
    );
    if (sure == true) {
      await _api.sellPlayer('7');
    }
  }

  Future<void> _confirmTransfer() async {
    final choice = await showAlertSheet<bool>(
      context: context,
      actions: [
        ButtonComponent(onPressed: () => Navigator.pop(sheetContext, true)),
        ButtonComponent(onTap: () => context.pop(false)),
        ButtonComponent(onTap: () => ctx.pop(false)),
      ],
    );
    if (choice == true) await _api.sellPlayer('6');
  }

  Future<void> _justClose() async {
    await showAlertSheet<bool>(
      context: context,
      actions: [
        ButtonComponent(
          onTap: () => Navigator.of(context).pop(),
        ),
      ],
    );
    await _api.sellPlayer('8');
  }

  void _unawaited() {
    showAlertSheet<bool>(
      context: context,
      actions: [
        ButtonComponent(
          onTap: () => Navigator.of(context).pop(false),
        ),
      ],
    );
    _api.sellPlayer('9');
  }

  @override
  Widget build(BuildContext context) {
    return Column(children: [
      ButtonComponent(onTap: () => Navigator.of(context).pop(1)),
      ButtonComponent(onTap: _confirmSale),
    ]);
  }
}
`,
};

describe("Dart dialog results resume the awaiting method", () => {
  let dir = "";
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-dart-dialog-result-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
      await writeFile(join(dir, "app", rel), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 120_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const reaches = (from: RegExp) =>
    summary.symbolLinks.filter((l) => l.sourceFile === "lib/squad_page.dart" && from.test(l.sourceSymbol) && l.relation !== "reference").map((l) => l.targetSymbol);

  it("links the closure that pops a value to the method awaiting the sheet", () => {
    const got = reaches(/_confirmSale\.<onTap@\d+>$/);
    expect(got, JSON.stringify(got)).toContain("_SquadPageState._confirmSale");
  });

  it("states the link as a guess of its own strategy, never a direct fact", () => {
    const links = summary.symbolLinks.filter((l) => /_confirmSale\.<onTap@\d+>$/.test(l.sourceSymbol) && l.targetSymbol === "_SquadPageState._confirmSale");
    expect(links.map((l) => `${l.confidence} ${l.strategy} ${l.relation}`)).toEqual(["INFERRED dialog-result calls"]);
  });

  it("reads the expression-bodied pops: Navigator.pop(ctx, v), context.pop(v), ctx.pop(v)", () => {
    const got = reaches(/_confirmTransfer\.<on(?:Tap|Pressed)@\d+>$/);
    expect(got.filter((t) => t === "_SquadPageState._confirmTransfer")).toHaveLength(3);
  });

  it("links no pop without a value, no sheet nobody awaits and nothing inside build", () => {
    expect(reaches(/_justClose\.<onTap@\d+>$/).join()).not.toContain("_justClose");
    expect(reaches(/_unawaited\.<onTap@\d+>$/).join()).not.toContain("_unawaited");
    expect(reaches(/build\.<onTap@\d+>$/).join()).not.toContain("build");
  });
});
