/** Flows of Spring Web Flow: beans, views, events and the states that they lead to, and what looks like one of them. */
import { numbered } from "../../link-plugins/tests/worlds.mjs";

const { next, last, type: typeOf } = numbered();
const call = (name, target = null) => ({ name, kind: "internal", target, line: next() });
const on = (event, target) => call(`on:${event}`, target);
const state = (name, kind, calls = [], fields = {}) => ({ name, line: next(), calls, ...(kind === undefined ? {} : { markers: [kind] }), ...fields });
const view = (state, componentPath, fields = {}) => ({ path: `/club/${state.name}`, httpMethod: null, kind: "frontend", handler: state.name, calls: [], middleware: [], line: state.line, ...(componentPath === undefined ? {} : { componentPath }), ...fields });
const element = (handler, fields = {}) => ({ element: "button", event: "click", handler, line: next(), ...fields });
const type = (name, ...methods) => typeOf(name, methods);
const file = (path, language, fields) => ({ path, language, ...fields });
const jsp = (path, ...elements) => file(path, "jsp", { facts: { interactiveElements: elements } });
const java = (path, ...classes) => file(path, "java", { classes });
const flow = (path, functions, routes = [], facts = {}) => file(path, "springxml", { functions, facts: { routes, ...facts } });
const beans = (path, stringConstants) => file(path, "springxml", { facts: { stringConstants } });
const ask = [["dispatch", ["webflow.springxml"]]];

const show = state("showClub", "view-state", [on("approve", "check"), on("approve", "askBoard"), on("nowhere", null), on("empty", ""), on("lost", "missing"), on("save", "save"), on("loop", "loop"), on("next", "details"), on("end", "done"), on("deep", "step1"), on("self", "showClub"), on("twice", "check"), on("twice", "check"), on("bare", "bare")]);
const details = state("details", "view-state", [call("clubAction.load"), on("approve", "save"), on("back", "showClub")]);
const steps = [1, 2, 3, 4, 5, 6, 7].map((at) => state(`step${at}`, "action-state", [call(`steps.step${at}`), on("success", `step${at + 1}`)]));
const FLOW_STATES = [
  state("<flow>", undefined, [on("cancel", "cancelled"), on("approve", "cancelled"), on("nowhere", "cancelled"), call("clubAction.start"), on("last", "done")]),
  show, state("check", "decision-state", [call("clubAction.check"), on("yes", "save"), on("no", "askBoard"), on("open", null)]), state("askBoard", "action-state", [call("boardAction.ask"), call("clubAction.check"), call("subflow:league.board"), on("success", "save")]),
  state("save", "action-state", [call("clubAction.save"), call("clubAction.inherited"), on("success", "done")]), state("loop", "action-state", [call("clubAction.loop"), on("again", "loop"), on("other", "showClub"), on("same", "check")]),
  details, state("done", "end-state", [call("clubAction.finish"), on("never", "save")]), state("cancelled", "end-state", [call("clubAction.cancel")]), state("bare", undefined, [call("clubAction.bare"), on("success", "details")]),
  state("enter", "subflow-state", [call("subflow:league.board"), call("subflow:missing"), call("subflow:"), call("subflow:league.board")]), ...steps,
  state("calls", "action-state", ["unknown.save", "clubAction", "clubAction.save.now", "club-action.save", "$club.$pay", "emptyAction.run", "missingAction.run", "near.run", "pathless.run", "shared.run", "kotlinAction.run", "constructor.run", ".save", "clubAction."].map((name) => call(name))),
  state("again", "action-state", [call("clubAction.first")]), state("again", "action-state", [call("clubAction.second")]),
];
show.calls.push(on("again", "again"));
const routes = [
  view(show, "/club/show"), view(details, "club/details.jsp", { handler: null }), view(show, "/club/show"), { ...view(show, "\\club\\details"), path: "/other", line: 100000 }, view({ name: "<flow>", line: FLOW_STATES[0].line }, "/club/flow"),
  view(show, null), view(show, ""), view(show), view(show, "/club/missing"), view(show, "how", { path: "/near", handler: "" }), view(state("twin", "view-state"), "/club/twin"),
];

const clubs = [
  flow("web/flows/league.wf.club.xml", FLOW_STATES, routes, { stringConstants: { clubAction: "com.league.ClubAction", boardAction: "com.league.OldBoardAction", steps: "Steps", near: "com.league.Near", constructor: "com.league.ClubAction" } }),
  beans("web/beans.xml", { boardAction: "com.league.BoardAction", $club: "com.league.ClubAction", emptyAction: "", missingAction: "com.league.Missing", pathless: "com.other.Pathless", shared: "com.league.Shared", kotlinAction: "com.league.KotlinAction" }),
  beans("web/empty.xml", {}), file("web/plain.xml", "springxml", {}),
  flow("web/flows/league.board.XML", [state("<flow>", undefined, [on("approve", "vote")]), state("vote", "action-state", [call("boardAction.ask")]), state("<flow>", undefined, [on("reject", "vote")]), state("board", "view-state")], [view({ name: "board", line: last() }, "board/show")]),
  flow("other/league.board.xml", [state("<flow>", undefined)]), flow("other/no-flow.xml", [state("vote", "action-state", [call("boardAction.ask")])]),
  jsp("web/views/club/show.jsp", ...["approve", "approve", "cancel", "nowhere", "empty", "lost", "save", "loop", "next", "end", "deep", "self", "twice", "bare", "again", "unknown", "last", "", null].map((event) => element(event)), element("save", { line: 5 }), element("save", { line: 5 }), element("end", { line: 5 })),
  jsp("web/views/club/details.jsp", element("approve"), element("back"), element("reject")), jsp("other/views/club/show.jsp", element("approve")), jsp("web/views/club/flow.jsp", element("cancel")), jsp("web/views/board/show.jsp", element("approve"), element("reject")), jsp("web/views/club/twin.jspx", element("cancel")), jsp("web/views/club/twin.tag.jsp", element("cancel")),
  java("src/com/league/ClubAction.java", type("ClubAction", "start", "load", "check", "save", "loop", "finish", "cancel", "bare", "first", "second", "$pay", "save")), java("src/com/other/ClubAction.java", type("ClubAction", "save", "inherited")), java("src/com/league/BoardAction.java", type("BoardAction", "ask")), java("src/com/league/OldBoardAction.java", type("OldBoardAction", "ask")),
  java("lib/Steps.java", type("Steps", "step1", "step2", "step3", "step4", "step5", "step6", "step7")), java("src/com/league/Farcom/league/Near.java", type("Near", "run")), java("web/com/league/Near.java", type("Near", "run")),
  java("a/Pathless.java", type("Pathless", "run")), java("web/Pathless.java", type("Pathless", "run"), type("Pathless", "run", "walk")), java("web/com/league/Shared.java", type("Shared"), type("Shared", "run")), file("web/KotlinAction.kt", "kotlin", { classes: [type("KotlinAction", "run")] }),
];

// Garages: the transitions of the flow stand in for those of the states, and two flows show one page.
const lot = state("lot", "view-state", [call("lotAction.enter"), on("park", "park")]);
const wash = state("wash", "view-state", []);
const garages = [
  flow("garage/lot-flow.xml", [state("<flow>", undefined, [on("park", "wash"), on("wash", "washCar"), on("leave", "gate"), call("lotAction.enter")]), lot, wash, state("park", "action-state", [call("lotAction.park"), on("full", "gate"), on("free", "wash")]), state("washCar", "action-state", [call("lotAction.wash"), on("done", "wash"), on("again", "washCar")]), state("gate", "action-state", [call("gateAction.open"), call("lotAction.count"), call("subflow:pay-flow")])], [view(lot, "garage/lot"), view(wash, "garage/wash"), view(wash, "garage/lot", { path: "/lot/again" })]),
  flow("garage/pay-flow.xml", [state("<flow>", undefined, []), state("pay", "view-state", [on("pay", "charge"), call("subflow:lot-flow")]), state("charge", "action-state", [call("payAction.charge"), on("error", "pay"), on("ok", "gone")])], [{ ...view(state("pay", "view-state"), "garage/lot"), line: 3 }]),
  beans("garage/beans.xml", { lotAction: "garage.LotAction", gateAction: "garage.GateAction", payAction: "garage.PayAction" }),
  jsp("garage/lot.jsp", element("park"), element("wash"), element("leave"), element("pay")), jsp("garage/wash.jsp", element("park"), element("wash"), element("leave")),
  java("garage/LotAction.java", type("LotAction", "enter", "park", "wash", "count")), java("garage/GateAction.java", type("GateAction", "open")), java("garage/PayAction.java", type("PayAction", "charge")),
];
garages[1].facts.routes[0].line = garages[1].functions[1].line;

export const FLOWS = [{ files: clubs, ask }, { files: garages, ask }, { files: clubs.filter(({ language }) => language !== "springxml"), ask }];
