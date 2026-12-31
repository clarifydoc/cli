import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { analyze as analyzeProject } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import { buildMcpServer } from "../../../mcp/server.js";

// Small C and C++ programs with their resource scripts: what must link, and the decoys that must stay unlinked. Its README lists both.
const fixture = resolve(__dirname, "../../../../test-fixtures/sample-winres-league");

describe("test-fixtures/sample-winres-league", () => {
  let dir = "";
  let rows: string[] = [];
  let unlabelled: string[] = [];
  let map: string[] = [];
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
    map = summary.screenFlow!.edges
      .map((e) => `${e.from} -${e.via}-> ${e.to}${e.kind === "dialog" ? "" : ` ${e.kind}`}${e.confidence ? ` ${e.confidence}` : ""}`)
      .sort();
    unlabelled = summary.symbolLinks.filter((l) => !l.strategy || !l.relation).map((l) => l.callName);
  }, 60_000);
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("links the code that opens a dialog, the dialog's procedure, and the code each control runs", () => {
    expect(rows).toEqual([
      "club/bench.cpp#BenchBox.onMessage -openBox-> club/club.rc#IDD_LINEUP INFERRED",
      "club/bench.cpp#BenchBox.show -openBox-> club/club.rc#IDD_BENCH INFERRED",
      "club/bench.cpp#InjuryBox.ask -askBox-> club/club.rc#IDD_INJURY INFERRED",
      "club/bench.cpp#KitBox.onMessage -openBox-> club/club.rc#IDD_PENALTY INFERRED",
      "club/bench.cpp#KitBox.show -openTab-> club/club.rc#IDD_KIT INFERRED",
      "club/club.rc#<component> -IDD_BENCH.IDC_INJURY-> club/bench.cpp#BenchBox.onMessage INFERRED",
      "club/club.rc#<component> -IDD_BENCH.IDC_KIT-> club/bench.cpp#BenchBox.onMessage INFERRED",
      "club/club.rc#<component> -IDD_BENCH.IDC_SUBSTITUTE-> club/bench.cpp#BenchBox.onMessage INFERRED",
      "club/club.rc#<component> -IDD_INJURY.IDOK-> club/bench.cpp#InjuryBox.onMessage INFERRED",
      "club/club.rc#<component> -IDD_KIT.IDC_NUMBER-> club/bench.cpp#KitBox.onMessage INFERRED",
      "club/club.rc#<component> -IDD_LINEUP.IDC_NUMBER-> club/bench.cpp#LineupBox.onMessage INFERRED",
      "club/club.rc#<component> -IDD_PENALTY.IDOK-> club/bench.cpp#PenaltyProc INFERRED",
      "club/club.rc#IDD_BENCH -onMessage-> club/bench.cpp#BenchBox.onMessage INFERRED",
      "club/club.rc#IDD_INJURY -onMessage-> club/bench.cpp#InjuryBox.onMessage INFERRED",
      "club/club.rc#IDD_KIT -onMessage-> club/bench.cpp#KitBox.onMessage INFERRED",
      "club/club.rc#IDD_LINEUP -onMessage-> club/bench.cpp#LineupBox.onMessage INFERRED",
      "club/club.rc#IDD_PENALTY -PenaltyProc-> club/bench.cpp#PenaltyProc INFERRED",
      "coach/coach.cpp#CCoachApp.OnAppAbout -about.DoModal-> coach/coach.rc#IDD_ABOUTBOX INFERRED",
      "coach/coach.cpp#CCoachApp.OnNotes -m_notes.Create-> coach/coach.rc#IDD_NOTES INFERRED",
      "coach/coach.cpp#CCoachApp.OnTraining -training.DoModal-> coach/coach.rc#IDD_TRAINING INFERRED",
      "coach/coach.cpp#CPlanSheet.CPlanSheet -AddPage-> coach/coach.rc#IDD_PAGE_CARDS INFERRED",
      "coach/coach.cpp#CPlanSheet.CPlanSheet -AddPage-> coach/coach.rc#IDD_PAGE_GOALS INFERRED",
      "coach/coach.rc#<component> -IDD_DRILL.IDC_START-> coach/training.cpp#CDrillDlg.OnStart INFERRED",
      "coach/coach.rc#<component> -IDD_TRAINING.IDC_LEVEL-> coach/training.cpp#CTrainingDlg.OnSelchangeLevel INFERRED",
      "coach/coach.rc#<component> -IDD_TRAINING.IDC_START-> coach/training.cpp#CTrainingDlg.OnStart INFERRED",
      "coach/coach.rc#<component> -IDD_TRAINING.IDOK-> coach/training.cpp#CTrainingDlg.OnOK INFERRED",
      "coach/coach.rc#<component> -IDR_COACH.ID_APP_ABOUT-> coach/coach.cpp#CCoachApp.OnAppAbout AMBIGUOUS",
      "coach/coach.rc#<component> -IDR_COACH.ID_NOTES-> coach/coach.cpp#CCoachApp.OnNotes AMBIGUOUS",
      "coach/coach.rc#<component> -IDR_COACH.ID_PLAN-> coach/coach.cpp#CCoachApp.OnPlan AMBIGUOUS",
      "coach/coach.rc#<component> -IDR_COACH.ID_TRAINING-> coach/coach.cpp#CCoachApp.OnTraining AMBIGUOUS",
      "coach/coach.rc#IDD_ABOUTBOX -CAboutDlg-> coach/coach.cpp#CAboutDlg INFERRED",
      "coach/coach.rc#IDD_DRILL -CDrillDlg-> coach/training.h#CDrillDlg INFERRED",
      "coach/coach.rc#IDD_NOTES -CNotesDlg-> coach/coach.h#CNotesDlg INFERRED",
      "coach/coach.rc#IDD_PAGE_CARDS -CCardsPage-> coach/coach.h#CCardsPage INFERRED",
      "coach/coach.rc#IDD_PAGE_GOALS -CGoalsPage-> coach/coach.h#CGoalsPage INFERRED",
      "coach/coach.rc#IDD_TRAINING -OnInitDialog-> coach/training.cpp#CTrainingDlg.OnInitDialog INFERRED",
      "coach/training.cpp#CTrainingDlg.OnStart -drill.DoModal-> coach/coach.rc#IDD_DRILL INFERRED",
      "cup/cup.c#AskNames -DialogBox-> cup/cup.rc#DLG_NAMES INFERRED",
      "cup/cup.c#CupCommand -DialogBox-> cup/cup.rc#DLG_DRAW INFERRED",
      "cup/cup.c#CupCommand -DialogBox-> cup/cup.rc#DLG_FINAL INFERRED",
      "cup/cup.c#CupCommand -DialogBox-> cup/cup.rc#DLG_SEMI INFERRED",
      "cup/cup.c#DrawProc -DialogBox-> cup/cup.rc#DLG_DRAW INFERRED",
      "cup/cup.c#DrawProc -DialogBox-> cup/cup.rc#DLG_POOL INFERRED",
      "cup/cup.c#RoundProc -DialogBox-> cup/cup.rc#DLG_SEAT INFERRED",
      "cup/cup.c#RoundProc -DialogBox-> cup/cup.rc#DLG_TROPHY INFERRED",
      "cup/cup.c#ShowPart -DialogBox-> cup/cup.rc#DLG_FANS INFERRED",
      "cup/cup.c#ShowPart -DialogBox-> cup/cup.rc#DLG_RULEBOOK INFERRED",
      "cup/cup.c#StartCup -lpszMenuName-> cup/cup.rc#MENU_CUP INFERRED",
      "cup/cup.rc#<component> -DLG_DRAW.IDC_AGAIN-> cup/cup.c#DrawProc INFERRED",
      "cup/cup.rc#<component> -DLG_DRAW.IDC_FLAG-> cup/cup.c#DrawProc INFERRED",
      "cup/cup.rc#<component> -DLG_DRAW.IDC_HORN-> cup/cup.c#DrawProc INFERRED",
      "cup/cup.rc#<component> -DLG_DRAW.IDC_NAMES-> cup/cup.c#DrawProc INFERRED",
      "cup/cup.rc#<component> -DLG_DRAW.IDC_POOL-> cup/cup.c#DrawProc INFERRED",
      "cup/cup.rc#<component> -DLG_DRAW.IDC_SCARF-> cup/cup.c#DrawProc INFERRED",
      "cup/cup.rc#<component> -DLG_DRAW.IDC_WAVES-> cup/cup.c#DrawProc INFERRED",
      "cup/cup.rc#<component> -DLG_DRAW.IDOK-> cup/cup.c#DrawProc INFERRED",
      "cup/cup.rc#<component> -DLG_FANS.IDOK-> cup/cup.c#ClosingProc INFERRED",
      "cup/cup.rc#<component> -DLG_FINAL.IDC_TROPHY-> cup/cup.c#RoundProc INFERRED",
      "cup/cup.rc#<component> -DLG_FINAL.IDOK-> cup/cup.c#RoundProc INFERRED",
      "cup/cup.rc#<component> -DLG_NAMES.IDOK-> cup/cup.c#ClosingProc INFERRED",
      "cup/cup.rc#<component> -DLG_POOL.IDC_CHEER-> cup/cup.c#PoolProc INFERRED",
      "cup/cup.rc#<component> -DLG_RULEBOOK.IDOK-> cup/cup.c#ClosingProc INFERRED",
      "cup/cup.rc#<component> -DLG_SEAT.IDOK-> cup/cup.c#ClosingProc INFERRED",
      "cup/cup.rc#<component> -DLG_SEMI.IDC_CHEER-> cup/cup.c#RoundProc INFERRED",
      "cup/cup.rc#<component> -DLG_SEMI.IDOK-> cup/cup.c#RoundProc INFERRED",
      "cup/cup.rc#<component> -DLG_TROPHY.IDOK-> cup/cup.c#ClosingProc INFERRED",
      "cup/cup.rc#<component> -MENU_CUP.IDM_DRAW-> cup/cup.c#CupCommand INFERRED",
      "cup/cup.rc#<component> -MENU_CUP.IDM_FINAL-> cup/cup.c#CupCommand INFERRED",
      "cup/cup.rc#<component> -MENU_CUP.IDM_RULEBOOK-> cup/cup.c#CupCommand INFERRED",
      "cup/cup.rc#<component> -MENU_CUP.IDM_SEMI-> cup/cup.c#CupCommand INFERRED",
      "cup/cup.rc#DLG_DRAW -DrawProc-> cup/cup.c#DrawProc INFERRED",
      "cup/cup.rc#DLG_FANS -ClosingProc-> cup/cup.c#ClosingProc INFERRED",
      "cup/cup.rc#DLG_FINAL -RoundProc-> cup/cup.c#RoundProc INFERRED",
      "cup/cup.rc#DLG_NAMES -ClosingProc-> cup/cup.c#ClosingProc INFERRED",
      "cup/cup.rc#DLG_POOL -PoolProc-> cup/cup.c#PoolProc INFERRED",
      "cup/cup.rc#DLG_RULEBOOK -ClosingProc-> cup/cup.c#ClosingProc INFERRED",
      "cup/cup.rc#DLG_SEAT -ClosingProc-> cup/cup.c#ClosingProc INFERRED",
      "cup/cup.rc#DLG_SEMI -RoundProc-> cup/cup.c#RoundProc INFERRED",
      "cup/cup.rc#DLG_TROPHY -ClosingProc-> cup/cup.c#ClosingProc INFERRED",
      "cup/cup.rc#MENU_CUP -CupWndProc-> cup/cup.c#CupWndProc INFERRED",
      "flags/flags.c#CountWaves -DialogBox-> flags/flags.rc#DLG_WAVES INFERRED",
      "flags/flags.c#WaveFlag -DialogBox-> flags/flags.rc#DLG_WAVE INFERRED",
      "flags/flags.rc#<component> -DLG_WAVE.IDOK-> flags/flags.c#WaveProc INFERRED",
      "flags/flags.rc#<component> -DLG_WAVES.IDOK-> flags/flags.c#WaveProc INFERRED",
      "flags/flags.rc#DLG_WAVE -WaveProc-> flags/flags.c#WaveProc INFERRED",
      "flags/flags.rc#DLG_WAVES -WaveProc-> flags/flags.c#WaveProc INFERRED",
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
      "poster/poster.c#PosterProc -DialogBox-> poster/text/poster_en.rc#IDD_COLOR INFERRED",
      "poster/poster.c#ShowPoster -DialogBox-> poster/text/poster_en.rc#IDD_POSTER INFERRED",
      "poster/text/poster_en.rc#<component> -IDD_COLOR.IDOK-> poster/poster.c#ColorProc INFERRED",
      "poster/text/poster_en.rc#<component> -IDD_POSTER.IDC_COLOR-> poster/poster.c#PosterProc INFERRED",
      "poster/text/poster_en.rc#<component> -IDD_POSTER.IDC_PRINT-> poster/poster.c#PosterProc INFERRED",
      "poster/text/poster_en.rc#IDD_COLOR -ColorProc-> poster/poster.c#ColorProc INFERRED",
      "poster/text/poster_en.rc#IDD_POSTER -PosterProc-> poster/poster.c#PosterProc INFERRED",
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
      "tools/tools.c#SoundHorn -DialogBox-> tools/tools.rc#DLG_HORN INFERRED",
      "tools/tools.rc#DLG_HORN -ToolProc-> tools/tools.c#ToolProc INFERRED",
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
      ["club/club.rc", "IDD_BENCH", "Bench", ["BenchBox.show"]],
      ["club/club.rc", "IDD_LINEUP", "Line-up", ["BenchBox.onMessage"]],
      ["club/club.rc", "IDD_KIT", "Kit", ["KitBox.show"]],
      ["club/club.rc", "IDD_PENALTY", "Penalty", ["KitBox.onMessage"]],
      ["club/club.rc", "IDD_INJURY", "Injury", ["InjuryBox.ask"]],
      ["club/club.rc", "IDD_TABLE", "Table", []],
      ["coach/coach.rc", "IDR_COACH", null, []],
      ["coach/coach.rc", "IDD_ABOUTBOX", "About Coach", ["CCoachApp.OnAppAbout"]],
      ["coach/coach.rc", "IDD_TRAINING", "Training", ["CCoachApp.OnTraining"]],
      ["coach/coach.rc", "IDD_DRILL", "Drill", ["CTrainingDlg.OnStart"]],
      ["coach/coach.rc", "IDD_PAGE_GOALS", "Goals", ["CPlanSheet.CPlanSheet"]],
      ["coach/coach.rc", "IDD_PAGE_CARDS", "Cards", ["CPlanSheet.CPlanSheet"]],
      ["coach/coach.rc", "IDD_NOTES", "Notes", ["CCoachApp.OnNotes"]],
      ["coach/tool/tool.rc", "IDD_ABOUTBOX", "About Tool", []],
      ["coach/tool/tool.rc", "IDD_DRILL", "Drill", []],
      ["cup/cup.rc", "MENU_CUP", null, ["StartCup"]],
      ["cup/cup.rc", "DLG_DRAW", "Cup Draw", ["DrawProc", "CupCommand"]],
      ["cup/cup.rc", "DLG_POOL", "Pool", ["DrawProc"]],
      ["cup/cup.rc", "DLG_NAMES", "Names", ["AskNames"]],
      ["cup/cup.rc", "DLG_FINAL", "Final", ["CupCommand"]],
      ["cup/cup.rc", "DLG_SEMI", "Semi", ["CupCommand"]],
      ["cup/cup.rc", "DLG_TROPHY", "Trophy", ["RoundProc"]],
      ["cup/cup.rc", "DLG_SEAT", "Seat", ["RoundProc"]],
      ["cup/cup.rc", "DLG_RULEBOOK", "Rule Book", ["ShowPart"]],
      ["cup/cup.rc", "DLG_FANS", "Fans", ["ShowPart"]],
      ["flags/flags.rc", "DLG_WAVE", "Wave", ["WaveFlag"]],
      ["flags/flags.rc", "DLG_WAVES", "Waves", ["CountWaves"]],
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
      ["poster/text/poster_da.rc", "IDD_POSTER", "Plakat", []],
      ["poster/text/poster_da.rc", "IDD_COLOR", "Farve", []],
      ["poster/text/poster_en.rc", "IDD_POSTER", "Poster", ["ShowPoster"]],
      ["poster/text/poster_en.rc", "IDD_COLOR", "Color", ["PosterProc"]],
      ["poster/text/poster_fr.rc", "IDD_POSTER", "Affiche", []],
      ["poster/text/poster_fr.rc", "IDD_COLOR", "Couleur", []],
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
      ["tools/tools.rc", "DLG_HORN", null, ["SoundHorn"]],
      ["training/training.rc", "ABOUTBOX", null, ["ShowAbout"]],
      ["training/training.rc", "RunDrill", "Drill", ["ShowDrill"]],
    ]);
  });

  it("joins the dialogs kept once per language, and leaves two programs with a dialog of one name alone", () => {
    const spoken = screens.filter((s) => s.language).map((s) => [s.filePath, s.name, s.language, s.otherLanguages]);
    expect(spoken).toEqual([
      ["poster/text/poster_da.rc", "IDD_POSTER", "Danish", undefined],
      ["poster/text/poster_da.rc", "IDD_COLOR", "Danish", undefined],
      ["poster/text/poster_en.rc", "IDD_POSTER", "English (US)", ["Danish", "French"]],
      ["poster/text/poster_en.rc", "IDD_COLOR", "English (US)", ["Danish", "French"]],
      ["poster/text/poster_fr.rc", "IDD_POSTER", "French", undefined],
      ["poster/text/poster_fr.rc", "IDD_COLOR", "French", undefined],
    ]);
  });

  it("draws which menu and which dialog leads to which dialog, and nothing else", () => {
    expect(map).toEqual([
      "club/club.rc#IDD_BENCH -IDC_INJURY-> club/club.rc#IDD_INJURY",
      "club/club.rc#IDD_BENCH -IDC_KIT-> club/club.rc#IDD_KIT",
      "club/club.rc#IDD_BENCH -IDC_SUBSTITUTE-> club/club.rc#IDD_LINEUP",
      "club/club.rc#IDD_KIT -IDC_NUMBER-> club/club.rc#IDD_PENALTY",
      "coach/coach.rc#IDD_TRAINING -IDC_START-> coach/coach.rc#IDD_DRILL",
      "coach/coach.rc#IDR_COACH -ID_APP_ABOUT-> coach/coach.rc#IDD_ABOUTBOX AMBIGUOUS",
      "coach/coach.rc#IDR_COACH -ID_NOTES-> coach/coach.rc#IDD_NOTES AMBIGUOUS",
      "coach/coach.rc#IDR_COACH -ID_TRAINING-> coach/coach.rc#IDD_TRAINING AMBIGUOUS",
      "cup/cup.rc#DLG_DRAW -IDC_FLAG-> flags/flags.rc#DLG_WAVE",
      "cup/cup.rc#DLG_DRAW -IDC_NAMES-> cup/cup.rc#DLG_NAMES",
      "cup/cup.rc#DLG_DRAW -IDC_POOL-> cup/cup.rc#DLG_POOL",
      "cup/cup.rc#DLG_FINAL -IDC_TROPHY-> cup/cup.rc#DLG_TROPHY",
      "cup/cup.rc#DLG_FINAL -RoundProc-> cup/cup.rc#DLG_SEAT AMBIGUOUS",
      "cup/cup.rc#DLG_POOL -ShowPart-> cup/cup.rc#DLG_FANS",
      "cup/cup.rc#DLG_SEMI -RoundProc-> cup/cup.rc#DLG_SEAT AMBIGUOUS",
      "cup/cup.rc#MENU_CUP -IDM_DRAW-> cup/cup.rc#DLG_DRAW",
      "cup/cup.rc#MENU_CUP -IDM_FINAL-> cup/cup.rc#DLG_FINAL",
      "cup/cup.rc#MENU_CUP -IDM_RULEBOOK-> cup/cup.rc#DLG_RULEBOOK",
      "cup/cup.rc#MENU_CUP -IDM_SEMI-> cup/cup.rc#DLG_SEMI",
      "match/match.rc#MENU_MATCH -IDM_LINEUP-> match/match.rc#DLG_LINEUP",
      "match/match.rc#MENU_MATCH -IDM_SCORE-> match/score.dlg",
      "poster/text/poster_en.rc#IDD_POSTER -IDC_COLOR-> poster/text/poster_en.rc#IDD_COLOR",
    ]);
  });

  it("names both dialogs where the MCP tools say what opens what", async () => {
    const { server } = buildMcpServer({ projectRoot: fixture, analysisDir: join(dir, "out"), allowAnalyze: false, allowColdStart: false });
    const ask = async (name: string, args: Record<string, unknown>): Promise<string> => {
      const answer = await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
      return (answer?.result as { content: Array<{ text: string }> }).content[0]!.text;
    };
    const draw = await ask("clarifydoc_screens", { query: "DLG_DRAW" });
    expect(draw).toContain("opens: DLG_POOL (cup/cup.rc), DLG_NAMES (cup/cup.rc)");
    const file = await ask("clarifydoc_file", { path: "cup/cup.rc" });
    expect(file).toContain("DLG_DRAW opens DLG_POOL (cup/cup.rc) via IDC_POOL");
    expect(file).toMatch(/DLG_SEMI opens DLG_SEAT \(cup\/cup\.rc\) via RoundProc line \d+ .*ambiguous/i);
  });
});
