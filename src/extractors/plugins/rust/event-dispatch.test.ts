import { describe, it, expect } from "vitest";
import "../../registry.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { scanLinks } from "../../../core/scan-testkit.js";

const EVENT_MAP = `use crate::event_handler::*;
pub fn init(squad: Weak<SquadManager>) -> AFPlugin {
  AFPlugin::new()
    .name("League-Squad")
    .event(SquadEvent::SignPlayer, sign_player_handler)
    .event(
      SquadEvent::ReadLineup,
      read_lineup_handler,
    )
}`;

describe("af-dispatch (an event-dispatch library)", () => {
  it("reads the handler registered for each event", () => {
    expect(extractWithRegex(EVENT_MAP, "core/league-squad/src/event_map.rs", "rust").messageHandlers).toEqual([
      { message: "SquadEvent::SignPlayer", handler: "sign_player_handler", line: 5 },
      { message: "SquadEvent::ReadLineup", handler: "read_lineup_handler", line: 6 },
    ]);
  });

  it("joins a Flutter call of a generated event class to the Rust handler registered for it", async () => {
    const links = await scanLinks(
      {
        "core/league-squad/src/event_map.rs": EVENT_MAP,
        "core/league-squad/src/event_handler.rs": `pub(crate) async fn sign_player_handler(data: AFPluginData<SignPlayerPayload>) -> DataResult<Player, LeagueError> {
  let player = squad.sign_player_with_params(params).await?;
  data_result_ok(player)
}
pub(crate) async fn read_lineup_handler() -> DataResult<Lineup, LeagueError> {
  Ok(())
}`,
        "app/lib/squad/squad_service.dart": `class SquadBackendService {
  static Future<Result<Player, LeagueError>> signPlayer({required String name}) {
    final payload = SignPlayerPayload.create()..name = name;
    return SquadEventSignPlayer(payload).send();
  }
}`,
      },
      "dispatch:af-dispatch",
    );
    expect(links.map((l) => `${l.sourceSymbol} -${l.callName}-> ${l.targetFile}::${l.targetSymbol}`)).toEqual([
      "SquadBackendService.signPlayer -SquadEventSignPlayer-> core/league-squad/src/event_handler.rs::sign_player_handler",
      "SquadBackendService.signPlayer -SquadEventSignPlayer.send-> core/league-squad/src/event_handler.rs::sign_player_handler",
    ]);
  });
});
