import type { ClassInfo } from "../../../types/analysis.js";

/**
 * A JUnit class's primary constructor builds the state its cases use (`class ClubTest(private val stadium: Stadium = Stadiums.open())`):
 * a hook of its class, so a case reaches what the constructor calls. Run after the Kotest and scope readings, in a test file: a
 * constructor already marked (a spec's) stays, and a class with no case, or a constructor that calls nothing, has nothing for a hook
 * to stand for. The hook takes the path its class's marked methods already carry (a nested class under its owners).
 */
export function markKotlinTestConstructors(classes: readonly ClassInfo[]): void {
  for (const cls of classes) {
    const ctor = cls.methods.find((m) => m.name === "constructor" && !m.synthetic);
    const marked = cls.methods.find((m) => m.testCase?.kind === "case");
    if (!ctor || ctor.testCase || !marked || ctor.calls.length === 0) continue;
    ctor.testCase = { title: "constructor", path: marked.testCase!.path, kind: "hook" };
  }
}
