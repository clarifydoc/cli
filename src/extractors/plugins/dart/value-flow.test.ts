/**
 * Dart value-flow facts through the real per-file pipeline and the linker: a function value in a local, a field, a
 * list or map, a factory's return, and a widget's `onPressed` handed to its constructor and run by its State — each
 * beside a namesake that must link nothing.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { mkdtemp, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { FileAnalysis } from "../../../types/analysis.js";

async function analyzeAll(files: Record<string, string>, projectOf: (rel: string) => string = () => "root"): Promise<FileAnalysis[]> {
  const root = await mkdtemp(join(tmpdir(), "dart-vf-"));
  const out = await mkdtemp(join(tmpdir(), "dart-vf-out-"));
  const analyses: FileAnalysis[] = [];
  for (const [rel, src] of Object.entries(files)) {
    await mkdir(join(root, dirname(rel)), { recursive: true });
    await writeFile(join(root, rel), src);
  }
  for (const rel of Object.keys(files)) {
    const result = await analyzeFile({
      file: { absolutePath: join(root, rel), relativePath: rel, language: "dart" },
      frameworkIds: [],
      projectId: projectOf(rel),
      outputOpts: { outputDir: out, pretty: false },
      verbose: false,
      projectRoot: root,
      tsconfigAliases: new Map(),
    } as never);
    analyses.push(result!.analysis);
  }
  return analyses;
}

const flow = (analyses: FileAnalysis[]): string[] =>
  buildSymbolLinks(analyses)
    .filter((l) => l.strategy === "value-flow")
    .map((l) => `${l.sourceSymbol}: ${l.callName} -> ${l.targetFile}::${l.targetSymbol}`)
    .sort();

const FUNCTIONS = `void saveClub() {}
void loadClub() {}
void retireClub() {}
`;

describe("Dart value flow", () => {
  let links: string[];
  beforeAll(async () => {
    const analyses = await analyzeAll({
      "lib/actions.dart": FUNCTIONS,
      "lib/wiring.dart": `import 'actions.dart';

void wrapper(void Function() cb) {
  cb();
}

void localCopy() {
  final f = saveClub;
  final g = f;
  wrapper(g);
}

class Holder {
  VoidCallback? stored;
  void arm() {
    stored = loadClub;
  }
  void fire() {
    stored?.call();
  }
}

VoidCallback makeHandler() => retireClub;

void viaFactory() {
  final h = makeHandler();
  h();
}

void viaList() {
  final handlers = [saveClub, loadClub];
  for (final h in handlers) {
    h();
  }
}

class Registry {
  final table = <String, VoidCallback>{'save': saveClub};
  void fire() {
    table['save']!();
  }
}

class Gate {
  final VoidCallback _cb;
  late final VoidCallback later = () => retireClub();
  Gate(VoidCallback cb) : _cb = cb;
  void open() {
    _cb();
    later();
  }
}

void useGate() {
  Gate(saveClub);
}

void viaClosure(void Function()? onDone) {
  final cb = () => retireClub();
  cb();
  onDone!();
}
`,
      // A class with its own call(): the ordinary linker's, never a held function's.
      "lib/caller.dart": `class Caller {
  void call() {}
}
void useCaller() {
  final c = Caller();
  c.call();
}
void saveClubDecoy() {}
`,
      "lib/button.dart": `import 'package:flutter/material.dart';
import 'actions.dart';

class ClubButton extends StatefulWidget {
  final VoidCallback onPressed;
  final void Function(String)? onLongPressCallback;
  const ClubButton({required this.onPressed, this.onLongPressCallback});
  State<ClubButton> createState() => _ClubButtonState();
}

class _ClubButtonState extends State<ClubButton> {
  void tap() {
    widget.onPressed();
    widget.onLongPressCallback!('club');
  }
}

class Screen {
  Widget build() {
    return ClubButton(onPressed: saveClub, onLongPressCallback: (c) => loadClub());
  }
}
`,
      // The same field name on an unrelated widget, given another function.
      "lib/other_button.dart": `import 'package:flutter/material.dart';
import 'actions.dart';

class OtherButton extends StatefulWidget {
  final VoidCallback onPressed;
  const OtherButton({required this.onPressed});
  State<OtherButton> createState() => _OtherButtonState();
}

class _OtherButtonState extends State<OtherButton> {
  void tap() {
    widget.onPressed();
  }
}

class OtherScreen {
  Widget build() {
    return OtherButton(onPressed: retireClub);
  }
}
`,
    });
    links = flow(analyses);
  });

  it("follows a local copied and handed to a wrapper", () => {
    expect(links).toContain("wrapper: cb -> lib/actions.dart::saveClub");
    expect(links.filter((l) => l.startsWith("wrapper:"))).toHaveLength(1);
  });

  it("follows a field set in one method and called in another", () => {
    expect(links).toContain("Holder.fire: stored.call -> lib/actions.dart::loadClub");
    expect(links.filter((l) => l.startsWith("Holder.fire:"))).toHaveLength(1);
  });

  it("follows a factory's return", () => {
    expect(links).toContain("viaFactory: h -> lib/actions.dart::retireClub");
  });

  it("follows the elements of a list and a map", () => {
    expect(links).toContain("viaList: h -> lib/actions.dart::saveClub");
    expect(links).toContain("viaList: h -> lib/actions.dart::loadClub");
    expect(links).toContain("Registry.fire: table[] -> lib/actions.dart::saveClub");
  });

  it("carries a constructor argument through an initializer list and a field initializer's closure", () => {
    expect(links.filter((l) => l.startsWith("Gate.open:")).sort()).toEqual([
      "Gate.open: _cb -> lib/actions.dart::saveClub",
      "Gate.open: later -> lib/actions.dart::retireClub",
    ]);
  });

  it("runs a closure that calls one function, and a callback parameter through `!`", () => {
    expect(links).toContain("viaClosure: cb -> lib/actions.dart::retireClub");
    expect(links.filter((l) => l.startsWith("viaClosure: onDone"))).toEqual([]);
  });

  it("joins a widget's constructor argument to the State's widget.onPressed", () => {
    expect(links.filter((l) => l.startsWith("_ClubButtonState.tap: widget.onPressed "))).toEqual([
      "_ClubButtonState.tap: widget.onPressed -> lib/actions.dart::saveClub",
    ]);
    expect(links).toContain("_ClubButtonState.tap: widget.onLongPressCallback -> lib/actions.dart::loadClub");
  });

  it("keeps an unrelated widget's namesake field apart", () => {
    expect(links.filter((l) => l.startsWith("_OtherButtonState.tap:"))).toEqual([
      "_OtherButtonState.tap: widget.onPressed -> lib/actions.dart::retireClub",
    ]);
  });

  it("leaves a class's own call() to the ordinary linker", () => {
    expect(links.filter((l) => l.startsWith("useCaller:"))).toEqual([]);
  });
});

describe("Dart value flow keeps the ordinary links of calls that only look held", () => {
  it("scopes a local to its block, lets a parameter shadow a method, and leaves a callable object alone", async () => {
    const analyses = await analyzeAll({
      "lib/repo.dart": "class Repo {}\n",
      "lib/styles.dart": `import 'repo.dart';
class Customizer {
  String baseStyle(String family) => family;
  String callout(bool mobile) {
    if (mobile) {
      final baseStyle = this.baseStyle('a');
      return baseStyle;
    } else {
      return baseStyle('b');
    }
  }
  void fold(void Function(int) onSuccess) {
    onSuccess(1);
  }
  void onSuccess(int v) {}
}
final getIt = createLocator();
void resolve() {
  getIt<Repo>();
}
`,
    });
    const all = buildSymbolLinks(analyses).map((l) => `${l.sourceSymbol}: ${l.callName} -> ${l.targetSymbol} [${l.strategy}]`);
    // `baseStyle('b')` is the method: the local of the other branch is out of scope there.
    expect(all.some((l) => l.startsWith("Customizer.callout: baseStyle -> Customizer.baseStyle"))).toBe(true);
    // `onSuccess(1)` runs the parameter, never the method of the same name.
    expect(all.filter((l) => l.startsWith("Customizer.fold: onSuccess"))).toEqual([]);
    // `getIt<Repo>()` is a callable object: the ordinary link to the type argument stays.
    expect(all.some((l) => l.startsWith("resolve: getIt<Repo> -> Repo"))).toBe(true);
  });
});

describe("Dart value flow through a typedef'd function type", () => {
  it("recognises a typedef of the same file or another, never a class of that name", async () => {
    const found = flow(await analyzeAll({
      "lib/types.dart": `typedef ClubTask = void Function(Club club);
class Club {}
class Squad {}
typedef Tasks = List<void Function()>;
typedef Club Maker(int id);
`,
      "lib/actions.dart": `void saveClub(Club c) {}
void loadClub(Club c) {}
void retireClub(Club c) {}
`,
      "lib/editor.dart": `import 'types.dart';
import 'actions.dart';
typedef LocalTask = void Function();
void localOne() {}
class Editor {
  Editor({required this.onSave, required this.onLoad});
  final ClubTask onSave;
  final LocalTask onLoad;
  ClubTask? onRetire;
  void fire(Club c) {
    onSave(c);
    onLoad();
    onRetire?.call(c);
  }
}
class Lookalike {
  Lookalike(this.onSave);
  final Squad onSave;
  void fire(Club c) {
    onSave(c);
  }
}
class Table {
  Table(this.onSave);
  final Tasks onSave;
  void fire(Club c) {
    onSave(c);
  }
}
void assemble() {
  final t = Table([saveClub]);
  t.fire(Club());
  final e = Editor(onSave: saveClub, onLoad: localOne);
  e.onRetire = retireClub;
  e.fire(Club());
}
`,
    }));
    expect(found).toContain("Editor.fire: onSave -> lib/actions.dart::saveClub");
    expect(found).toContain("Editor.fire: onLoad -> lib/editor.dart::localOne");
    expect(found).toContain("Editor.fire: onRetire.call -> lib/actions.dart::retireClub");
    expect(found.filter((l) => l.startsWith("Lookalike.fire:") || l.startsWith("Table.fire:"))).toEqual([]);
  });
});

describe("Dart value flow: a name two sub-projects declare differently", () => {
  it("reads the name through the file's own imports, never a pool across sub-projects", async () => {
    const found = flow(await analyzeAll({
      "league/lib/kick.dart": `typedef Kick = void Function(Player p);
class Player {}
`,
      "cup/lib/kick.dart": `class Kick {
  void call(Player p) {}
}
class Player {}
`,
      "cup/lib/actions.dart": `void scoreGoal(Player p) {}
`,
      "cup/lib/own.dart": `import 'kick.dart';
import 'actions.dart';
class OwnTaker {
  OwnTaker(this.onKick);
  final Kick onKick;
  void fire(Player p) {
    onKick(p);
  }
}
void ownWire() {
  OwnTaker(scoreGoal).fire(Player());
}
`,
      "cup/lib/foreign.dart": `import '../../league/lib/kick.dart';
import 'actions.dart';
class ForeignTaker {
  ForeignTaker(this.onKick);
  final Kick onKick;
  void fire(Player p) {
    onKick(p);
  }
}
void foreignWire() {
  ForeignTaker(scoreGoal).fire(Player());
}
`,
      "arena/lib/stray.dart": `import '../../cup/lib/actions.dart';
class StrayTaker {
  StrayTaker(this.onKick);
  final Kick onKick;
  void fire(Player p) {
    onKick(p);
  }
}
void strayWire() {
  StrayTaker(scoreGoal).fire(Player());
}
`,
    }, (rel) => rel.split("/")[0]!));
    expect(found.filter((l) => l.startsWith("OwnTaker.fire:") || l.startsWith("StrayTaker.fire:"))).toEqual([]);
    expect(found).toContain("ForeignTaker.fire: onKick -> cup/lib/actions.dart::scoreGoal");
  });

  it("reads a field's kind from the value after its name, and keeps a default value's construction a call", async () => {
    const [a] = await analyzeAll({
      "lib/club.dart": `class Club {
  Club({this.score = 0, this.wait = const Pause(2)});
  final int score;
  final int wait;
  var kick = () => 1;
  void play({Pause rest = const Pause(1)}) {}
}
class Pause { const Pause(this.n); final int n; }
`,
    });
    const methods = a!.classes.find((c) => c.name === "Club")!.methods;
    const ctor = methods.find((f) => f.isConstructor);
    // A typed primitive field with no initializer stays a plain value: no copy of the formal into it.
    expect(ctor?.valueFlow ?? []).toEqual([]);
    expect(ctor?.calls?.map((c) => c.name)).toContain("Pause");
    expect(methods.find((f) => f.name === "play")?.calls?.map((c) => c.name)).toContain("Pause");
  });
});

describe("Dart value flow: closures of several calls, mixins, enum fields, typed receivers", () => {
  let links: string[];
  beforeAll(async () => {
    const analyses = await analyzeAll({
      "lib/clock.dart": `void startClock() {}
void pauseClock() {}
void logGoal(int n) {}
void notifyFans(int n) {}
void sellTickets(int n) {}
void a1() {}
void a2() {}
void a3() {}
void a4() {}
void a5() {}
`,
      "lib/other.dart": `void startClock() {}
void logGoal(int n) {}
void sellTickets(int n) {}
`,
      "lib/league.dart": `import 'clock.dart';

typedef ScoreSink = void Function(int n);

class Ticker {
  final ScoreSink sink;
  Ticker(this.sink);
  void tick() { sink(1); }
}

class Crowd {
  final ScoreSink sink;
  Crowd(this.sink);
  void tick() { sink(1); }
}

void wire() {
  Ticker((n) { logGoal(n); notifyFans(n); }).tick();
  Crowd((n) { a1(); a2(); a3(); a4(); a5(); }).tick();
}

mixin Tracking {
  final void Function() onTrack = () { startClock(); };
  void fire() { onTrack(); }
}

enum MatchPhase {
  kickoff(startClock),
  halfTime(pauseClock);

  const MatchPhase(this.onEnter);

  final void Function() onEnter;
}

void enterPhase(MatchPhase phase) {
  phase.onEnter();
}

class Whistle {
  void onEnter() {}
}

void blow(Whistle w) {
  w.onEnter();
}
`,
    });
    links = flow(analyses);
  });

  it("holds every call of a closure of two or three project calls, and drops one of five", () => {
    expect(links).toContain("Ticker.tick: sink -> lib/clock.dart::logGoal");
    expect(links).toContain("Ticker.tick: sink -> lib/clock.dart::notifyFans");
    expect(links.filter((l) => l.startsWith("Crowd.tick"))).toEqual([]);
  });

  it("runs a field initializer of a mixin, to the file's own function and not its namesake", () => {
    expect(links).toContain("Tracking.fire: onTrack -> lib/clock.dart::startClock");
    expect(links.filter((l) => l.includes("other.dart"))).toEqual([]);
  });

  it("follows an enum's constructor argument into the field a typed parameter runs", () => {
    expect(links).toContain("enterPhase: phase.onEnter -> lib/clock.dart::startClock");
    expect(links).toContain("enterPhase: phase.onEnter -> lib/clock.dart::pauseClock");
  });

  it("leaves a method of the same name on another class to the name tiers", () => {
    expect(links.filter((l) => l.startsWith("blow:"))).toEqual([]);
  });
});

describe("Dart value flow: enum constant arguments follow the constructor's parameter order", () => {
  let links: string[];
  beforeAll(async () => {
    const analyses = await analyzeAll({
      "lib/league.dart": `void kickoff() {}
void fulltime() {}
void trophy() {}

enum Pair {
  start(kickoff, trophy);

  final void Function() first;
  final void Function() second;
  const Pair(this.first, this.second);

  void go() {
    first();
    second();
  }
}

enum Optional {
  start(kickoff),
  stop(fulltime, extra: trophy);

  final void Function() main;
  final void Function()? extra;
  const Optional(this.main, {this.extra});

  void go() {
    main();
    extra?.call();
  }
}

enum Bracket {
  start(kickoff, trophy);

  final void Function() main;
  final void Function() last;
  const Bracket([this.main, this.last]);

  void go() {
    main();
    last();
  }
}
`,
    });
    links = flow(analyses);
  });

  it("hands each argument to the field of its position", () => {
    expect(links.filter((l) => l.startsWith("Pair.go"))).toEqual([
      "Pair.go: first -> lib/league.dart::kickoff",
      "Pair.go: second -> lib/league.dart::trophy",
    ]);
  });

  it("hands a named argument to the named field and the rest by position", () => {
    expect(links.filter((l) => l.startsWith("Optional.go"))).toEqual([
      "Optional.go: extra.call -> lib/league.dart::trophy",
      "Optional.go: main -> lib/league.dart::fulltime",
      "Optional.go: main -> lib/league.dart::kickoff",
    ]);
  });

  it("reads an optional positional parameter in order too", () => {
    expect(links.filter((l) => l.startsWith("Bracket.go"))).toEqual([
      "Bracket.go: last -> lib/league.dart::trophy",
      "Bracket.go: main -> lib/league.dart::kickoff",
    ]);
  });
});

describe("Dart value flow: a function-typed field run through a parameter typed by a class of another file", () => {
  let links: string[];
  beforeAll(async () => {
    const analyses = await analyzeAll({
      "lib/clock.dart": `void startClock() {}
void pauseClock() {}
`,
      "lib/phase.dart": `class MatchPhase {
  const MatchPhase(this.onEnter, {required this.onExit});
  final void Function() onEnter;
  final void Function() onExit;
  void reset() {}
  int minutes() => 90;
}
class Whistle {
  void onEnter() {}
}
`,
      "lib/league.dart": `import 'clock.dart';
import 'phase.dart';

void enterPhase(MatchPhase phase) {
  phase.onEnter();
  phase.reset();
  phase.minutes();
}

void leavePhase(MatchPhase phase) {
  phase.onExit?.call();
}

void blow(Whistle w) {
  w.onEnter();
}

void run() {
  final phase = MatchPhase(startClock, onExit: pauseClock);
  enterPhase(phase);
  leavePhase(phase);
}
`,
    });
    links = flow(analyses);
  });

  it("runs what the class's constructor was given", () => {
    expect(links).toContain("enterPhase: phase.onEnter -> lib/clock.dart::startClock");
  });

  it("runs it through `?.call()` too", () => {
    expect(links).toContain("leavePhase: phase.onExit.call -> lib/clock.dart::pauseClock");
    expect(links).not.toContain("leavePhase: phase.onExit.call -> lib/clock.dart::startClock");
  });

  it("a method of the class, and a namesake method on another class, link nothing", () => {
    expect(links.filter((l) => l.startsWith("enterPhase: phase.reset") || l.startsWith("enterPhase: phase.minutes"))).toEqual([]);
    expect(links.filter((l) => l.startsWith("blow:"))).toEqual([]);
  });
});

describe("Dart value flow: a multi-line constructor parameter is no callable property", () => {
  let links: string[];
  beforeAll(async () => {
    const analyses = await analyzeAll({
      "lib/clock.dart": `void startClock() {}
`,
      "lib/phase.dart": `class MatchPhase {
  MatchPhase(
    int minutes,
    void Function() onEnter
  );
  void reset() {}
}
`,
      "lib/league.dart": `import 'clock.dart';
import 'phase.dart';

void enterPhase(MatchPhase phase) {
  phase.onEnter();
}

void run() {
  enterPhase(MatchPhase(90, startClock));
}
`,
    });
    links = flow(analyses);
  });

  it("a parameter before `);` is not a field", () => {
    expect(links.filter((l) => l.startsWith("enterPhase:"))).toEqual([]);
  });
});
