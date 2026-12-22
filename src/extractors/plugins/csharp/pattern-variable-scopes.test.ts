/**
 * A pattern variable belongs to its `switch` section (or arm, or block): a name bound in two of them is typed at each call
 * by the binding around it, so a library type links nothing and a project type links its own class.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { grpcClientCalls } from "../../../core/grpc-clients.js";
import type { FileAnalysis } from "../../../types/analysis.js";

async function analyze(source: string, name = "Desk.cs"): Promise<FileAnalysis> {
  const root = await mkdtemp(join(tmpdir(), "cs-pattern-scope-"));
  const out = await mkdtemp(join(tmpdir(), "cs-pattern-scope-out-"));
  await writeFile(join(root, name), source);
  const result = await analyzeFile({
    file: { absolutePath: join(root, name), relativePath: name, language: "csharp" },
    frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
  } as never);
  return result!.analysis;
}
const linksOf = async (source: string, ...others: string[]): Promise<string[]> =>
  buildSymbolLinks(await Promise.all([source, ...others].map((text, i) => analyze(text, i === 0 ? "Desk.cs" : `Other${i}.cs`)))).map((l) => `${l.sourceSymbol}:${l.sourceLine} -> ${l.targetSymbol}`).sort();

describe("C# pattern variables of one name", () => {
  it("a library type in one of two sections never reaches a project method of the called name", async () => {
    expect(await linksOf(`using System;
namespace League;
public class FaultDesk {
    void Log(string line) { }
    public void Read(Exception fault) {
        switch (fault) {
            case InvalidOperationException ex:
                Log(ex.Message);
                break;
            case AggregateException ex:
                ex.Flatten().Handle(e => true);
                break;
        }
    }
}
`, `namespace League;
public class KitRequest { }
public class KitController {
    public bool Handle(KitRequest request) { return true; }
}
`)).toEqual(["FaultDesk.Read:8 -> FaultDesk.Log"]);
  }, 30_000);

  it("a project type links its own class in the section, the arm and the block that binds it", async () => {
    expect(await linksOf(`using System;
public class ClubFault : Exception {
    public string Report() { return ""; }
}
public class PlayerFault : Exception {
    public string Report() { return ""; }
    public string Appeal() { return ""; }
}
public class FaultDesk {
    public void Sections(Exception fault) {
        switch (fault) {
            case ClubFault ex:
                ex.Report();
                break;
            case PlayerFault ex:
                ex.Appeal();
                break;
        }
    }
    public string Arms(Exception fault) {
        return fault switch {
            ClubFault ex => ex.Report(),
            PlayerFault ex => ex.Appeal(),
            AggregateException ex => ex.Handle(e => true),
            _ => ""
        };
    }
    public void Blocks() {
        {
            var ex = new ClubFault();
            ex.Report();
        }
        {
            var ex = new PlayerFault();
            ex.Appeal();
        }
    }
}
`)).toEqual(expect.arrayContaining([
      "FaultDesk.Sections:13 -> ClubFault.Report", "FaultDesk.Sections:16 -> PlayerFault.Appeal",
      "FaultDesk.Arms:22 -> ClubFault.Report", "FaultDesk.Arms:23 -> PlayerFault.Appeal",
      "FaultDesk.Blocks:31 -> ClubFault.Report", "FaultDesk.Blocks:35 -> PlayerFault.Appeal",
    ]));
    const links = await linksOf(`using System;
public class ClubFault : Exception { public string Report() { return ""; } }
public class PlayerFault : Exception { public string Report() { return ""; } }
public class Desk {
    public string Arms(Exception fault) {
        return fault switch {
            ClubFault ex => "",
            AggregateException ex => ex.Report(),
            _ => ""
        };
    }
}
`);
    expect(links).toEqual([]);
  }, 30_000);

  const SQUAD = `namespace League;
public class Kit { public void Fold() { } public void Wash() { } }
public class Boot { public void Fold() { } public void Polish() { } }
public class Shelf<T> { public void Add(T item) { } public T Take() { return default; } }
public class Club { public Kit Main { get; set; } public List<Kit> Items { get; set; } public Kit Load() { return Main; } }
public class Player { public Boot Main { get; set; } public List<Boot> Items { get; set; } public Boot Load() { return Main; } }
`;

  it("a local drawn from one is typed by the binding of its own block", async () => {
    const links = await linksOf(`namespace League;
public class Desk {
    public void Load(object side) {
        switch (side) {
            case Club found: {
                var gear = found.Load();
                gear.Wash();
                break;
            }
            case Player found: {
                var gear = found.Load();
                gear.Fold();
                break;
            }
        }
    }
    public void Read(object side) {
        if (side != null) {
            Club found = (Club)side;
            var gear = found.Main;
            gear.Wash();
        }
        else {
            Player found = (Player)side;
            var gear = found.Main;
            gear.Fold();
        }
    }
    public void Each(object side) {
        if (side != null) {
            Club found = (Club)side;
            foreach (var gear in found.Items) gear.Wash();
        }
        else {
            Player found = (Player)side;
            foreach (var gear in found.Items) gear.Fold();
        }
    }
}
`, SQUAD);
    expect(links.filter((l) => /Fold|Wash/.test(l))).toEqual([
      "Desk.Each:32 -> Kit.Wash", "Desk.Each:36 -> Boot.Fold",
      "Desk.Load:12 -> Boot.Fold", "Desk.Load:7 -> Kit.Wash",
      "Desk.Read:21 -> Kit.Wash", "Desk.Read:26 -> Boot.Fold",
    ]);
  }, 30_000);

  it("an argument and a receiver's type arguments are read from the binding around the call", async () => {
    const source = `namespace League;
public class Desk {
    void Put(Kit kit) { }
    void Put(Boot boot) { }
    void Put(Kit kit, int shelf) { }
    void Put(Boot boot, int shelf) { }
    public void Store(object item) {
        switch (item) {
            case Kit found:
                Put(found);
                break;
            case Boot found:
                Put(found, 1);
                break;
        }
    }
    public void Stock(object item) {
        switch (item) {
            case Shelf<Kit> found:
                found.Add(null);
                break;
            case Shelf<Boot> found:
                found.Take();
                break;
        }
    }
}
`;
    const links = buildSymbolLinks([await analyze(source), await analyze(SQUAD, "Squad.cs")]);
    expect(links.filter((l) => l.callName === "Put").map((l) => `${l.sourceLine} -> ${l.targetLine}`)).toEqual(["10 -> 3", "13 -> 6"]);
    expect(links.filter((l) => l.sourceSymbol === "Desk.Stock").map((l) => [l.sourceLine, l.typeArgs])).toEqual([[20, ["Kit"]], [23, ["Boot"]]]);
  }, 30_000);

  it("a stub built in each of two blocks is called on its own service", async () => {
    const analysis = await analyze(`public class Desk {
    public void Load(Channel channel) {
        {
            var client = new ClubBook.ClubBookClient(channel);
            client.Find(null);
        }
        {
            var client = new CarBook.CarBookClient(channel);
            client.Sell(null);
        }
    }
}
`);
    const calls = grpcClientCalls([analysis], []);
    expect(calls.map((c) => `${c.line} ${c.name}`)).toEqual(["5 ClubBook.Find", "9 CarBook.Sell"]);
  }, 30_000);
});
