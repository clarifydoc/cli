/** Manifests of Android with components written in every way, and classes of the name in other packages, modules and files. */
const manifest = (path, ...facts) => ({ path, language: "springxml", facts: { routeFacts: facts } });
const fact = (package_, ...names) => ({ kind: "android-manifest", line: 1, data: { package: package_, components: names.map((name, n) => ({ tag: n % 2 ? "service" : "activity", name, line: n + 3, enabled: true })) } });
const code = (path, package_, ...names) => ({ path, package: package_, classes: names.map((name, n) => ({ name, kind: "class", line: 10 + n })) });

const files = [
  manifest("app/src/main/AndroidManifest.xml", { kind: "other", line: 1, data: "x" },
    fact("com.league", ".ui.ClubActivity", "SyncService", "com.league.ui.ClubActivity", "com.garage.Bay", "com.league.Sync$Worker", ".Missing", ".ui.Twice", "Remote", "ui.ClubActivity", "", ".", ".ui.", "constructor"),
    fact("com.league", ".ui.ClubActivity", ".Late")),
  manifest("app/src/debug/AndroidManifest.xml", fact(null, ".ui.ClubActivity", "SyncService", "com.league.SyncService", "league.SyncService", ".league.SyncService", "eague.SyncService", ".SyncService", ".ui.Twice")),
  manifest("tool/AndroidManifest.xml", fact("", ".Bare", "Bare", "Wrench", ".Wrench")),
  manifest("AndroidManifest.xml", fact("com.league", ".SyncService", ".Late", ".Remote")),
  manifest("src/AndroidManifest.xml", fact("com.league", ".Root")),
  manifest("app/src/main/res/values.xml", { kind: "other", line: 1, data: {} }),
  { path: "app/src/main/beans.xml", language: "springxml", classes: [{ name: "Late", line: 2 }] },
  code("app/src/main/java/com/league/ui/ClubActivity.java", "com.league.ui", "ClubActivity", "Twice"),
  code("app/src/main/java/com/league/ui/Twice.kt", "com.league.ui", "Twice", "Twice"),
  code("app/src/main/java/com/league/SyncService.kt", "com.league", "SyncService", "Late", "constructor"),
  code("app/src/main/java/com/other/SyncService.java", "com.other", "SyncService", "ClubActivity"),
  code("application/src/main/java/com/league/Remote.java", "com.league", "Remote"),
  code("app/src/main/java/com/garage/Bay.java", "com.garage", "Bay"),
  code("tool/Bare.java", undefined, "Bare"),
  code("tool/src/Wrench.java", "tool", "Wrench"),
  code("src/Root.java", "com.league", "Root"),
];

export const MANIFESTS = { files, ask: [["dispatch", ["android-manifest.java"]]] };
