import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";
import "./meta.js";

/**
 * A click handed the callback the widget itself was handed (`InkWell(onTap: onTap)`, `onTap: widget.onTap` in a State)
 * runs what the parent passes (E-436): the click's handler is a function that calls the callback, and value flow joins
 * that call to the parent's function — never to a top-level function of the same name in another file (real-repo FP:
 * a third of a mobile app's clicks named a callback field and reached nothing).
 */
const FILES: Record<string, string> = {
  "pubspec.yaml": "name: league\ndependencies:\n  dio: ^5.0.0\n  flutter:\n    sdk: flutter\n",
  "lib/club_api.dart": `import 'package:dio/dio.dart';

class ClubApi {
  Future<void> signPlayer(String id) async { await Dio().post('/api/v2/clubs/players'); }
  Future<void> sellPlayer(String id) async { await Dio().delete('/api/v2/clubs/players'); }
}
`,
  "lib/util.dart": `import 'package:dio/dio.dart';

void onTap() { Dio().delete('/api/decoy'); }
void onSelected() { Dio().delete('/api/decoy'); }
`,
  "lib/transfer_card.dart": `import 'package:flutter/material.dart';

class TransferCard extends StatelessWidget {
  const TransferCard({super.key, required this.onTap, this.onLongPress});
  final VoidCallback onTap;
  final VoidCallback? onLongPress;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      onLongPress: onLongPress,
      child: const Text('Sign'),
    );
  }
}

class SellCard extends StatefulWidget {
  const SellCard({super.key, required this.onSelected});
  final void Function(String) onSelected;
  @override
  State<SellCard> createState() => _SellCardState();
}

class _SellCardState extends State<SellCard> {
  @override
  Widget build(BuildContext context) {
    return GestureDetector(onTap: widget.onSelected, child: const Text('Sell'));
  }
}

class Badge extends StatelessWidget {
  const Badge({super.key, required this.onTap});
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) {
    return InkWell(onTap: enabled ? onTap : null, child: const Text('b'));
  }
  bool get enabled => true;
}
`,
  "lib/injury_badge.dart": `import 'package:flutter/material.dart';

class InjuryBadge extends StatelessWidget {
  const InjuryBadge({super.key, required this.onTap, this.onLongPress});
  final VoidCallback onTap;
  final VoidCallback? onLongPress;
  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap
          ? () {
              onLongPress?.call();
            }
          : null,
      onLongPress: onLongPress,
      child: const Text('b'),
    );
  }
}
`,
  "lib/squad_page.dart": `import 'package:flutter/material.dart';
import 'club_api.dart';
import 'transfer_card.dart';

class SquadPage extends StatefulWidget {
  const SquadPage({super.key});
  @override
  State<SquadPage> createState() => _SquadPageState();
}

class _SquadPageState extends State<SquadPage> {
  final ClubApi _api = ClubApi();

  Future<void> _signPlayer() async { await _api.signPlayer('7'); }
  Future<void> _sellPlayer(String id) async { await _api.sellPlayer(id); }

  @override
  Widget build(BuildContext context) {
    return Column(children: [
      TransferCard(onTap: _signPlayer),
      SellCard(onSelected: _sellPlayer),
    ]);
  }
}
`,
};

describe.each([["tree-sitter", undefined], ["regex", "no-tree-sitter:dart"]])("Dart callback fields as click handlers (%s front end)", (name, features) => {
  let dir = "";
  let summary: ProjectAnalysis;
  let saved: string | undefined;
  beforeAll(async () => {
    saved = process.env.CLARIFYDOC_FEATURES;
    if (features) process.env.CLARIFYDOC_FEATURES = features;
    else delete process.env.CLARIFYDOC_FEATURES;
    dir = await mkdtemp(join(tmpdir(), "cd-dart-callback-field-"));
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

  const handlersOf = (file: string) => (summary.interactiveElements ?? []).filter((e) => e.filePath === file).map((e) => `${e.event}=${e.handler}`);
  const reaches = (from: RegExp) =>
    summary.symbolLinks.filter((l) => l.sourceFile === "lib/transfer_card.dart" && from.test(l.sourceSymbol) && l.relation !== "reference").map((l) => `${l.targetFile}::${l.targetSymbol}`);

  it("names the callback a click runs as a function of its own, also inside a one-line condition", () => {
    const handlers = handlersOf("lib/transfer_card.dart");
    expect(handlers.some((h) => /^onTap=<onTap@11>$/.test(h)), JSON.stringify(handlers)).toBe(true);
    expect(handlers.some((h) => /^onTap=<onTap@28>$/.test(h)), JSON.stringify(handlers)).toBe(true);
    // `enabled ? onTap : null` (Badge) is the callback's click too: a function of its own, not the bare name.
    expect(handlers.filter((h) => /^onTap=<onTap@\d+>$/.test(h)), JSON.stringify(handlers)).toHaveLength(3);
    expect(handlers).not.toContain("onTap=onTap");
  });

  it("leaves a conditional written over lines to its own expansion, and still names the single-line bare callback", () => {
    const handlers = handlersOf("lib/injury_badge.dart");
    expect(handlers.some((h) => /^onTap=<onTap@/.test(h)), JSON.stringify(handlers)).toBe(false);
    expect(handlers.some((h) => /^onLongPress=<onLongPress@15>$/.test(h)), JSON.stringify(handlers)).toBe(true);
  });

  if (name === "tree-sitter") {
    it("links the click on a callback field to the function the parent passes", () => {
      expect(reaches(/<onTap@11>$/)).toEqual(["lib/squad_page.dart::_SquadPageState._signPlayer"]);
    });

    it("links the click on widget.<callback> to the parent's function, never to a top-level namesake", () => {
      expect(reaches(/<onTap@28>$/)).toEqual(["lib/squad_page.dart::_SquadPageState._sellPlayer"]);
    });

    it("states no link for a callback the parent does not pass", () => {
      expect(reaches(/<onLongPress@12>$/)).toEqual([]);
    });
  }
});
