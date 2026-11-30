import { describe, it, expect } from "vitest";
import { AndroidManifestComponentsResolver } from "./android-manifest-components.js";
import { androidManifestFacts } from "../shared/android-manifest.js";
import type { ClassInfo, FileAnalysis, RouteFact } from "../../../types/analysis.js";

const manifestText = `<?xml version="1.0"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.example.league">
  <application android:name=".LeagueApp">
    <!-- <activity android:name=".ui.Ghost"/> -->
    <activity android:name=".ui.ClubActivity"/>
    <service android:name="com.example.league.sync.TrainingService"/>
  </application>
</manifest>`;

function manifest(text = manifestText): FileAnalysis {
  const facts: RouteFact[] = [];
  androidManifestFacts(text.split("\n"), facts);
  return { filePath: "app/src/main/AndroidManifest.xml", language: "springxml", classes: [], functions: [], routeFacts: facts } as unknown as FileAnalysis;
}
const code = (filePath: string, packageName: string, name: string): FileAnalysis =>
  ({ filePath, language: "java", packageName, functions: [], classes: [{ name, kind: "class", methods: [], line: 3 } as unknown as ClassInfo] }) as unknown as FileAnalysis;

describe("AndroidManifestComponentsResolver", () => {
  it("links the manifest to the classes it names, resolved against its package", () => {
    const links = new AndroidManifestComponentsResolver().resolve([
      manifest(),
      code("app/src/main/java/com/example/league/ui/ClubActivity.java", "com.example.league.ui", "ClubActivity"),
      code("app/src/main/java/com/example/league/other/ClubActivity.java", "com.example.league.other", "ClubActivity"),
      code("app/src/main/java/com/example/league/sync/TrainingService.java", "com.example.league.sync", "TrainingService"),
      code("app/src/main/java/com/example/league/ui/PlayerActivity.java", "com.example.league.ui", "PlayerActivity"),
      code("app/src/main/java/com/example/league/LeagueApp.java", "com.example.league", "LeagueApp"),
      code("lib/src/main/java/com/example/league/ui/ClubActivity.java", "com.example.league.ui", "ClubActivity"),
    ]);
    expect(links.map((l) => l.targetFile).sort()).toEqual([
      "app/src/main/java/com/example/league/LeagueApp.java",
      "app/src/main/java/com/example/league/sync/TrainingService.java",
      "app/src/main/java/com/example/league/ui/ClubActivity.java",
    ]);
  });

  it("reads a manifest with no package by the package that ends with the written path", () => {
    const links = new AndroidManifestComponentsResolver().resolve([
      manifest(manifestText.replace(' package="com.example.league"', "")),
      code("app/src/main/java/com/example/league/ui/ClubActivity.java", "com.example.league.ui", "ClubActivity"),
      code("app/src/main/java/com/example/league/other/ClubActivity.java", "com.example.league.other", "ClubActivity"),
    ]);
    expect(links.map((l) => l.targetFile)).toEqual(["app/src/main/java/com/example/league/ui/ClubActivity.java"]);
  });
});

describe("androidManifestFacts intent filters", () => {
  it("states each activity's filters and an alias's target; launcherKind tells a launcher from a deep link", async () => {
    const { launcherKind } = await import("../shared/android-manifest.js");
    const facts: RouteFact[] = [];
    androidManifestFacts(`<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.example.league">
  <application>
    <activity android:name=".KickoffActivity">
      <intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter>
    </activity>
    <activity android:name=".MatchLinkActivity">
      <intent-filter><action android:name="android.intent.action.VIEW"/><data android:scheme="https"/></intent-filter>
    </activity>
    <service android:name=".SyncService"/>
    <activity-alias android:name=".TvAlias" android:targetActivity=".GarageActivity">
      <intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LEANBACK_LAUNCHER"/></intent-filter>
    </activity-alias>
  </application>
</manifest>`.split("\n"), facts);
    const comps = (facts[0]!.data as import("../shared/android-manifest.js").AndroidManifestFact).components;
    const by = (n: string) => comps.find((c) => c.name === n)!;
    expect(launcherKind(by(".KickoffActivity").filters)).toBe("phone");
    expect(launcherKind(by(".MatchLinkActivity").filters)).toBeNull();
    expect(by(".MatchLinkActivity").filters![0]!.schemes).toEqual(["https"]);
    expect(by(".SyncService").filters).toBeUndefined();
    expect(by(".TvAlias").target).toBe(".GarageActivity");
    expect(launcherKind(by(".TvAlias").filters)).toBe("tv");
  });
});

describe("a launcher the platform never starts, and components on one line", () => {
  const filter = `<intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter>`;
  const facts = (body: string): import("../shared/android-manifest.js").AndroidManifestFact => {
    const out: RouteFact[] = [];
    androidManifestFacts(`<manifest xmlns:android="http://schemas.android.com/apk/res/android" xmlns:tools="http://schemas.android.com/tools" package="com.example.league"><application>${body}</application></manifest>`.split("\n"), out);
    return out[0]!.data as import("../shared/android-manifest.js").AndroidManifestFact;
  };
  it("marks a disabled, removed or aliased-while-disabled component as disabled", () => {
    const d = facts(`<activity android:name=".ClubActivity" android:enabled="false">${filter}</activity>
<activity android:name=".RemovedActivity" tools:node="remove">${filter}</activity>
<activity android:name=".PlayerActivity"/><activity-alias android:name=".PlayerAlias" android:targetActivity=".PlayerActivity" android:enabled="false">${filter}</activity-alias>`);
    const by = (n: string) => d.components.find((c) => c.name === n)!;
    expect(by(".ClubActivity").disabled).toBe(true);
    expect(by(".RemovedActivity").disabled).toBe(true);
    expect(by(".PlayerAlias").disabled).toBe(true);
    expect(by(".PlayerActivity").disabled).toBeUndefined();
  });
  it("gives a filter to the component it sits in even when the manifest is one line", () => {
    const d = facts(`<activity android:name=".ClubActivity"/><activity android:name=".MatchActivity">${filter}</activity>`);
    expect(d.components.find((c) => c.name === ".ClubActivity")!.filters).toBeUndefined();
    expect(d.components.find((c) => c.name === ".MatchActivity")!.filters).toHaveLength(1);
  });
});
