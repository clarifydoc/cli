/**
 * A chain `activation.getPlan().getTarget()` on a local declared as `LiveActivation`, an interface that only extends the
 * one declaring `getPlan`, is typed by that method's declared return type: the lookup walks the interface's `extends`.
 * The project's packages sit under a registered external prefix (`org.apache.`): the import of a class a project file
 * declares there is that file's, so the `extends` name finds its file. A same-named abstract class in the impl package
 * is no stand-in for the imported interface, and two classes declare `getTarget`, so no unique name could either.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { FileAnalysis } from "../../../types/analysis.js";

async function analyzeAll(sources: Record<string, string>): Promise<FileAnalysis[]> {
  const root = await mkdtemp(join(tmpdir(), "chain-super-"));
  const out = await mkdtemp(join(tmpdir(), "chain-super-out-"));
  const result: FileAnalysis[] = [];
  for (const [rel, src] of Object.entries(sources)) {
    await mkdir(join(root, rel, ".."), { recursive: true });
    await writeFile(join(root, rel), src);
    const r = await analyzeFile({
      file: { absolutePath: join(root, rel), relativePath: rel, language: "java" as never },
      frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
    } as never);
    result.push(r!.analysis);
  }
  return result;
}

const sources = {
  "league.engine/org/apache/league/iapi/sql/Activation.java": `package org.apache.league.iapi.sql;
import org.apache.league.iapi.sql.execute.MatchPlan;
public interface Activation { MatchPlan getPlan(); }
`,
  "league.engine/org/apache/league/iapi/sql/execute/LiveActivation.java": `package org.apache.league.iapi.sql.execute;
import org.apache.league.iapi.sql.Activation;
public interface LiveActivation extends Activation { void kickOff(); }
`,
  "league.engine/org/apache/league/iapi/sql/execute/MatchPlan.java": `package org.apache.league.iapi.sql.execute;
public interface MatchPlan { String getTarget(); }
`,
  "league.engine/org/apache/league/impl/sql/GenericPlan.java": `package org.apache.league.impl.sql;
import org.apache.league.iapi.sql.execute.MatchPlan;
public class GenericPlan implements MatchPlan { public String getTarget() { return "t"; } }
`,
  "league.engine/org/apache/league/impl/sql/execute/BaseActivation.java": `package org.apache.league.impl.sql.execute;
import org.apache.league.iapi.sql.execute.MatchPlan;
public abstract class BaseActivation implements LiveActivation { public final MatchPlan getPlan() { return null; } }
`,
  "league.engine/org/apache/league/impl/sql/execute/LiveActivation.java": `package org.apache.league.impl.sql.execute;
public abstract class LiveActivation extends BaseActivation { }
`,
  "league.engine/org/apache/league/impl/jdbc/Report.java": `package org.apache.league.impl.jdbc;
import org.apache.league.iapi.sql.execute.LiveActivation;
class Report {
  String target(Object lcc) {
    LiveActivation activation = lookup(lcc);
    return activation.getPlan().getTarget();
  }
  LiveActivation lookup(Object lcc) { return null; }
}
`,
};

describe("chain return type through the receiver's supertypes", () => {
  it("links the chain's second call to the declared return type's method", async () => {
    const files = await analyzeAll(sources);
    const links = buildSymbolLinks(files).filter((l) => l.sourceSymbol === "Report.target").map((l) => `${l.callName} -> ${l.targetFile}`);
    expect(links).toContain("activation.getPlan().getTarget -> league.engine/org/apache/league/iapi/sql/execute/MatchPlan.java");
  });
});
