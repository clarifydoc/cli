/**
 * A bare `this` passed to an overloaded method is an instance of the class it is written in: the overload whose parameter
 * type that class extends or implements is the call's, never the one of a type the class neither extends nor implements.
 * The unrelated overload is declared first in each case, so a link that keeps the first-declared tie cannot pass
 * (real-repo FP: `garage.release(this)` beside `release(Jack)` and `release(Lift)`).
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { JavaKotlinExtractor } from "./functions-classes.js";
import { parseSource } from "../../../parsers/parser-manager.js";
import "../../registry.js";
import type { FileAnalysis } from "../../../types/analysis.js";

async function analyzeAll(files: Record<string, string>): Promise<FileAnalysis[]> {
  const root = await mkdtemp(join(tmpdir(), "this-arg-"));
  const out = await mkdtemp(join(tmpdir(), "this-arg-out-"));
  const analyses: FileAnalysis[] = [];
  for (const [rel, src] of Object.entries(files)) {
    await mkdir(dirname(join(root, rel)), { recursive: true });
    await writeFile(join(root, rel), src);
  }
  for (const rel of Object.keys(files)) {
    const result = await analyzeFile({
      file: { absolutePath: join(root, rel), relativePath: rel, language: "java" as never },
      frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
    } as never);
    analyses.push(result!.analysis);
  }
  return analyses;
}

const P = "src/main/java/com/example/league";
const files: Record<string, string> = {
  [`${P}/Signal.java`]: "package com.example.league;\npublic interface Signal { void sound(); }\n",
  [`${P}/Flag.java`]: "package com.example.league;\npublic interface Flag { void wave(); }\n",
  [`${P}/Gesture.java`]: "package com.example.league;\npublic interface Gesture extends Signal { }\n",
  [`${P}/Official.java`]: "package com.example.league;\npublic class Official { }\n",
  [`${P}/Referee.java`]: `package com.example.league;
public class Referee {
    void stop(Flag f) { }
    void stop(Signal s) { }
    void note(Flag f) { }
    void note(Official o) { }
    void call(Signal s) { }
    void call(Flag f) { }
}
`,
  [`${P}/Whistle.java`]: `package com.example.league;
public class Whistle implements Signal {
    public void sound() { }
    void blow(Referee r) { r.stop(this); }
    void later(Referee r) { Runnable go = () -> r.stop(this); }
}
`,
  [`${P}/Wave.java`]: `package com.example.league;
public class Wave implements Gesture {
    public void sound() { }
    void blow(Referee r) { r.stop(this); }
}
`,
  [`${P}/Linesman.java`]: `package com.example.league;
public class Linesman extends Official {
    void raise(Referee r) { r.note(this); }
}
`,
  [`${P}/Terrace.java`]: `package com.example.league;
public class Terrace extends Thread {
    void shout(Referee r) { r.stop(this); }
}
`,
  [`${P}/Banner.java`]: `package com.example.league;
public class Banner implements Flag {
    public void wave() { }
    void raise(Referee r) { r.call(this); }
    void inner(Referee r) {
        Signal s = new Signal() { public void sound() { r.call(this); } };
    }
}
`,
};

/** `Caller -> Referee line` for the calls of `name`. */
function picks(links: ReturnType<typeof buildSymbolLinks>, name: string): string[] {
  return links.filter((l) => l.callName === `r.${name}`).map((l) => `${l.sourceSymbol} -> ${l.targetLine}${l.overloadsFit ? " tie" : ""}`).sort();
}

describe("Java bare `this` argument", () => {
  it("chooses the overload of a type the enclosing class implements or extends", async () => {
    const links = buildSymbolLinks(await analyzeAll(files));
    // stop(Flag) is line 3, stop(Signal) line 4: Whistle and Wave (through Gesture) implement Signal; a lambda's `this` is the class's.
    // A class whose hierarchy reaches a library type may be either: the call ties.
    expect(picks(links, "stop")).toEqual(["Terrace.shout -> 4 tie", "Wave.blow -> 4", "Whistle.blow -> 4", "Whistle.later -> 4"]);
    // note(Flag) line 5, note(Official) line 6: a subclass reaches its superclass's overload.
    expect(picks(links, "note")).toEqual(["Linesman.raise -> 6"]);
    // call(Signal) line 7, call(Flag) line 8: Banner implements Flag; inside an anonymous Signal, `this` is the Signal.
    expect(picks(links, "call").filter((p) => p.startsWith("Banner.raise"))).toEqual(["Banner.raise -> 8"]);
    expect(picks(links, "call").filter((p) => !p.startsWith("Banner.raise"))).toEqual(["Banner.inner -> 7"]);
  }, 30_000);

  it("writes `this` as the enclosing class, `Club.this` as the named one", async () => {
    const src = `class Club {
  class Squad { void go(Referee r) { r.stop(this); r.stop(Club.this); } }
  void go(Referee r) { r.stop(this, 1); }
}
enum Match { HOME { void go(Referee r) { r.stop(this); } } }`;
    const tree = await parseSource(src, "java" as never, "Club.java");
    const ex = new JavaKotlinExtractor();
    const fns = ex.extractClasses(tree, src).flatMap((c) => c.methods);
    const kinds = fns.flatMap((f) => f.calls.filter((c) => c.name === "r.stop").map((c) => c.argKinds));
    expect(kinds).toEqual(expect.arrayContaining([["+Squad"], ["+Club"], ["+Club", "int"], ["+Match"]]));
  });
});
