/**
 * A JDK exception the project does not declare is still a `Throwable` (`calls.libraryAncestors`): passed beside a
 * `(Referee, String, Throwable, Object...)` and a `(Referee, String, Object...)` constructor it takes the `Throwable` one,
 * as does a project exception whose superclass is a library one. A project class that only shares a JDK exception's name
 * is the project's (it is no `Throwable`), and a library class the table does not hold stays a tie
 * (real-repo FP: `new Failure(log, id, e, args)` on a caught library exception).
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import "../../registry.js";
import type { FileAnalysis } from "../../../types/analysis.js";

async function analyzeAll(files: Record<string, string>): Promise<FileAnalysis[]> {
  const root = await mkdtemp(join(tmpdir(), "lib-exc-"));
  const out = await mkdtemp(join(tmpdir(), "lib-exc-out-"));
  for (const [rel, src] of Object.entries(files)) {
    await mkdir(dirname(join(root, rel)), { recursive: true });
    await writeFile(join(root, rel), src);
  }
  const analyses: FileAnalysis[] = [];
  for (const rel of Object.keys(files)) {
    const result = await analyzeFile({
      file: { absolutePath: join(root, rel), relativePath: rel, language: rel.endsWith(".kt") ? "kotlin" : "java" },
      frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
    } as never);
    analyses.push(result!.analysis);
  }
  return analyses;
}

const P = "src/main/java/com/example/league";
const files: Record<string, string> = {
  [`${P}/MatchException.java`]: `package com.example.league;
public class MatchException extends Exception {
    public MatchException(Referee referee, String code, Throwable cause, Object... args) { super(code, cause); }
    public MatchException(Referee referee, String code, Object... args) { super(code); }
}
`,
  [`${P}/LeagueException.java`]: "package com.example.league;\npublic class LeagueException extends RuntimeException { }\n",
  [`${P}/Referee.java`]: "package com.example.league;\npublic class Referee { }\n",
  [`${P}/rules/IllegalStateException.java`]: "package com.example.league.rules;\npublic class IllegalStateException { }\n",
  [`${P}/Fixtures.java`]: `package com.example.league;
import java.util.NoSuchElementException;
import com.example.league.rules.IllegalStateException;
public class Fixtures {
    void kickoff(Referee referee, String club) throws MatchException {
        try { schedule(club); } catch (NoSuchElementException missing) { throw new MatchException(referee, "missing", missing, club); }
    }
    void replay(Referee referee, String club) throws MatchException {
        try { schedule(club); } catch (LeagueException wrapped) { throw new MatchException(referee, "league", wrapped, club); }
    }
    void postpone(Referee referee, String club) throws MatchException {
        throw new MatchException(referee, "postponed", club, club);
    }
    void review(Referee referee, IllegalStateException state) throws MatchException {
        throw new MatchException(referee, "review", state, "var");
    }
    void abandon(Referee referee, Thread pitch) throws MatchException {
        throw new MatchException(referee, "abandoned", pitch, "rain");
    }
    private void schedule(String club) { }
}
`,
  ["src/main/kotlin/com/example/league/Stands.kt"]: `package com.example.league
class Stands {
    fun open(referee: Referee, club: String) {
        try { club.length } catch (e: IllegalArgumentException) { throw MatchException(referee, "stands", e, club) }
    }
}
`,
};

describe("JDK exception arguments", () => {
  it("take the Throwable overload; a namesake project class, a string and an unknown library class do not", async () => {
    const links = buildSymbolLinks(await analyzeAll(files)).filter((l) => /(?:^|\s)MatchException$/.test(l.callName));
    // (Referee, String, Throwable, Object...) is line 3, (Referee, String, Object...) line 4.
    expect(links.map((l) => `${l.sourceSymbol} -> ${l.targetLine}${l.overloadsFit ? " tie" : ""}`).sort()).toEqual([
      "Fixtures.abandon -> 3 tie", "Fixtures.kickoff -> 3", "Fixtures.postpone -> 4", "Fixtures.replay -> 3", "Fixtures.review -> 4",
      "Stands.open -> 3",
    ]);
  }, 30_000);
});
