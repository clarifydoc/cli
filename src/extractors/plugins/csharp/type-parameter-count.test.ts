/**
 * C# names a class by its name and its number of type parameters: `Outcome` and `Outcome<T>` are two classes, in one file
 * or in two. Each spelling reaches the members of its own. Through the real per-file pipeline and the linker.
 *
 * A declaration line is tagged P (the plain class) or G (the generic one) in a block comment; a line that must reach one ends
 * in the same letter as a line comment.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { FileAnalysis, SymbolLink } from "../../../types/analysis.js";

async function linksOf(files: Record<string, string>): Promise<SymbolLink[]> {
  const root = await mkdtemp(join(tmpdir(), "type-parameter-count-"));
  const out = await mkdtemp(join(tmpdir(), "type-parameter-count-out-"));
  const analyses: FileAnalysis[] = [];
  for (const [rel, src] of Object.entries(files)) {
    await writeFile(join(root, rel), src);
    const result = await analyzeFile({
      file: { absolutePath: join(root, rel), relativePath: rel, language: "csharp" },
      frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
    } as never);
    analyses.push(result!.analysis);
  }
  return buildSymbolLinks(analyses);
}

/** Per tagged call line, the call as written and the tags its links reach: `"a.Log(); → P"`, `~` before a tie. */
async function reached(files: Record<string, string>): Promise<{ got: string[]; want: string[]; links: SymbolLink[] }> {
  const links = await linksOf(files);
  const lineOf = (file: string, line: number): string => files[file]?.split("\n")[line - 1] ?? "";
  const got: string[] = [];
  const want: string[] = [];
  for (const [file, src] of Object.entries(files)) {
    src.split("\n").forEach((text, i) => {
      const tag = /\/\/([GP])$/.exec(text)?.[1];
      if (!tag) return;
      const call = `${file}:${i + 1} ${text.replace(/\/\/[GP]$/, "").trim()}`;
      const tags = links.filter((l) => l.sourceFile === file && l.sourceLine === i + 1).flatMap((l) => {
        const at = /\/\*([GP])\*\//.exec(lineOf(l.targetFile, l.targetLine))?.[1];
        return at ? [`${l.confidence === "AMBIGUOUS" ? "~" : ""}${at}`] : [];
      });
      got.push(`${call} → ${[...new Set(tags)].join(",")}`);
      want.push(`${call} → ${tag}`);
    });
  }
  expect(want.length).toBeGreaterThan(0);
  return { got, want, links };
}

const PLAIN = `public class Outcome /*P*/
{
    public void Log() { } /*P*/
    public void OnlyPlain() { } /*P*/
    public static Outcome Won() /*P*/
    {
        return new Outcome(); //P
    }
    public static Outcome<T> Of<T>(T value) /*P*/
    {
        return new Outcome<T>(value); //G
    }
    public void Again()
    {
        this.Log(); //P
    }
}
`;
const GENERIC = `public class Outcome<T> : Outcome
{
    private T held;
    public Outcome(T value) { held = value; } /*G*/
    public T Value { get { return held; } }
    public void Log() { } /*G*/
    public T Unwrap() { return held; } /*G*/
    public Outcome<T> Then() { return this; } /*G*/
    public void AgainTyped()
    {
        this.Log(); //G
        base.Log(); //P
        OnlyPlain(); //P
    }
}
`;
const CALLER = `using System.Collections.Generic;
using System.Threading.Tasks;
namespace League;

public class Match
{
    public void Kickoff() { }
}
public class Referee
{
    private readonly Outcome plainField;
    private readonly Outcome<Match> typedField;
    private readonly List<Outcome<Match>> typedList;
    public Outcome PlainProp { get; set; }

    public void Fields()
    {
        plainField.Log(); //P
        typedField.Log(); //G
        PlainProp.Log(); //P
        typedField.OnlyPlain(); //P
    }
    public void Parameters(Outcome a, Outcome<Match> b, League.Outcome<Match>? c)
    {
        a.Log(); //P
        b.Log(); //G
        c?.Log(); //G
        b.Unwrap(); //G
        b.Then().Log(); //G
    }
    public void Built(Match m)
    {
        var a = new Outcome(); //P
        a.Log(); //P
        var b = new Outcome<Match>(m); //G
        b.Log(); //G
        Outcome<Match> c = new(m);
        c.Log(); //G
        Outcome.Won(); //P
        Outcome.Of(m); //P
    }
    public async Task Results()
    {
        var a = Make();
        a.Log(); //P
        var b = MakeTyped();
        b.Log(); //G
        var c = await MakeAsync();
        c.Log(); //G
        foreach (var d in typedList)
        {
            d.Log(); //G
        }
    }
    public void Casts(object o)
    {
        if (o is Outcome<Match> p)
        {
            p.Log(); //G
        }
        ((Outcome)o).Log(); //P
    }
    private Outcome Make() { return null; }
    private Outcome<Match> MakeTyped() { return null; }
    private Task<Outcome<Match>> MakeAsync() { return null; }
}
public class Linesman : Outcome<Match>
{
    public Linesman() : base(null) { }
    public void Flag()
    {
        Log(); //G
        OnlyPlain(); //P
    }
}
public class Steward : Outcome
{
    public void Flag()
    {
        Log(); //P
    }
}
`;

describe("C# classes told apart by their number of type parameters", () => {
  it("in one file, whichever is written first", async () => {
    for (const pair of [PLAIN + GENERIC, GENERIC + PLAIN]) {
      const { got, want } = await reached({ "Outcome.cs": `namespace League;\n${pair}`, "Referee.cs": CALLER });
      expect(got).toEqual(want);
    }
  });

  it("in two files", async () => {
    const { got, want } = await reached({ "Outcome.cs": `namespace League;\n${PLAIN}`, "OutcomeOfT.cs": `namespace League;\n${GENERIC}`, "Referee.cs": CALLER });
    expect(got).toEqual(want);
  });

  it("two interfaces and two abstract bases, through the implementation of each", async () => {
    const { got, want, links } = await reached({ "Stores.cs": `namespace League;
public class Match { }
public interface IStore
{
    void Wipe();
}
public interface IStore<T> : IStore
{
    void Put(T value);
}
public class MatchStore : IStore<Match>
{
    public void Wipe() { } /*G*/
    public void Put(Match value) { } /*G*/
}
public class PlainStore : IStore
{
    public void Wipe() { } /*P*/
}
public abstract class Gate
{
    public abstract void Open();
}
public abstract class Gate<T>
{
    public abstract void Open();
}
public class TypedGate : Gate<Match>
{
    public override void Open() { } /*G*/
}
public class PlainGate : Gate
{
    public override void Open() { } /*P*/
}
public class Startup
{
    public void Configure(IServiceCollection services)
    {
        services.AddScoped<IStore<Match>, MatchStore>();
        services.AddScoped<IStore, PlainStore>();
    }
}
public class Keeper
{
    private readonly IStore plain;
    private readonly IStore<Match> typed;
    public Keeper(IStore a, IStore<Match> b) { plain = a; typed = b; }
    public void Go(Match m, Gate<Match> g, Gate p)
    {
        plain.Wipe(); //P
        typed.Wipe(); //G
        typed.Put(m); //G
        g.Open(); //G
        p.Open(); //P
    }
}
` });
    expect(got).toEqual(want);
    // An implementation of the generic interface implements the one it extends too.
    const fanout = links.filter((l) => l.strategy === "interface-fanout" && l.sourceSymbol.startsWith("IStore")).map((l) => `${l.sourceLine}→${l.targetLine}`);
    expect(fanout.sort()).toEqual(["5→13", "5→18", "9→14"]);
  });

  it("a type argument handed to a library's method", async () => {
    const { got, want } = await reached({ "Outcome.cs": `namespace League;\n${PLAIN}${GENERIC}`, "Hub.cs": `namespace League;
public class Match { }
public class Hub
{
    private readonly LeagueLine line;
    public void Ask()
    {
        line.Invoke<Outcome<Match>>("a"); //G
        line.Invoke<Outcome>("b"); //P
    }
}
` });
    expect(got).toEqual(want);
  });

  it("extension methods of each, the nearest receiver first", async () => {
    const { got, want } = await reached({ "Outcome.cs": `namespace League;\n${PLAIN}${GENERIC}`, "Extensions.cs": `namespace League;
public class Match { }
public static class OutcomeExtensions
{
    public static void Shout(this Outcome r) { } /*P*/
    public static void Whisper<T>(this Outcome<T> r) { } /*G*/
}
public class Fan
{
    public void Cheer(Outcome a, Outcome<Match> b)
    {
        a.Shout(); //P
        b.Shout(); //P
        b.Whisper(); //G
    }
}
` });
    expect(got).toEqual(want);
  });

  it("a member of the type argument, read through the generic one beside a twin of two", async () => {
    const { got, want } = await reached({ "Holder.cs": `namespace League;
public class Holder<TChild>
{
    protected TChild held;
    public TChild Value { get { return held; } }
}
public class Holder<TParent, TChild> : Holder<TChild>
{
}
public class Fixture
{
    public void KickOff() { } /*G*/
}
public class Match
{
    public Holder<Fixture> Fixture { get; set; }
}
public class Sheet
{
    public Sheet(Match match)
    {
        match.Fixture.Value.KickOff(); //G
    }
}
` });
    expect(got).toEqual(want);
  });

  it("an argument typed through the generic one picks the overload", async () => {
    const links = await linksOf({ "Draws.cs": `namespace League;
public class Match { public int Id; }
public interface ICupboard { void Clear(); }
public interface ICupboard<T> : ICupboard { T Get(string key); }
public class Seeds
{
    public string Pick(Match match) { return ""; }
    public string Pick(int club) { return ""; }
}
public class Kept { public int ClubId { get; set; } }
public class Draw
{
    private readonly Seeds seeds;
    private readonly ICupboard<Kept> cupboard;
    public string Pick(string hash)
    {
        var kept = cupboard.Get(hash);
        return seeds.Pick(kept.ClubId);
    }
}
` });
    const pick = links.filter((l) => l.callName === "seeds.Pick");
    expect(pick.map((l) => `${l.targetLine} ${l.confidence}`)).toEqual(["8 INFERRED"]);
  });

  it("a class without a twin is found from either spelling, and a class in parts by its name", async () => {
    const links = await linksOf({ "Kit.cs": `namespace League;
public class Whistle { public void Blow() { } }
public partial class Kit { public void Pack() { } }
public partial class Kit<T> { public void Fold() { } }
`, "KitOfT.cs": `namespace League;
public partial class Kit<T> { public void Seal() { this.Fold(); } }
public class Fan
{
    public void Go(Whistle a, Whistle<int> b, Kit c, Kit<int> d)
    {
        a.Blow();
        b.Blow();
        c.Pack();
        d.Fold();
    }
}
` });
    const target = (call: string): string[] => links.filter((l) => l.callName === call).map((l) => `${l.targetFile}:${l.targetLine}`);
    expect(["a.Blow", "b.Blow", "c.Pack", "d.Fold", "this.Fold"].map(target)).toEqual([["Kit.cs:2"], ["Kit.cs:2"], ["Kit.cs:3"], ["Kit.cs:4"], ["Kit.cs:4"]]);
  });

  it("both as subclasses: an abstract member reaches the override of each, and no lone sibling's", async () => {
    const drills = (sprints: string): string => `namespace League;
public abstract class Drill
{
    public abstract void Plan(); /*P*/
}
${sprints}
public class Trainer
{
    public void Go(Drill drill)
    {
        drill.Plan(); //P
    }
}
`;
    const three = await reached({ "Drills.cs": drills(`public class Sprint : Drill { public override void Plan() { } }
public class Sprint<T> : Drill { public override void Plan() { } }
public class Relay : Drill { public override void Plan() { } }`) });
    expect(three.got).toEqual(three.want);
    expect(three.links.filter((l) => l.strategy === "interface-fanout").map((l) => l.targetLine).sort()).toEqual([6, 7, 8]);
    // Only the plain one extends the abstract class: its override is the one there is.
    const lone = await linksOf({ "Drills.cs": drills(`public class Sprint<T> { public void Rest() { } }
public class Sprint : Drill { public override void Plan() { } }`) });
    expect(lone.filter((l) => l.callName === "drill.Plan").map((l) => `${l.targetSymbol}:${l.targetLine}`)).toEqual(["Sprint.Plan:7"]);
  });

  it("two abstract bases in two files, called on themselves and through a value", async () => {
    const base = (name: string): string => `namespace League;\npublic abstract class ${name}\n{\n    public abstract void Plan();\n    public void Run() { Plan(); }\n}\n`;
    const links = await linksOf({ "Drill.cs": base("Drill"), "DrillOfT.cs": base("Drill<T>"), "Use.cs": `namespace League;
public class Match { }
public class Sprint : Drill { public override void Plan() { } }
public class Relay : Drill<Match> { public override void Plan() { } }
public class Trainer
{
    public void Go(Drill plain, Drill<Match> typed) { plain.Plan(); typed.Plan(); }
}
` });
    const redirected = links.filter((l) => l.strategy === "interface-redirect").map((l) => `${l.sourceFile} ${l.callName} → ${l.targetSymbol}`);
    expect(redirected.sort()).toEqual(["Drill.cs Plan → Sprint.Plan", "DrillOfT.cs Plan → Relay.Plan", "Use.cs plain.Plan → Sprint.Plan", "Use.cs typed.Plan → Relay.Plan"]);
  });

  it("an alias of the class's own name, outside its namespace", async () => {
    const { got, want } = await reached({ "Outcome.cs": `namespace League;\n${PLAIN}${GENERIC}public class Match { }\n`, "Shop.cs": `using Outcome = League.Outcome<League.Match>;
namespace Shop
{
    public class Till
    {
        private readonly Outcome held;
        public Outcome Make() { return held; }
        public void Go(Outcome a)
        {
            a.Log(); //G
            held.Log(); //G
            var made = Make();
            made.Log(); //G
        }
    }
}
namespace League.Cup
{
    public class Desk
    {
        public void Go(Outcome a)
        {
            a.Log(); //P
        }
    }
}
`, "Plain.cs": `using Outcome = League.Outcome; //P
namespace Garage;
public class Bay
{
    public void Go(Outcome a)
    {
        a.Log(); //P
    }
}
` });
    expect(got).toEqual(want);
  });

  it("a value handed to a parameter typed by one interface of the caller's own namespace", async () => {
    const stores = (space: string, value: string): string => `namespace League.${space};
public class ${value} { }
public interface IStore { void Save(${value} v); }
public interface IStore<T> { void Save(T v); }
public class ClubStore : IStore<${value}> { public void Save(${value} v) { } }
public class SpareStore : IStore<${value}> { public void Save(${value} v) { } }
`;
    const links = await linksOf({ "North.cs": `${stores("North", "Club")}public class Porter
{
    public void Haul(IStore<Club> s) { s.Save(null); }
    public void Carry(IStore s) { s.Save(null); }
    public void Run()
    {
        ClubStore c = new ClubStore();
        Haul(c);
        Carry(null);
    }
}
`, "South.cs": stores("South", "Car") });
    const handed = links.filter((l) => l.sourceSymbol === "Porter.Run" && l.callName === "s.Save");
    expect(handed.map((l) => `${l.sourceLine} → ${l.targetFile} ${l.targetSymbol}`)).toEqual(["14 → North.cs ClubStore.Save"]);
  });

  it("a method each class declares keeps what it calls in its own class", async () => {
    const { got, want } = await reached({ "Outcome.cs": `namespace League;
public class Outcome
{
    public void Log() { } /*P*/
    public void Fail()
    {
        Log(); //P
    }
}
public class Outcome<T>
{
    public void Log() { } /*G*/
    public void Fail()
    {
        Log(); //G
    }
}
` });
    expect(got).toEqual(want);
  });

  it("an implementation whose namesake extends it: either body may answer the interface", async () => {
    const links = await linksOf({ "Holder.cs": `namespace League;
public interface IHolder { void Prepare(); void Clear(); }
public class Holder<T> : IHolder
{
    public virtual void Prepare() { }
    public void Clear() { }
}
public class Holder<TOwner, T> : Holder<T>
{
    public override void Prepare() { }
}
public class Bench
{
    public void Go(IHolder holder) { holder.Prepare(); holder.Clear(); }
}
` });
    const target = (call: string): string[] => links.filter((l) => l.callName === call).map((l) => `${l.targetSymbol}:${l.targetLine}`);
    expect(target("holder.Prepare")).toEqual(["IHolder.Prepare:2"]);
    // One body only: the call reaches it.
    expect(target("holder.Clear")).toEqual(["Holder.Clear:6"]);
    expect(links.filter((l) => l.strategy === "interface-fanout" && l.callName === "Prepare").map((l) => l.targetLine).sort()).toEqual([10, 5]);
  });

  it("extension receivers and registrations of twins in two files", async () => {
    const { got, want } = await reached({ "Outcome.cs": "namespace League;\npublic class Outcome { }\npublic interface IStore { void Save(); }\n", "OutcomeOfT.cs": "namespace League;\npublic class Outcome<T> : Outcome { }\npublic interface IStore<T> { void Save(); }\n", "Use.cs": `namespace League;
public class Match { }
public static class OutcomeExtensions
{
    public static void Shout(this Outcome r) { } /*P*/
    public static void Shout<T>(this Outcome<T> r) { } /*G*/
}
public class PlainStore : IStore { public void Save() { } }
public class SpareStore : IStore { public void Save() { } /*P*/ }
public class TypedStore<T> : IStore<T> { public void Save() { } }
public class CachedStore<T> : IStore<T> { public void Save() { } /*G*/ }
public class Startup
{
    public void Configure(IServiceCollection services)
    {
        services.AddScoped<IStore, SpareStore>();
        services.AddScoped(typeof(IStore<>), typeof(CachedStore<>));
    }
}
public class Fan
{
    private readonly IStore plain;
    private readonly IStore<Match> typed;
    public Fan(IStore a, IStore<Match> b) { plain = a; typed = b; }
    public void Cheer(Outcome a, Outcome<Match> b)
    {
        a.Shout(); //P
        b.Shout(); //G
        plain.Save(); //P
        typed.Save(); //G
    }
}
` });
    expect(got.map((g) => g.replace("~", ""))).toEqual(want);
  });

  it("a class meant as a whole is reached at its first constructor", async () => {
    const links = await linksOf({ "Outcome.cs": `namespace League;
public class Outcome { public Outcome() { } public Outcome(bool won) { } }
public class Outcome<T>
{
    public Outcome(T value) { }
    public Outcome(string reason) { }
}
public class Match { }
`, "Hub.cs": `namespace League;
public class Hub
{
    public void Ask(LeagueLine line) { line.Invoke<Outcome<Match>>("a"); }
    public void Build(LeagueLine line) { var built = new Outcome<Match>(line.Next()); }
}
` });
    const to = (caller: string) => links.filter((l) => l.sourceSymbol === caller && l.targetSymbol.startsWith("Outcome")).map((l) => l.targetLine);
    expect({ ask: to("Hub.Ask"), build: to("Hub.Build") }).toEqual({ ask: [5], build: [5] });
  });

  it("a function a constructor keeps is run by the class that was constructed", async () => {
    const links = await linksOf({ "Signal.cs": `namespace League;
public class Signal
{
    private readonly Func<Task> _run;
    public Signal(Func<Task> run) { _run = run; }
    public void Execute()
    {
        _run.Invoke();
    }
}
public class Signal<T>
{
    private readonly Func<T, Task> _run;
    public Signal(Func<T, Task> run) { _run = run; }
    public void Execute(T value)
    {
        _run.Invoke(value);
    }
}
`, "Hub.cs": `namespace League;
public class Match { }
public class Hub
{
    public Signal Open { get; }
    public Signal<Match> Replay { get; }
    public Hub()
    {
        Open = new Signal(OpenGates);
        Replay = new Signal<Match>(ShowReplay);
    }
    private async Task OpenGates() { }
    private async Task ShowReplay(Match match) { }
}
` });
    const run = links.filter((l) => l.strategy === "value-flow").map((l) => `${l.sourceLine} -> ${l.targetSymbol}`).sort();
    expect(run).toEqual(["17 -> Hub.ShowReplay", "8 -> Hub.OpenGates"]);
  });
});
