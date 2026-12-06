import { describe, it, expect, afterAll } from "vitest";
import { scanFiles } from "./scan-testkit.js";

/**
 * A class that implements one generic interface for several type arguments declares the member once for each. The
 * interface's own method fans out to every one of them, not to the first it finds.
 */
type L = { sourceFile: string; sourceSymbol: string; targetFile: string; targetSymbol: string; targetLine: number; strategy?: string };

describe("interface fan-out over several instantiations of one generic interface", () => {
  const done: Array<() => Promise<void>> = [];
  afterAll(async () => {
    for (const d of done) await d();
  });

  it("Rust: the trait method reaches the impl for each argument", async () => {
    const scan = await scanFiles({
      "main.rs": [
        "struct Pitch; struct Ball; struct Club; struct Garage;",
        "trait Scout<T> { fn watch(&self); }",
        "impl Scout<Pitch> for Club { fn watch(&self) { pitch_side(); } }",
        "impl Scout<Ball> for Club { fn watch(&self) { ball_side(); } }",
        "impl Scout<Ball> for Garage { fn watch(&self) { ball_side(); } }",
        "fn pitch_side() {}",
        "fn ball_side() {}",
        "",
      ].join("\n"),
    });
    done.push(scan.done);
    const fan = ((scan.summary.symbolLinks ?? []) as unknown as L[]).filter((l) => l.strategy === "interface-fanout" && l.sourceSymbol === "Scout.watch");
    expect(fan.map((l) => l.targetLine).sort()).toEqual([3, 4, 5]);
  }, 120_000);

  it("C#: the interface method reaches each explicit implementation, and a single one still links once", async () => {
    const scan = await scanFiles({
      "Repo.cs": [
        "namespace League {",
        "  public class Club { }",
        "  public class Player { }",
        "  public interface IRepo<T> { void Save(); }",
        "  public interface IPlain { void Flush(); }",
        "  public class Both : IRepo<Club>, IRepo<Player> {",
        "    void IRepo<Club>.Save() { }",
        "    void IRepo<Player>.Save() { }",
        "  }",
        "  public class One : IPlain {",
        "    void IPlain.Flush() { }",
        "  }",
        "}",
        "",
      ].join("\n"),
    });
    done.push(scan.done);
    const fan = ((scan.summary.symbolLinks ?? []) as unknown as L[]).filter((l) => l.strategy === "interface-fanout");
    expect(fan.filter((l) => l.sourceSymbol === "IRepo.Save").map((l) => l.targetLine).sort()).toEqual([7, 8]);
    expect(fan.filter((l) => l.sourceSymbol === "IPlain.Flush").map((l) => l.targetLine)).toEqual([11]);
  }, 120_000);

  it("C#: overloads share one symbol on each side, so the interface method reaches both explicit members", async () => {
    const scan = await scanFiles({
      "Repo.cs": [
        "namespace League {",
        "  public class Club { }",
        "  public class Player { }",
        "  public interface IRepo { void Save(Club c); void Save(Player p); }",
        "  public class Both : IRepo {",
        "    void IRepo.Save(Club c) { }",
        "    void IRepo.Save(Player p) { }",
        "  }",
        "}",
        "",
      ].join("\n"),
    });
    done.push(scan.done);
    const fan = ((scan.summary.symbolLinks ?? []) as unknown as L[]).filter((l) => l.strategy === "interface-fanout");
    expect([...new Set(fan.map((l) => l.targetLine))].sort()).toEqual([6, 7]);
  }, 120_000);
});
