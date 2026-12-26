import { describe, it, expect } from "vitest";
import { scanLinks } from "../../../core/scan-testkit.js";

/** The links from a dispatched event or job to its handler that the analyzer draws over these files. */
const eventLinks = (files: Record<string, string>) => scanLinks(files, "dispatch:laravel-events");

describe("Laravel events → listeners", () => {
  it("links each dispatching callable to every listener whose handle() takes the event", async () => {
    const links = await eventLinks({
      "app/Http/Controllers/MatchController.php": `<?php
namespace App\\Http\\Controllers;
use App\\Events\\MatchPlayed;
class MatchController {
  public function finish($id) {
    $match = Match::find($id);
    event(new MatchPlayed($match));
    return response()->json($match);
  }
  public function abandon($id) {
    MatchAbandoned::dispatch($id);
  }
  public function show($id) {
    return new MatchResource(Match::find($id));
  }
}`,
      "app/Listeners/UpdateLeagueTable.php": `<?php
namespace App\\Listeners;
use App\\Events\\MatchPlayed;
class UpdateLeagueTable {
  public function handle(MatchPlayed $event): void { $event->match->club->increment('points'); }
}`,
      "app/Listeners/NotifySupporters.php": `<?php
class NotifySupporters {
  public function handle(\\App\\Events\\MatchPlayed|MatchAbandoned $event) {}
}`,
      "app/Http/Middleware/Authenticate.php": `<?php
class Authenticate {
  public function handle(Request $request, Closure $next) { return $next(new Request()); }
}`,
    });
    expect(links.map((l) => `${l.sourceSymbol} -> ${l.targetSymbol} (${l.callName})`).sort()).toEqual([
      "MatchController.abandon -> NotifySupporters.handle (MatchAbandoned.dispatch)",
      "MatchController.finish -> NotifySupporters.handle (event(MatchPlayed))",
      "MatchController.finish -> UpdateLeagueTable.handle (event(MatchPlayed))",
    ]);
  });

  it("links a dispatched job to its handle(), by a name only one class carries", async () => {
    const links = await eventLinks({
      "app/Http/Controllers/TransferController.php": `<?php
class TransferController {
  public function sign() { SettleFee::dispatch(1); }
  public function loan() { dispatch(new ScoutReport(2)); }
  public function sell() { Garage::dispatch(3); }
}`,
      "app/Jobs/SettleFee.php": `<?php
namespace App\\Jobs;
class SettleFee implements ShouldQueue { public function handle() {} }`,
      "app/Jobs/ScoutReport.php": `<?php
class ScoutReport { public function handle(Scouts $scouts) {} }`,
      "app/A/Garage.php": `<?php
class Garage { public function handle() {} }`,
      "app/B/Garage.php": `<?php
class Garage { public function handle() {} }`,
    });
    expect(links.map((l) => `${l.sourceSymbol} -> ${l.targetSymbol} (${l.callName})`).sort()).toEqual([
      "TransferController.loan -> ScoutReport.handle (dispatch(ScoutReport))",
      "TransferController.sign -> SettleFee.handle (SettleFee.dispatch)",
    ]);
  });

  it("a job name two classes share resolves by the use import or the namespace, never by the leaf", async () => {
    const links = await eventLinks({
      "app/Http/Controllers/ClubController.php": `<?php
namespace App\\Http\\Controllers;
use App\\Jobs\\SyncClub;
class ClubController {
  public function sync() { dispatch(new SyncClub(1)); }
  public function full() { dispatch(new \\App\\Legacy\\SyncClub(1)); }
}`,
      "app/Http/Controllers/PlayerController.php": `<?php
namespace App\\Http\\Controllers;
class PlayerController {
  public function sync() { dispatch(new SyncClub(1)); }
}`,
      "app/Jobs/SyncClub.php": `<?php
namespace App\\Jobs;
class SyncClub { public function handle() {} }`,
      "app/Legacy/SyncClub.php": `<?php
namespace App\\Legacy;
class SyncClub { public function handle() {} }`,
    });
    expect(links.map((l) => `${l.sourceSymbol} -> ${l.targetFile}`).sort()).toEqual([
      "ClubController.full -> app/Legacy/SyncClub.php",
      "ClubController.sync -> app/Jobs/SyncClub.php",
    ]);
  });
});
