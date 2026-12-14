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

const Q = "src/main/java/com/example/stadium";
const nearest: Record<string, string> = {
  [`${Q}/Foul.java`]: "package com.example.stadium;\npublic class Foul extends Exception { }\n",
  [`${Q}/TransferError.java`]: "package com.example.stadium;\npublic class TransferError extends RuntimeException { }\n",
  [`${Q}/Linesman.java`]: `package com.example.stadium;
public class Linesman {
    public void wave(Throwable flag) { }
    public void wave(Exception flag) { }
    public void flag(Exception error) { }
    public void flag(RuntimeException error) { }
    public void report(java.io.IOException gate) { }
    public void report(RuntimeException gate) { }
    public void mark(java.io.IOException gate) { }
    public void mark(com.example.forms.BindingResult result) { }
}
`,
  [`${Q}/Stadium.java`]: `package com.example.stadium;
import com.example.gate.ConnectException;
import com.example.gate.BindException;
public class Stadium {
    void offside(Linesman linesman, Foul foul) { linesman.wave(foul); }
    void transfer(Linesman linesman, TransferError error) { linesman.flag(error); }
    void turnstile(Linesman linesman) {
        try { open(); } catch (ConnectException turnstile) { linesman.report(turnstile); }
    }
    void binding(Linesman linesman) {
        try { open(); } catch (BindException binding) { linesman.mark(binding); }
    }
    private void open() { }
}
`,
};

describe("JDK exception supertypes in an overload choice", () => {
  it("take the nearer supertype's overload, and leave a library namesake of a JDK exception unknown", async () => {
    const links = buildSymbolLinks(await analyzeAll(nearest)).filter((l) => l.sourceFile.endsWith("Stadium.java") && l.targetFile?.endsWith("Linesman.java"));
    // wave(Exception) is line 4, flag(RuntimeException) line 6; report (lines 7-8) and mark (lines 9-10) tie.
    expect(links.map((l) => `${l.sourceSymbol} -> ${l.targetLine}${l.overloadsFit ? " tie" : ""}`).sort()).toEqual([
      "Stadium.binding -> 10 tie", "Stadium.offside -> 4", "Stadium.transfer -> 6", "Stadium.turnstile -> 8 tie",
    ]);
  }, 30_000);
});

const U = "src/main/java/com/example/gate";
const unknownTyped: Record<string, string> = {
  [`${U}/GateDown.java`]: "package com.example.gate;\nimport com.example.tickets.TicketException;\npublic class GateDown extends TicketException { }\n",
  [`${U}/Steward.java`]: `package com.example.gate;
import java.io.IOException;
public class Steward {
    public void flag(Exception failure) { }
    public void flag(RuntimeException failure) { }
    public void card(IOException failure) { }
    public void card(Exception failure) { }
    public void post(IOException failure, int minute) { }
    public void post(Exception failure, int minute) { }
}
`,
  [`${U}/Gate.java`]: `package com.example.gate;
import com.example.tickets.TicketException;
public class Gate {
    void tickets(Steward steward) {
        try { lock(); } catch (TicketException ticket) { steward.flag(ticket); }
    }
    void callAhead(Steward steward) {
        try { lock(); } catch (TicketException busy) { steward.card(busy); }
    }
    void scoreboard(Steward steward) {
        try { lock(); } catch (TicketException busy) { steward.post(busy, 45); }
    }
    void closed(Steward steward) {
        try { lock(); } catch (GateDown down) { steward.card(down); }
    }
    private void lock() { }
}
`,
  ["src/main/kotlin/com/example/gate/Turnstile.kt"]: `package com.example.gate
import com.example.tickets.TicketException
class Turnstile {
    fun callAhead(steward: Steward) {
        try { lock() } catch (busy: TicketException) { steward.card(busy) }
    }
    fun lock() { }
}
`,
};

describe("an exception argument of a library class the table does not hold", () => {
  it("keeps the tie between overloads on stated supertypes, in Java and Kotlin", async () => {
    const links = buildSymbolLinks(await analyzeAll(unknownTyped)).filter((l) => l.targetFile?.endsWith("Steward.java"));
    // Every call fits both overloads of its name as unknown: none links INFERRED to the narrower one.
    expect(links.every((l) => l.overloadsFit && l.confidence === "AMBIGUOUS")).toBe(true);
    expect(links.map((l) => l.sourceSymbol).sort()).toEqual(["Gate.callAhead", "Gate.closed", "Gate.scoreboard", "Gate.tickets", "Turnstile.callAhead"]);
  }, 30_000);
});
