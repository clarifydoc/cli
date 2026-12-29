/** Worlds for events that a client in Dart sends to a plugin in Rust: handlers by crate, declared twice, and registered twice. */

const method = (name, line, calls = []) => ({ name, line, endLine: line + 3, calls });
const klass = (name, line, methods) => ({ name, extends: null, implements: [], line, endLine: line + 40, methods });
const registered = (message, handler, line = 1) => ({ message, handler, line });

const plugins = [
  {
    path: "league/club/src/events/map.rs",
    facts: { messageHandlers: [
      registered("ClubEvent::SignPlayer", "sign_player"), registered("ClubEvent::Release", "release_player"), registered("ClubEvent::Twice", "twice"), registered("ClubEvent::Missing", "missing"), registered("ClubEvent::Method", "in_class"),
      registered("ClubEvent::Again", "sign_player"), registered("ClubEvent::Again", "again"), registered("ClubEvent::Own", "elsewhere"), registered("ClubEvent::Mixed", "missing"), registered("ClubEvent::Mixed", "missing"), registered("Club::Event::Nested", "again"),
      registered("ClubEvent::Shared", "shared"), registered("ClubEvent::First", "again"), registered("ClubEvent::Late", "missing"),
    ] },
  },
  { path: "league/club/src/handlers.rs", functions: [method("sign_player", 3), method("release_player", 9), method("twice", 15), method("again", 20), method("shared", 26)], classes: [klass("Club", 40, [method("in_class", 41)])] },
  { path: "league/club/src/again.rs", functions: [method("twice", 1), method("late", 5)] },
  { path: "league/cup/src/lib.rs", functions: [method("elsewhere", 1), method("shared", 5), method("late", 9)], facts: { messageHandlers: [registered("ClubEvent::Shared", "shared"), registered("CupEvent::Draw", "elsewhere"), registered("ClubEvent::Late", "late"), registered("ClubEvent::Late", "missing"), registered("ClubEvent::Late", "missing")] } },
  { path: "tools/map.rs", functions: [method("seed", 1)], facts: { messageHandlers: [registered("ToolEvent::Seed", "seed")] } }, { path: "tools/deep/map.rs", functions: [method("seed", 1)] }, { path: "root.rs", functions: [method("whole", 1)], facts: { messageHandlers: [registered("RootEvent::Whole", "whole")] } },
  { path: "tools/none.rs", facts: { messageHandlers: [] }, functions: [method("other", 1)] },
];
const client = {
  path: "app/lib/club.dart",
  functions: [method("sign", 1, ["ClubEventSignPlayer", "ClubEventSignPlayer", "ClubEventSignPlayer.send", "ClubEventSignPlayer(payload).send", "ClubEventSignPlayers", "clubEventSignPlayer", "this.ClubEventSignPlayer", "ClubEventsignPlayer", "ClubEventSignPlayer-x", "ClubEventSignPlayerä"])],
  classes: [klass("ClubPage", 20, [method("open", 21, ["ClubEventRelease", "ClubEventTwice", "ClubEventMissing", "ClubEventMethod", "ClubEventAgain", "ClubEventOwn", "ClubEventMixed", "ClubEvent::Nested", "ClubEventNested", "ClubEventShared", "ClubEventFirst", "ClubEventLate", "CupEventDraw", "ToolEventSeed", "RootEventWhole", "Event", "EventSign"])])],
};
const other = { path: "app/src/lib.rs", functions: [method("run", 1, ["ClubEventSignPlayer"])] };

const asked = (files) => ({ files, ask: [["dispatch", ["af-dispatch.rust"]]] });
export const dispatchWorlds = [asked([...plugins, client, other]), asked([client, other, ...plugins.slice(1, 3), plugins.at(-1)])];
