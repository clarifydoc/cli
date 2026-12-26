import { describe, it, expect } from "vitest";
import { scanLinks } from "../../../core/scan-testkit.js";

const BENCH = `import QtQuick 2.12
import League 1.0

Item {
    id: root

    function loadPlayer(number) {
        Squad.getPlayer(number)
        Squad.nameChanged(number)
        Pitch.water()
    }

    KitPicker {
        group: "home"
    }

    PitchView {
        group: "away"
    }

    Rectangle {
        color: "green"
    }
}
`;

const SQUAD = `#pragma once
#include <QObject>

class SquadProxy : public QObject {
    Q_OBJECT
    QML_NAMED_ELEMENT(Squad)
    QML_SINGLETON
  public:
    int getPlayer(int number) { return number; }
};
`;

const VIEWS = `#pragma once
#include <QObject>

class KitPicker : public QObject {
    Q_OBJECT
    QML_ELEMENT
};

class PitchProxy : public QObject {
    Q_OBJECT
    QML_NAMED_ELEMENT(PitchView)
};
`;

const links = async (files: Record<string, string>): Promise<string[]> =>
  (await scanLinks(files, "dispatch:qml-cpp")).map((l) => `${l.sourceFile}::${l.sourceSymbol}:${l.sourceLine} ${l.callName} -> ${l.targetFile}::${l.targetSymbol}:${l.targetLine} ${l.confidence}`);

describe("QmlCppBridgeResolver", () => {
  it("links component usages and singleton calls to the registered C++ classes", async () => {
    expect(await links({ "league/squad.h": SQUAD, "league/views.h": VIEWS, "screens/Bench.qml": BENCH })).toEqual([
      "screens/Bench.qml::<component>:13 KitPicker -> league/views.h::KitPicker:4 INFERRED",
      "screens/Bench.qml::<component>:17 PitchView -> league/views.h::PitchProxy:9 INFERRED",
      "screens/Bench.qml::loadPlayer:8 Squad.getPlayer -> league/squad.h::SquadProxy.getPlayer:9 INFERRED",
      "screens/Bench.qml::loadPlayer:9 Squad.nameChanged -> league/squad.h::SquadProxy:4 INFERRED",
    ]);
  });

  it("returns nothing when no C++ class registers a QML element", async () => {
    expect(await links({ "league/engine.h": "class Squad {\n  public:\n    void getPlayer(int number);\n};\n", "screens/Bench.qml": BENCH })).toEqual([]);
  });
});
