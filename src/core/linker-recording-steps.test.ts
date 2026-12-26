/** The links after each step of the linker, written down with what the next step needs: each step can be run again from them alone. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { FileAnalysis, SymbolLink } from "../types/analysis.js";
import type { LinkStep } from "./linker-boundary.js";
import { analysesOf, leagueAnalyses, leagueInput, recordRun } from "./linker-project-testkit.js";
import type { RecordedState } from "./linker-recording.js";
import { readJson, readList, readRecording, replaySteps } from "./linker-replay-testkit.js";

const FILES: Record<string, string> = {
  // Two calls of an overloaded method on one line: only the call a link was made for tells them apart.
  "garage/Garage.java": `package garage;
class Garage {
  void repair(int hours) { }
  void repair(String part) { }
  void open() { repair("clutch"); repair(3); }
}
`,
  // A call on an abstract method runs the one override: its link is replaced once every override is known.
  "garage/Gate.java": `package garage;
abstract class Gate { abstract void lift(int bay); void run() { lift(1); } }
class CarGate extends Gate { void lift(int bay) { } }
`,
  // The factory stands in for the member of the store it builds until the client handed to it names the member.
  "web/api.ts": `export class ClubsApi {
  async updateOne(id: string) { return fetch("/api/clubs/" + id); }
}
export class LeagueApi { clubs: ClubsApi = new ClubsApi(); }
export function useLeagueApi(): LeagueApi { return new LeagueApi(); }
`,
  "web/actions.ts": `import type { ClubsApi } from "./api";
export function useActions(api: ClubsApi) {
  async function updateOne(club: { id: string }) { return await api.updateOne(club.id); }
  return { updateOne };
}
export function useStore(api: ClubsApi) {
  const actions = useActions(api);
  return { actions };
}
`,
  "web/store.ts": `import { useStore } from "./actions";
import { useLeagueApi } from "./api";
export function useClubStore() {
  const api = useLeagueApi();
  return useStore(api.clubs);
}
`,
  "web/page.ts": `import { useClubStore } from "./store";
const clubStore = useClubStore();
export async function handleEdit(club: { id: string }) {
  await clubStore.actions.updateOne(club);
}
`,
  // Two classes of one name in a file: the call says which of them it means while it is resolved.
  "shop/Shop.cs": `namespace Shop
{
  public class Left
  {
    public class Builder
    {
      public int Build() { return 1; }
    }
  }
  public class Right
  {
    public class Builder
    {
      public int Build() { return 2; }
    }
  }
  public class Till
  {
    public int Take(Left.Builder left) { return left.Build(); }
  }
}
`,
  // The one instance of an interface no class implements: a call runs its body.
  "book/Ledger.scala": `package book
trait Ledger { def total(): Int }
object Book {
  val ledger = new Ledger {
    def total(): Int = 3
  }
  def read(book: Ledger): Int = book.total()
}
`,
};

describe("the links after each step of the linker", () => {
  let analyses: FileAnalysis[];
  beforeAll(async () => {
    analyses = await analysesOf(FILES);
  }, 60_000);

  const record = (): string => recordRun({ analyses, packageKeys: [], testDirectories: [], wants: { attributeWrites: true } });
  /** The links of a call after a step, as `line of the call > target file:line`. */
  const linksOf = (folder: string, step: LinkStep, callName: string): string[] =>
    readList<SymbolLink>(folder, `links-${step}`).filter((l) => l.callName === callName && l.relation === "calls").map((l) => `${l.sourceLine} > ${l.targetFile}:${l.targetLine}`);

  it("are what they were then, though a later step changes them", () => {
    const folder = record();
    expect(linksOf(folder, "11-references", "repair")).toEqual(["5 > garage/Garage.java:4", "5 > garage/Garage.java:4"]);
    expect(linksOf(folder, "12-overloads", "repair")).toEqual(["5 > garage/Garage.java:4", "5 > garage/Garage.java:3"]);
    // Taken out again.
    expect(linksOf(folder, "06-handlers", "clubStore.actions.updateOne")).toEqual(["4 > web/store.ts:3"]);
    expect(linksOf(folder, "07-parameters", "clubStore.actions.updateOne")).toEqual(["4 > web/api.ts:2"]);
    // Replaced.
    expect(linksOf(folder, "07-parameters", "lift")).toEqual(["2 > garage/Gate.java:2"]);
    expect(linksOf(folder, "09-values", "lift")).toEqual(["2 > garage/Gate.java:3"]);
  });

  it("give the next step's links again, from the files alone", async () => {
    expect(replaySteps(readRecording(record()))).toEqual([]);
    expect(replaySteps(readRecording(recordRun(leagueInput(await leagueAnalyses()))))).toEqual([]);
  });

  it("name the call each was made for by its place in the input", () => {
    const folder = record();
    const calls = readJson<Array<string | null>>(folder, "links-11-references.calls");
    const garage = analyses.findIndex((a) => a.filePath === "garage/Garage.java");
    const ofRepair = readList<SymbolLink>(folder, "links-11-references").flatMap((l, i) => (l.callName === "repair" ? [calls[i]] : []));
    expect(ofRepair).toEqual([`${garage}.classes.0.methods.2.calls.0`, `${garage}.classes.0.methods.2.calls.1`]);
  });

  // Each part of the state is there because a step gives other links without it.
  const without = (folder: string, change: (state: RecordedState) => void): string[] => {
    const state = readJson<RecordedState>(folder, "state");
    change(state);
    writeFileSync(join(folder, "state.json"), JSON.stringify(state));
    // What was changed differs from the run itself, too; the links after it are what counts.
    return replaySteps(readRecording(folder)).filter((d) => /, link /.test(d)).map((d) => d.slice(0, d.indexOf(",")));
  };

  it("need the calls the links were made for", () => {
    const folder = record();
    writeFileSync(join(folder, "links-11-references.calls.json"), JSON.stringify(readList(folder, "links-11-references").map(() => null)));
    expect(replaySteps(readRecording(folder)).filter((d) => /^12-overloads, link /.test(d))).not.toEqual([]);
  });

  it("need the links of overloaded methods", () => {
    expect(new Set(without(record(), (state) => { state.overloaded = []; }))).toEqual(new Set(["13-rows"]));
  });

  it("need the calls that settled which of two classes of a name they mean", () => {
    expect(new Set(without(record(), (state) => { state.settledTwins = {}; }))).toEqual(new Set(["12-overloads"]));
  });

  it("need the one body an interface's method has", () => {
    expect(new Set(without(record(), (state) => { state.loneBody = []; }))).toEqual(new Set(["12-overloads"]));
  });
});
