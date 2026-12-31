import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { analyze as analyzeProject } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";

// Small C programs with their resource scripts: what must link, and the decoys that must stay unlinked. Its README lists both.
const fixture = resolve(__dirname, "../../../../test-fixtures/sample-winres-league");

describe("test-fixtures/sample-winres-league", () => {
  let dir = "";
  let rows: string[] = [];
  let unlabelled: string[] = [];
  let screens: Awaited<ReturnType<typeof loadReportSummary>>["screens"] = [];

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-winres-"));
    await analyzeProject({ projectRoot: fixture, outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    const summary = await loadReportSummary(join(dir, "out"));
    screens = summary.screens;
    rows = summary.symbolLinks
      .filter((l) => /\.(?:rc|dlg)$/.test(l.sourceFile) || /\.(?:rc|dlg)$/.test(l.targetFile))
      .map((l) => `${l.sourceFile}#${l.sourceSymbol} -${l.callName}-> ${l.targetFile}#${l.targetSymbol} ${l.confidence}`)
      .sort();
    unlabelled = summary.symbolLinks.filter((l) => !l.strategy || !l.relation).map((l) => l.callName);
  }, 60_000);
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("links the code that opens a dialog, the dialog's procedure, and the code each control runs", () => {
    expect(rows).toEqual([
      "garage/garage.c#AskWash -AskBox-> garage/garage.rc#ASKWASH INFERRED",
      "garage/garage.c#ShowTyres -RunBox-> garage/garage.rc#TYRES INFERRED",
      "garage/garage.rc#<component> -ASKWASH.IDC_COLOR-> garage/garage.c#AskProc INFERRED",
      "garage/garage.rc#<component> -ASKWASH.IDOK-> garage/garage.c#AskProc INFERRED",
      "garage/garage.rc#<component> -TYRES.IDC_ROTATE-> garage/garage.c#TyreProc INFERRED",
      "garage/garage.rc#ASKWASH -AskProc-> garage/garage.c#AskProc INFERRED",
      "garage/garage.rc#TYRES -TyreProc-> garage/garage.c#TyreProc INFERRED",
      "league/league.c#PickFont -lpTemplateName-> league/league.rc#DLG_FONT INFERRED",
      "league/league.c#ShowKickoff -DialogBox-> league/league.rc#DLG_KICKOFF INFERRED",
      "league/league.c#ShowReferee -AskTwice-> league/league.rc#DLG_REFEREE INFERRED",
      "league/league.c#ShowRules -ShowPage-> league/league.rc#DLG_RULES INFERRED",
      "league/league.c#ShowSeason -DialogBox-> league/league.rc#DLG_CUP INFERRED",
      "league/league.c#ShowSeason -DialogBox-> league/league.rc#DLG_LEAGUE INFERRED",
      "league/league.c#ShowSide -DialogBox-> league/league.rc#DLG_AWAY AMBIGUOUS",
      "league/league.c#ShowSide -DialogBox-> league/league.rc#DLG_HOME AMBIGUOUS",
      "league/league.rc#<component> -DLG_CUP.IDC_DRAW-> league/league.c#SeasonProc INFERRED",
      "league/league.rc#<component> -DLG_FONT.IDC_BOLD-> league/league.c#FontHook INFERRED",
      "league/league.rc#<component> -DLG_REFEREE.IDC_WHISTLE-> league/league.c#RefereeProc INFERRED",
      "league/league.rc#DLG_AWAY -SeasonProc-> league/league.c#SeasonProc AMBIGUOUS",
      "league/league.rc#DLG_CUP -SeasonProc-> league/league.c#SeasonProc INFERRED",
      "league/league.rc#DLG_FONT -FontHook-> league/league.c#FontHook INFERRED",
      "league/league.rc#DLG_HOME -SeasonProc-> league/league.c#SeasonProc AMBIGUOUS",
      "league/league.rc#DLG_KICKOFF -SeasonProc-> league/league.c#SeasonProc INFERRED",
      "league/league.rc#DLG_LEAGUE -SeasonProc-> league/league.c#SeasonProc INFERRED",
      "league/league.rc#DLG_REFEREE -RefereeProc-> league/league.c#RefereeProc INFERRED",
      "league/league.rc#DLG_RULES -PictureProc-> league/league.c#PictureProc AMBIGUOUS",
      "league/league.rc#DLG_RULES -TextProc-> league/league.c#TextProc AMBIGUOUS",
      "match/match.c#MatchCommand -DialogBox-> match/match.rc#DLG_LINEUP INFERRED",
      "match/match.c#MatchCommand -DialogBox-> match/score.dlg#DLG_SCORE INFERRED",
      "match/match.c#RegisterMatch -lpszMenuName-> match/match.rc#MENU_MATCH INFERRED",
      "match/match.rc#<component> -DLG_LINEUP.IDCANCEL-> match/match.c#LineupProc INFERRED",
      "match/match.rc#<component> -DLG_LINEUP.IDC_SUBSTITUTE-> match/match.c#LineupProc INFERRED",
      "match/match.rc#<component> -DLG_LINEUP.IDOK-> match/match.c#LineupProc INFERRED",
      "match/match.rc#<component> -MENU_MATCH.IDM_EXIT-> match/match.c#MatchCommand INFERRED",
      "match/match.rc#<component> -MENU_MATCH.IDM_LINEUP-> match/match.c#MatchCommand INFERRED",
      "match/match.rc#<component> -MENU_MATCH.IDM_SCORE-> match/match.c#MatchCommand INFERRED",
      "match/match.rc#<component> -MENU_MATCH.IDM_UNDO-> match/pitch.c#PitchWndProc AMBIGUOUS",
      "match/match.rc#DLG_LINEUP -LineupProc-> match/match.c#LineupProc INFERRED",
      "match/match.rc#MENU_MATCH -MatchWndProc-> match/match.c#MatchWndProc INFERRED",
      "match/score.dlg#<component> -DLG_SCORE.IDCANCEL-> match/match.c#ScoreProc INFERRED",
      "match/score.dlg#DLG_SCORE -ScoreProc-> match/match.c#ScoreProc INFERRED",
      "player/player.c#ShowBench -DialogBox-> player/player.rc#DLG_BENCH INFERRED",
      "player/player.c#ShowContract -DialogBox-> player/player.rc#DLG_AGENT INFERRED",
      "player/player.c#ShowContract -DialogBox-> player/player.rc#DLG_CONTRACT INFERRED",
      "player/player.c#ShowGoal -DialogBox-> player/player.rc#DLG_GOAL INFERRED",
      "player/player.c#ShowInjury -DialogBox-> player/player.rc#DLG_INJURY INFERRED",
      "player/player.c#ShowPhoto -DialogBox-> player/player.rc#DLG_PHOTO INFERRED",
      "player/player.c#ShowSquad -DialogBox-> player/player.rc#DLG_SQUAD INFERRED",
      "player/player.c#ShowTransfer -DialogBox-> player/player.rc#DLG_MEDAL INFERRED",
      "player/player.c#ShowTransfer -DialogBox-> player/player.rc#DLG_TRANSFER INFERRED",
      "player/player.c#ShowYellow -ShowCard-> player/player.rc#DLG_YELLOW INFERRED",
      "player/player.rc#<component> -DLG_BENCH.IDC_LINEUP-> player/start.c#BenchProc INFERRED",
      "player/player.rc#<component> -DLG_BENCH.IDC_SWAP-> player/start.c#SquadWndProc AMBIGUOUS",
      "player/player.rc#<component> -DLG_INJURY.IDC_TREAT-> player/start.c#InjuryProc INFERRED",
      "player/player.rc#<component> -DLG_STAFF.IDOK-> player/start.c#StaffProc INFERRED",
      "player/player.rc#DLG_BENCH -BenchProc-> player/start.c#BenchProc INFERRED",
      "player/player.rc#DLG_INJURY -InjuryProc-> player/start.c#InjuryProc INFERRED",
      "player/player.rc#DLG_STAFF -StaffProc-> player/start.c#StaffProc INFERRED",
      "player/start.c#ShowStaff -DialogBox-> player/player.rc#DLG_STAFF INFERRED",
      "shared/dialogs/logo.dlg#<component> -DLG_LOGO.IDC_PRINT-> shirts/shirts.c#ShirtCommand AMBIGUOUS",
      "shirts/shirts.c#ShowLogo -DialogBox-> shared/dialogs/logo.dlg#DLG_LOGO INFERRED",
      "stadium/stadium.c#ShowFence -FindResource-> stadium/stadium.rc#DLG_FENCE AMBIGUOUS",
      "stadium/stadium.c#ShowLights -OpenBoxAt-> stadium/stadium.rc#LIGHTS INFERRED",
      "stadium/stadium.c#ShowRoof -LoadAny-> stadium/stadium.rc#DLG_ROOF INFERRED",
      "stadium/stadium.c#ShowSeats -FindResource-> stadium/stadium.rc#DLG_SEATS INFERRED",
      "stadium/stadium.c#ShowTickets -FindResource-> stadium/stadium.rc#DLG_GATE INFERRED",
      "stadium/stadium.c#ShowTickets -FindResource-> stadium/stadium.rc#DLG_TICKET INFERRED",
      "stadium/stadium.rc#<component> -DLG_SEATS.IDC_BOOK-> stadium/stadium.c#SeatProc INFERRED",
      "stadium/stadium.rc#DLG_GATE -GateProc-> stadium/stadium.c#GateProc INFERRED",
      "stadium/stadium.rc#DLG_ROOF -GateProc-> stadium/stadium.c#GateProc INFERRED",
      "stadium/stadium.rc#DLG_SEATS -SeatProc-> stadium/stadium.c#SeatProc INFERRED",
      "stadium/stadium.rc#DLG_TICKET -TicketProc-> stadium/stadium.c#TicketProc INFERRED",
      "stadium/stadium.rc#LIGHTS -TicketProc-> stadium/stadium.c#TicketProc INFERRED",
      "training/training.c#ShowAbout -CreateDialog-> training/training.rc#ABOUTBOX INFERRED",
      "training/training.c#ShowDrill -OpenBox-> training/training.rc#RunDrill INFERRED",
      "training/training.rc#<component> -ABOUTBOX.IDOK-> training/about.c#AboutProc INFERRED",
      "training/training.rc#<component> -RunDrill.IDOK-> training/training.c#DrillProc INFERRED",
      "training/training.rc#ABOUTBOX -AboutProc-> training/about.c#AboutProc INFERRED",
      "training/training.rc#RunDrill -DrillProc-> training/training.c#DrillProc INFERRED",
    ]);
  });

  it("gives each link its strategy and its relation: the linker in Rust takes none without", () => {
    expect(unlabelled).toEqual([]);
  });

  it("lists each dialog and menu as a screen with who opens it", () => {
    expect(screens.map((s) => [s.filePath, s.name, s.caption, (s.invokedBy ?? []).map((c) => c.symbol)])).toEqual([
      ["garage/garage.rc", "ASKWASH", "Wash the car?", ["AskWash"]],
      ["garage/garage.rc", "TYRES", null, ["ShowTyres"]],
      ["garage/garage.rc", "PAINT", null, []],
      ["league/league.rc", "DLG_CUP", null, ["ShowSeason"]],
      ["league/league.rc", "DLG_LEAGUE", null, ["ShowSeason"]],
      ["league/league.rc", "DLG_KICKOFF", null, ["ShowKickoff"]],
      ["league/league.rc", "DLG_HOME", null, ["ShowSide"]],
      ["league/league.rc", "DLG_AWAY", null, ["ShowSide"]],
      ["league/league.rc", "DLG_FONT", null, ["PickFont"]],
      ["league/league.rc", "DLG_REFEREE", null, ["ShowReferee"]],
      ["league/league.rc", "DLG_RULES", null, ["ShowRules"]],
      ["league/league.rc", "DLG_ASKED", null, []],
      ["league/league.rc", "DLG_TABLE", null, []],
      ["league/league.rc", "DLG_PICKED", null, []],
      ["league/league.rc", "DLG_CIRCLE", null, []],
      ["match/match.rc", "MENU_MATCH", null, ["RegisterMatch"]],
      ["match/match.rc", "DLG_LINEUP", "Pick the line-up", ["MatchCommand"]],
      ["match/score.dlg", "DLG_SCORE", "Score", ["MatchCommand"]],
      ["player/player.rc", "DLG_INJURY", null, ["ShowInjury"]],
      ["player/player.rc", "DLG_STAFF", null, ["ShowStaff"]],
      ["player/player.rc", "DLG_TRANSFER", null, ["ShowTransfer"]],
      ["player/player.rc", "DLG_MEDAL", null, ["ShowTransfer"]],
      ["player/player.rc", "DLG_SQUAD", null, ["ShowSquad"]],
      ["player/player.rc", "DLG_CONTRACT", null, ["ShowContract"]],
      ["player/player.rc", "DLG_AGENT", null, ["ShowContract"]],
      ["player/player.rc", "DLG_GOAL", null, ["ShowGoal"]],
      ["player/player.rc", "DLG_PHOTO", null, ["ShowPhoto"]],
      ["player/player.rc", "DLG_YELLOW", null, ["ShowYellow"]],
      ["player/player.rc", "DLG_BENCH", null, ["ShowBench"]],
      ["shared/dialogs/logo.dlg", "DLG_LOGO", "Logo", ["ShowLogo"]],
      ["shirts/shirts.rc", "DLG_SHIRT", null, []],
      ["stadium/stadium.rc", "DLG_SEATS", null, ["ShowSeats"]],
      ["stadium/stadium.rc", "DLG_TICKET", null, ["ShowTickets"]],
      ["stadium/stadium.rc", "DLG_GATE", null, ["ShowTickets"]],
      ["stadium/stadium.rc", "DLG_ROOF", null, ["ShowRoof"]],
      ["stadium/stadium.rc", "LIGHTS", null, ["ShowLights"]],
      ["stadium/stadium.rc", "DLG_FENCE", null, ["ShowFence"]],
      ["stadium/stadium.rc", "DLG_GRASS", null, []],
      ["stadium/stadium.rc", "DLG_FLAG", null, []],
      ["tools/tools.rc", "ABOUTBOX", null, []],
      ["training/training.rc", "ABOUTBOX", null, ["ShowAbout"]],
      ["training/training.rc", "RunDrill", "Drill", ["ShowDrill"]],
    ]);
  });
});
