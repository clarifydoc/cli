import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";
import "./meta.js";

/**
 * A click handed a callback field reaches the closure a parent writes out for it, whatever the closure holds
 * (`CompactCard(onTap: () => _api.signPlayer('9'))`, a block body), and a callback forwarded through two widgets
 * reaches the function the outermost parent passes (E-436 step 2). A closure passed for another argument and a
 * top-level function of the same name never become the target.
 */
const FILES: Record<string, string> = {
  "pubspec.yaml": "name: league\ndependencies:\n  dio: ^5.0.0\n  flutter:\n    sdk: flutter\n",
  "lib/club_api.dart": `import 'package:dio/dio.dart';

class ClubApi {
  Future<void> signPlayer(String id) async { await Dio().post('/api/v2/clubs/players'); }
}
`,
  "lib/util.dart": `import 'package:dio/dio.dart';

void onTap() { Dio().delete('/api/decoy'); }
`,
  "lib/compact_card.dart": `import 'package:flutter/material.dart';

class CompactCard extends StatelessWidget {
  const CompactCard({super.key, required this.onTap, this.onLongPress});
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

class Outer extends StatelessWidget {
  const Outer({super.key, required this.onTap});
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) {
    return Inner(onTap: onTap);
  }
}

class Inner extends StatefulWidget {
  const Inner({super.key, required this.onTap});
  final VoidCallback onTap;
  @override
  State<Inner> createState() => _InnerState();
}

class _InnerState extends State<Inner> {
  @override
  Widget build(BuildContext context) {
    return GestureDetector(onTap: widget.onTap, child: const Text('x'));
  }
}
`,
  "lib/squad_page.dart": `import 'package:flutter/material.dart';
import 'club_api.dart';
import 'compact_card.dart';

class SquadPage extends StatefulWidget {
  const SquadPage({super.key});
  @override
  State<SquadPage> createState() => _SquadPageState();
}

class _SquadPageState extends State<SquadPage> {
  final ClubApi _api = ClubApi();
  Future<void> _signPlayer() async { await _api.signPlayer('7'); }

  @override
  Widget build(BuildContext context) {
    return Column(children: [
      CompactCard(onTap: () => _api.signPlayer('9')),
      CompactCard(onTap: () {
        _api.signPlayer('8');
      }),
      Outer(onTap: _signPlayer),
    ]);
  }
}
`,
  "lib/bench_page.dart": `import 'package:flutter/material.dart';
import 'club_api.dart';
import 'compact_card.dart';

class BenchPage extends StatelessWidget {
  const BenchPage({super.key});
  @override
  Widget build(BuildContext context) {
    final ClubApi api = ClubApi();
    return Column(children: [
      CompactCard(onTap: () {}, onLongPress: () => api.signPlayer('3')),
    ]);
  }
}
`,
};

describe("Dart callback fields handed inline closures and forwarded through widgets", () => {
  let dir = "";
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-dart-callback-closure-"));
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

  const reaches = (file: string, from: RegExp) =>
    summary.symbolLinks.filter((l) => l.sourceFile === file && from.test(l.sourceSymbol) && l.relation !== "reference").map((l) => `${l.targetFile}::${l.targetSymbol}`);

  it("links the click to the closures the parent writes out, and to nothing else", () => {
    const got = reaches("lib/compact_card.dart", /<onTap@10>$/);
    expect(got, JSON.stringify(got)).toContain("lib/squad_page.dart::_SquadPageState.build.<onTap@18>");
    expect(got).toContain("lib/squad_page.dart::_SquadPageState.build.<onTap@19>");
    expect(got.join(), "decoy").not.toContain("util.dart");
    expect(got.join(), "other argument").not.toContain("bench_page.dart");
  });

  it("links the closure on to the method it calls", () => {
    const got = reaches("lib/squad_page.dart", /<onTap@18>$/);
    expect(got.join(), JSON.stringify(got)).toContain("club_api.dart::ClubApi.signPlayer");
  });

  it("keeps a closure for another argument out of the click on onTap", () => {
    const got = reaches("lib/compact_card.dart", /<onLongPress@11>$/);
    expect(got.join(), JSON.stringify(got)).toContain("bench_page.dart::BenchPage.build.<onLongPress@11>");
    expect(got.join()).not.toContain("<onTap@");
  });

  it("follows a callback forwarded through two widgets to the function the outer parent passes", () => {
    const got = reaches("lib/compact_card.dart", /<onTap@36>$/);
    expect(got, JSON.stringify(got)).toEqual(["lib/squad_page.dart::_SquadPageState._signPlayer"]);
  });
});
