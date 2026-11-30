import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";

/**
 * The screen a mobile app opens on is `startup: "main"`: an Android activity with a `MAIN` + `LAUNCHER`
 * filter (through an alias too; a TV launcher as well), a Flutter app's `home:` / `initialRoute`, a SwiftUI
 * app's `WindowGroup`. A deep-link activity is none. An Android screen is an activity or a fragment, not a React page.
 */
describe("a mobile app's launch screen", () => {
  let base: string;
  let out: string;
  const put = (rel: string, text: string) => {
    mkdirSync(dirname(join(base, "repo", rel)), { recursive: true });
    writeFileSync(join(base, "repo", rel), text);
  };
  const kotlin = (cls: string, base = "Activity", body = "") =>
    `package com.example.league\nimport android.app.Activity\nclass ${cls} : ${base}() {\n  override fun onCreate() { ${body} }\n}\n`;
  let screens: Array<{ name: string; formType: string; startup?: string }>;

  beforeAll(async () => {
    base = mkdtempSync(join(tmpdir(), "clarifydoc-launch-"));
    out = join(base, "out");
    put("droid/app/src/main/AndroidManifest.xml", `<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.example.league">
  <application>
    <activity android:name=".ClubsActivity"/>
    <activity android:name=".KickoffActivity" android:exported="true">
      <intent-filter>
        <action android:name="android.intent.action.MAIN"/>
        <category android:name="android.intent.category.LAUNCHER"/>
      </intent-filter>
    </activity>
    <activity android:name=".MatchLinkActivity" android:exported="true">
      <intent-filter>
        <action android:name="android.intent.action.VIEW"/>
        <category android:name="android.intent.category.DEFAULT"/>
        <data android:scheme="https" android:host="league.example.com"/>
      </intent-filter>
    </activity>
    <activity android:name=".GarageTvActivity">
      <intent-filter>
        <action android:name="android.intent.action.MAIN"/>
        <category android:name="android.intent.category.LEANBACK_LAUNCHER"/>
      </intent-filter>
    </activity>
    <activity android:name=".BenchActivity" android:enabled="false">
      <intent-filter>
        <action android:name="android.intent.action.MAIN"/>
        <category android:name="android.intent.category.LAUNCHER"/>
      </intent-filter>
    </activity>
    <activity android:name=".TrainingActivity"/>
    <activity-alias android:name=".TrainingAlias" android:targetActivity=".TrainingActivity">
      <intent-filter>
        <action android:name="android.intent.action.MAIN"/>
        <category android:name="android.intent.category.LAUNCHER"/>
      </intent-filter>
    </activity-alias>
  </application>
</manifest>
`);
    const dir = "droid/app/src/main/java/com/example/league";
    put(`${dir}/ClubsActivity.kt`, kotlin("ClubsActivity"));
    put(`${dir}/KickoffActivity.kt`, kotlin("KickoffActivity", "Activity", "startActivity(Intent(this, ClubsActivity::class.java))"));
    put(`${dir}/MatchLinkActivity.kt`, kotlin("MatchLinkActivity"));
    put(`${dir}/GarageTvActivity.kt`, kotlin("GarageTvActivity"));
    put(`${dir}/BenchActivity.kt`, kotlin("BenchActivity"));
    put(`${dir}/TrainingActivity.kt`, kotlin("TrainingActivity"));
    put(`${dir}/SquadFragment.kt`, "package com.example.league\nimport androidx.fragment.app.Fragment\nclass SquadFragment : Fragment()\n");
    put("flutter/pubspec.yaml", "name: league\ndependencies:\n  flutter:\n    sdk: flutter\n");
    put("flutter/lib/main.dart", `import 'package:flutter/material.dart';
import 'kickoff_page.dart';
import 'clubs_page.dart';
void main() { runApp(const LeagueApp()); }
class LeagueApp extends StatelessWidget {
  const LeagueApp({super.key});
  @override
  Widget build(BuildContext context) {
    return MaterialApp(initialRoute: '/kickoff', routes: {'/clubs': (c) => ClubsPage(), '/kickoff': (c) => KickoffPage()});
  }
}
`);
    for (const [file, cls] of [["kickoff_page", "KickoffPage"], ["clubs_page", "ClubsPage"], ["training_page", "TrainingPage"]] as const) {
      put(`flutter/lib/${file}.dart`, `import 'package:flutter/material.dart';\nclass ${cls} extends StatelessWidget {\n  @override\n  Widget build(BuildContext context) { return Scaffold(body: Text('${cls}')); }\n}\n`);
    }
    put("flutter/lib/home_app.dart", `import 'package:flutter/material.dart';
import 'training_page.dart';
class TrainingApp extends StatelessWidget {
  @override
  Widget build(BuildContext context) { return MaterialApp(home: TrainingPage()); }
}
`);
    put("ios/LeagueApp.swift", "import SwiftUI\n@main\nstruct LeagueApp: App {\n  var body: some Scene { WindowGroup { MatchdayView() } }\n}\n");
    put("ios/MatchdayView.swift", 'import SwiftUI\nstruct MatchdayView: View {\n  var body: some View { NavigationLink("Clubs", destination: SquadView()) }\n}\n');
    put("ios/SquadView.swift", 'import SwiftUI\nstruct SquadView: View {\n  var body: some View { Text("Squad") }\n}\n');
    await analyze({ projectRoot: join(base, "repo"), outputDir: out, lsp: false, gitHistory: false, stableOutput: true });
    screens = ((await loadReportSummary(out)).screens ?? []) as typeof screens;
  }, 90_000);
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  const startup = (name: string) => screens.find((s) => s.name === name)?.startup;

  it("marks the activity whose filter is MAIN + LAUNCHER, an alias's target and a TV launcher; not a deep link", () => {
    expect(startup("KickoffActivity")).toBe("main");
    expect(startup("TrainingActivity")).toBe("main");
    expect(startup("GarageTvActivity")).toBe("main");
    expect(startup("ClubsActivity")).toBeUndefined();
    expect(startup("MatchLinkActivity")).toBeUndefined();
    expect(startup("BenchActivity")).toBeUndefined();
  });

  it("labels an activity and a fragment as Android screens", () => {
    expect(screens.find((s) => s.name === "KickoffActivity")?.formType).toBe("AndroidActivity");
    expect(screens.find((s) => s.name === "SquadFragment")?.formType).toBe("AndroidFragment");
  });

  it("marks the Flutter screen `initialRoute` names and a `home:` screen", () => {
    expect(startup("KickoffPage")).toBe("main");
    expect(startup("TrainingPage")).toBe("main");
    expect(startup("ClubsPage")).toBeUndefined();
  });

  it("marks the SwiftUI view a WindowGroup opens, and labels it SwiftUI", () => {
    expect(startup("MatchdayView")).toBe("main");
    expect(startup("SquadView")).toBeUndefined();
    expect(screens.find((s) => s.name === "MatchdayView")?.formType).toBe("SwiftUIPage");
  });
});
