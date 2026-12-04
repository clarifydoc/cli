import { beforeAll, describe, expect, it } from "vitest";
import { loadDartReader } from "./tree-sitter.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import type { ParsedStructure } from "../../../types/language-plugin.js";

let readDart: (source: string) => ParsedStructure;
beforeAll(async () => {
  readDart = await loadDartReader();
});

const rows = (src: string, path = "test/garage_test.dart") =>
  extractWithRegex(src, path, "dart", undefined, readDart(src)).functions.map((f) => [f.name, f.testCase ? `${f.testCase.kind}:${f.testCase.path.join("/")}${f.testCase.scope ? `:${f.testCase.scope}` : ""}` : "-", f.calls.filter((c) => !c.read).map((c) => c.name).join(",")]);

const SPEC = `import 'package:flutter_test/flutter_test.dart';
import 'package:garage/garage.dart';

void main() {
  late Garage garage;
  setUpAll(() { Registry.load(); });
  group('Garage', () {
    setUp(() { garage = Garage(); });
    tearDown(() { garage.lockUp(); });
    test('parks a car', () async {
      final car = Car('x');
      garage.park(car);
    });
    group('open hours', () {
      test('opens at dawn', () => garage.openDoor());
    });
    testWidgets('shows cars', (tester) async {
      await tester.pumpWidget(GarageView());
    });
  });
  helper();
}

void helper() { Car('h').wash(); }
`;

describe("Dart test registrations", () => {
  it("marks test, group, testWidgets and the hooks as function rows titled by their group path", () => {
    expect(rows(SPEC)).toEqual([
      ["main", "hook::file", "helper"],
      ["hook setUpAll", "hook::file", "Registry.load"],
      ["suite Garage", "suite:", ""],
      ["Garage › setUp", "hook:Garage", "Garage"],
      ["Garage › tearDown", "hook:Garage", "garage.lockUp"],
      ["Garage › parks a car", "case:Garage", "Car,garage.park"],
      ["Garage › open hours", "suite:Garage", ""],
      ["Garage › open hours › opens at dawn", "case:Garage/open hours", "garage.openDoor"],
      ["Garage › shows cars", "case:Garage", "tester.pumpWidget,GarageView"],
      ["helper", "-", "Car,Car.wash"],
    ] as never);
  });

  it("names a title that spells an identifier by its kind, so a call to a function of that name stays on the function", () => {
    const src = `import 'package:test/test.dart';
void main() {
  group('parseUrl', () {
    test('parse', () { parseUrl('x'); });
  });
  group('Url.parse', () {
    test('trims', () { Url.parse(' x'); });
  });
}
`;
    expect(rows(src).map(([name, mark]) => [name, mark])).toEqual([["main", "hook::file"], ["suite parseUrl", "suite:"], ["parseUrl › parse", "case:parseUrl"], ["suite Url.parse", "suite:"], ["Url.parse › trims", "case:Url.parse"]]);
  });

  it("types a case's receivers by the variables main and its groups declare", () => {
    const fns = extractWithRegex(SPEC, "test/garage_test.dart", "dart", undefined, readDart(SPEC)).functions;
    const parks = fns.find((f) => f.name === "Garage › parks a car")!;
    expect(parks.localTypes?.find((t) => t.name === "garage")?.type).toBe("Garage");
  });

  it("reads blocTest, whose closures are named arguments, as a case owning every argument's calls", () => {
    const src = `import 'package:bloc_test/bloc_test.dart';
void main() {
  group('GarageBloc', () {
    blocTest<GarageBloc, GarageState>(
      'parks a car',
      build: () => GarageBloc(repo),
      act: (bloc) => bloc.add(ParkCar('x')),
      expect: () => [GarageState.full()],
    );
  });
}
`;
    expect(rows(src)).toEqual([
      ["main", "hook::file", ""],
      ["suite GarageBloc", "suite:", ""],
      ["GarageBloc › parks a car", "case:GarageBloc", "GarageBloc,bloc.add,ParkCar,GarageState.full"],
    ] as never);
  });

  it("credits the statements around a registration to the cases they run before: a loop's table, a group's own calls, a wrapper", () => {
    const src = `import 'package:flutter_test/flutter_test.dart';
void main() {
  for (final view in [GarageView(), PitView()]) {
    testWidgets('shows \$view', (tester) async { await tester.pumpWidget(view); });
  }
  group('Parking', () {
    const spot = Spot(id: 'a');
    void parkingTest(String title, Future<void> Function() body) {
      test(title, () async { await body(); });
    }
    parkingTest('takes a car', () async { garage.park(Car()); });
    test('frees a spot', () { spot.free(); });
  });
}
`;
    expect(rows(src).map(([name, mark, calls]) => [name, mark, calls])).toEqual([
      ["main", "hook::file", "GarageView,PitView"],
      ["shows $view", "case:", "tester.pumpWidget"],
      ["suite Parking", "hook:Parking", "Spot"],
      ["parkingTest", "-", "test,body"],
      ["Parking › takes a car", "case:Parking", "parkingTest,garage.park,Car"],
      ["Parking › frees a spot", "case:Parking", "spot.free"],
    ] as never);
  });

  it("lets a case's own variable hide the one main declares, typed or not", () => {
    const src = `import 'package:test/test.dart';
void main() {
  late UserService sut;
  late Club club;
  test('builds its own', () { final sut = build(club); sut.run(); });
  test('uses main one', () { sut.run(); });
  test('typed own', () { Garage club = make(); club.open(); });
}
`;
    const fns = extractWithRegex(src, "test/user_test.dart", "dart", undefined, readDart(src)).functions;
    const typeOf = (fn: string, name: string) => fns.find((f) => f.name === fn)!.localTypes?.find((t) => t.name === name)?.type;
    expect(typeOf("builds its own", "sut")).not.toBe("UserService");
    expect(typeOf("uses main one", "sut")).toBe("UserService");
    expect(typeOf("typed own", "club")).toBe("Garage");
    expect(typeOf("builds its own", "club")).toBe("Club");
  });

  it("reads titles that are not one literal as written, and tells repeated titles apart", () => {
    const src = `import 'package:test/test.dart';
void main() {
  test('parks ' 'a car', () { a(); });
  test('a' + suffix, () { b(); });
  test('twin', () { c(); }); test('twin', () { d(); }); test('twin', () { e(); });
}
`;
    expect(rows(src).map(([name]) => name)).toEqual(["main", "'parks ' 'a car'", "'a' + suffix", "case twin", "case twin at line 5", "case twin at line 5 (2)"]);
  });

  it("reads twenty thousand cases in one main in linear time", () => {
    const body = Array.from({ length: 20_000 }, (_, i) => `  test('case ${i}', () { sut.run${i}(); });`).join("\n");
    const src = `import 'package:test/test.dart';\nvoid main() {\n  late Service sut;\n${body}\n}\n`;
    const t0 = Date.now();
    const fns = extractWithRegex(src, "test/big_test.dart", "dart", undefined, readDart(src)).functions;
    expect(fns.length).toBe(20_001);
    expect(Date.now() - t0).toBeLessThan(20_000);
  }, 60_000);

  it("reads a call of a wrapper that registers a test with its own title as a case", () => {
    const src = `import 'package:flutter_test/flutter_test.dart';
void main() {
  void garageTest(String title, Future<void> Function(Tester t) body) {
    testWidgets(title, (tester) async {
      await tester.pumpWidget(GarageView());
      await body(tester);
    });
  }
  group('Parking', () {
    garageTest('takes a car', (t) async { garage.park(Car()); });
  });
}
`;
    expect(rows(src).map(([name, mark, calls]) => [name, mark, calls])).toEqual([
      ["main", "hook::file", ""],
      ["garageTest", "-", "testWidgets,tester.pumpWidget,GarageView,body"],
      ["suite Parking", "suite:", ""],
      ["Parking › takes a car", "case:Parking", "garageTest,garage.park,Car"],
    ] as never);
  });

  it("leaves a file that does not import a test package alone", () => {
    const plain = SPEC.replace("import 'package:flutter_test/flutter_test.dart';\n", "");
    expect(rows(plain, "lib/garage.dart").every(([, mark]) => mark === "-")).toBe(true);
  });

  it("does not take a method named test, or a test call without a closure, for a registration", () => {
    const src = `import 'package:test/test.dart';
void main() {
  test('runs a lap', runLap);
  garage.test('x', () { Car('a'); });
}
`;
    expect(rows(src).every(([, mark]) => mark === "-")).toBe(true);
  });
});
