/** Elements and singletons of QML that C++ registers, calls of their methods, and names that nothing registers. */
let line = 0;
const type = (name, methods, ...names) => ({ name, kind: "class", line: ++line, methods: methods.map((own) => ({ name: own, isExported: true, line: ++line })), markers: names.map((qml) => `qml-element:${qml}`) });
const code = (path, language, ...classes) => ({ path, language, classes });
const element = (name, fields = {}) => ({ name, importSource: null, props: [], line: ++line, ...fields });
const does = (name, ...calls) => ({ name, line: ++line, calls: calls.map((call) => ({ name: call, kind: "internal", line: ++line })) });
const screen = (path, elements, ...functions) => ({ path, language: "qml", facts: { subComponents: elements }, functions });
const ask = [["dispatch", ["qml-cpp.qml"]]];

const club = [
  code("src/club.h", "cpp", type("ClubProxy", ["sign", "sell", "sign"], "Club", "Team"), type("Squad", [], "Squad"), { ...type("Plain", ["sign"]), markers: ["service", "qml-element", "x qml-element:Plain"] }, type("Nameless", ["sign"], "")),
  code("src/other/club.h", "cpp", type("OtherClub", ["sign", "loan"], "Club", "League")), code("src/player.c", "c", type("Player", ["kick"], "Player")), code("src/coach.mm", "objc", type("Coach", ["train"], "Coach")), { path: "src/bare.h", language: "cpp", classes: [{ name: "Bare", kind: "class" }] },
  code("qml/Local.qml", "qml", type("Local", ["sign"], "Local", "Player")), code("src/club.py", "python", type("PythonClub", ["sign"], "Python")), code("src/made.h", "cpp", type("Made", ["toString"], "constructor", "Two.Parts")),
  screen(
    "qml/Match.qml", [element("Club"), element("Team"), element("Squad"), element("Plain"), element("Local"), element("Python"), element("League"), element("Player"), element("Coach"), element("ClubProxy"), element(""), element("Two.Parts"), element("constructor"), element("toString"), element("Club", { line: 5 }), element("Team", { line: 5 }), element("League", { line: 5 })],
    does("onSign", "Club.sign", "Team.sell", "Club.loan", "Club.board.sign", "Club.", ".sign", "Club", "sign", "Missing.sign", "Two.Parts.sign", "constructor.toString", "League.loan", "Club.board.missing"), does("onSign", "Squad.count"), does("<component>", "Player.kick", "Coach.train", "Coach.rest"), does("idle"),
  ),
  screen("qml/Empty.qml", []), screen("web/Match.qml", [element("Club")], does("onSign", "Club.sign")),
];
// Two calls at one line that lead to one method are one link, and one from another function is not.
club.at(-1).functions.push({ name: "onSell", line: 9, calls: ["Club.sign", "Team.sign", "Club.sell", "Club.none", "Club.nothing"].map((name) => ({ name, kind: "internal", line: 9 })) }, { name: "onBuy", line: 9, calls: [{ name: "Club.sign", kind: "internal", line: 9 }] });

// Garages: an element that has the name of the class, and QML files that use each other.
const garage = [
  screen("ui/Garage.qml", [element("Car"), element("CarList"), element("Lift")], does("park", "Car.park", "Lift.raise", "CarList.append")), code("ui/CarList.qml", "qml", type("CarList", ["append"])), screen("ui/Lift.qml", [element("Car")], does("raise", "Garage.open")),
  code("engine/car.cpp", "cpp", type("Car", ["park", "wash"], "Car")), code("engine/garage.cpp", "cpp", type("GarageProxy", ["open", "close"], "Garage")), code("engine/lift.mm", "objc", type("LiftProxy", ["raise"], "Lift")),
];

export const ELEMENTS = [{ files: club, ask }, { files: garage, ask }, { files: club.filter(({ language }) => language === "qml"), ask }];
