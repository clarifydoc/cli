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
      ["main", "-", "helper"],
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
    expect(rows(src).map(([name, mark]) => [name, mark])).toEqual([["main", "-"], ["suite parseUrl", "suite:"], ["parseUrl › parse", "case:parseUrl"], ["suite Url.parse", "suite:"], ["Url.parse › trims", "case:Url.parse"]]);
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
      ["main", "-", ""],
      ["suite GarageBloc", "suite:", ""],
      ["GarageBloc › parks a car", "case:GarageBloc", "GarageBloc,bloc.add,ParkCar,GarageState.full"],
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
