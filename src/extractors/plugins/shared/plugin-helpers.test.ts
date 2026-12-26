import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { tempTree } from "../../../core/files-testkit.js";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "scripts", "check-plugin-helpers.mjs");

const HELPER = `
function lastSegment(path: string, separator: string): string {
  const parts = path.split(separator).filter((part) => part.length > 0);
  return parts.length > 0 ? parts[parts.length - 1]! : "";
}
`;

const plugins = (files: Record<string, string>): string => tempTree("plugin-helpers-", files);

describe("check-plugin-helpers", () => {
  // It reads every plugin folder: seconds on a loaded machine.
  it("passes on the plugin folders as they are", () => {
    expect(execFileSync("node", [script], { encoding: "utf8" })).toContain("no identical body");
  }, 60_000);

  it("fails on one helper body declared in two plugin folders, whatever it is named", () => {
    const dir = plugins({ "club/index.ts": HELPER, "player/index.ts": HELPER.replace("lastSegment", "tail") });
    const run = spawnSync("node", [script, dir, join(dir, "none.json")], { encoding: "utf8" });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("club/index.ts  lastSegment");
    expect(run.stderr).toContain("player/index.ts  tail");
  });

  it("accepts the body when the allow-list gives a reason for it, and ignores two copies in one folder", () => {
    const dir = plugins({ "club/index.ts": HELPER, "player/index.ts": HELPER });
    const first = spawnSync("node", [script, dir, join(dir, "none.json")], { encoding: "utf8" });
    const hash = /^ {2}([0-9a-f]{12})$/m.exec(first.stderr)![1]!;
    writeFileSync(join(dir, "allow.json"), JSON.stringify({ [hash]: "left on purpose" }));
    expect(spawnSync("node", [script, dir, join(dir, "allow.json")], { encoding: "utf8" }).status).toBe(0);
    writeFileSync(join(dir, "allow.json"), JSON.stringify({ [hash]: "" }));
    expect(spawnSync("node", [script, dir, join(dir, "allow.json")], { encoding: "utf8" }).status).toBe(1);
    const same = plugins({ "club/a.ts": HELPER, "club/b.ts": HELPER });
    expect(spawnSync("node", [script, same, join(same, "none.json")], { encoding: "utf8" }).status).toBe(0);
  });

  it("names an entry that matches no duplicate any more, with its reason", () => {
    const dir = plugins({ "club/index.ts": HELPER, "allow.json": JSON.stringify({ "0123456789ab": "left on purpose" }) });
    const run = spawnSync("node", [script, dir, join(dir, "allow.json")], { encoding: "utf8" });
    expect(run.status).toBe(0);
    expect(run.stderr).toContain("0123456789ab matches no duplicate any more (left on purpose)");
  });

  const wrapper = (name: string) => `export function ${name}(text: string): string[] {\n  return splitTopLevel(text, { escapes: "'", dropBlank: true, trim: true, quotes: "'" });\n}\n`;
  const nested = (name: string) => `function ${name}(x: number, items: number[]): number {\n  const doubled = items.map((i) => i * 2);\n  let total = x;\n  for (const d of doubled) total += d;\n  if (total > 10) { return finish(total) }\n}\n`;
  const alternative = (name: string) => `function ${name}(text: string, other: string): string[] {\n  return splitTopLevel(text, { trim: true, dropBlank: true, quotes: "'" }) || tidy(other);\n}\n`;
  it("exempts a one-line wrapper of a shared function but not a larger body ending in a return, nor an alternative", () => {
    const run = (make: (n: string) => string) => {
      const dir = plugins({ "club/index.ts": make("a"), "player/index.ts": make("b") });
      return spawnSync("node", [script, dir, join(dir, "none.json")], { encoding: "utf8" }).status;
    };
    expect(run(wrapper)).toBe(0);
    expect(run(nested)).toBe(1);
    expect(run(alternative)).toBe(1);
  });

  describe("in Rust", () => {
    const TOML = '[workspace]\nmembers = ["league", "club", "match"]\n\n[workspace.metadata.languages]\ngo = ["club"]\n"java-kotlin" = ["match", "league/src/java.rs"]\n';
    const last = (name: string) => `    /// The last part.
    fn ${name}(path: &str) -> &str {
        // Where the parts end.
        let from = path.rfind("::").map_or(0, |i| i + 2);
        if from < path.len() { &path[from..] } else { path }
    }
`;
    const run = (files: Record<string, string>, allow: Record<string, string> = {}) => {
      const dir = plugins({ "native/Cargo.toml": TOML, "plugins/club/index.ts": HELPER, "allow.json": JSON.stringify(allow), ...files });
      return spawnSync("node", [script, join(dir, "plugins"), join(dir, "allow.json"), join(dir, "native")], { encoding: "utf8" });
    };

    it("fails on a function of two languages, or of a language and a core crate, in whatever block it stands", () => {
      const two = run({ "native/club/src/lib.rs": last("tail"), "native/match/src/lib.rs": `impl Match {\n${last("last_part")}}` });
      expect(two.status).toBe(1);
      expect(two.stderr).toContain("native/club/src/lib.rs  tail");
      expect(two.stderr).toContain("native/match/src/lib.rs  last_part");
      expect(run({ "native/club/src/lib.rs": last("tail"), "native/league/src/names.rs": last("tail") }).status).toBe(1);
      // One file of a core crate is a language's.
      expect(run({ "native/club/src/lib.rs": last("tail"), "native/league/src/java.rs": last("tail") }).stderr).toContain("native/league/src/java.rs");
      const hash = /^ {2}([0-9a-f]{12})$/m.exec(two.stderr)![1]!;
      expect(run({ "native/club/src/lib.rs": last("tail"), "native/match/src/lib.rs": last("tail") }, { [hash]: "left on purpose" }).status).toBe(0);
    });

    it("fails on a copy whose signature or line breaks are written another way", () => {
      const spelled = (signature: string, commas = false) => `impl Match {\nfn ${signature} {\n    let goals = club.goals(season, league${commas ? "," : ""});\n    goals.iter().filter(|goal| goal.minute > 45).count()\n}\n}\n`;
      for (const other of [spelled("goals(club: Club<'_>, season: u8)"), spelled("goals<'a>(club: &'a Club<'a>, season: u8)"), spelled("goals(&self, club: Club, season: u8)"), spelled("goals(club: Club, season: u8)", true)]) {
        expect(run({ "native/club/src/lib.rs": spelled("goals(club: Club, season: u8)"), "native/match/src/lib.rs": other }).status, other).toBe(1);
      }
    });

    it("fails on a copy that is one call with statements in it, or a value that is built", () => {
      for (const body of [
        "CLUBS.with(|clubs| {\n        let mut clubs = clubs.borrow_mut();\n        clubs.clear();\n        clubs.extend(season.clubs());\n        clubs.len()\n    })",
        "Ok(match season.clubs().first() {\n        Some(club) => club.goals() + season.goals(),\n        None => season.goals() * 2,\n    })",
        "Some(Club { goals: season.goals() + 1, minutes: season.minutes() * 90, name: season.name().to_string() })",
        "return Goals::Counted(season.goals() + 1, season.minutes() * 90, season.name().to_string());",
      ]) {
        const source = `fn count(season: &Season) -> usize {\n    ${body}\n}\n`;
        expect(run({ "native/club/src/lib.rs": source, "native/match/src/lib.rs": source }).status, body).toBe(1);
      }
    });

    it("passes a short answer behind a long signature, as two languages give for one trait", () => {
      const source = "impl Rules for Match {\n    fn injury_of(&self, player: &Player, season: &Season, league: &League, training: &[Training]) -> Option<Injury> {\n        None\n    }\n}\n";
      expect(run({ "native/club/src/lib.rs": source, "native/match/src/lib.rs": source }).status).toBe(0);
    });

    it("passes copies in one language, in two core crates, in tests, and a call of a shared function", () => {
      const call = "fn tail(path: &str) -> Vec<&str> {\n    league::names::split_parts(path, Options { trim: true, blanks: false, quotes: true })\n}\n";
      for (const [a, b, body] of [
        ["match/src/lib.rs", "league/src/java.rs", last("tail")],
        ["league/src/lib.rs", "referee/src/lib.rs", last("tail")],
        ["club/src/tests.rs", "match/src/tests.rs", last("tail")],
        ["club/src/lib.rs", "match/src/lib.rs", `#[cfg(test)]\nmod tests {\n${last("tail")}}`],
        ["club/src/lib.rs", "match/src/lib.rs", call],
      ] as const) {
        expect(run({ [`native/${a}`]: body, [`native/${b}`]: body }).stderr, `${a} ${b}`).toBe("");
      }
    });
  });
});
