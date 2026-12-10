import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";

/**
 * A project `impl` of a library type (`impl Badge for String`) adds members to that type's values, never to an
 * `Option` or `Result` wrapping one (`Option<String>`'s `as_ref()` is the wrapper's own method), and never to a path's last
 * name that only shares a field's name (`garages::owner`). A library trait's impl for a library type
 * (`impl PartialEq<Car> for i32`) adds nothing either: the type has the trait's own impls beside it. A trait's methods
 * need the trait in scope: a file that neither imports it nor globs its module calls the type's own method. (real-repo FP)
 */
const FILES: Record<string, string> = {
  "Cargo.toml": `[package]
name = "league"
version = "0.1.0"
edition = "2021"
`,
  "src/lib.rs": `pub mod badge;
pub mod car;
pub mod garage;
pub mod pitch;
pub mod stand;
`,
  "src/car.rs": `pub struct Car {
    pub id: i32,
}

impl PartialEq<Car> for i32 {
    fn eq(&self, other: &Car) -> bool {
        *self == other.id
    }
}

pub fn same(a: i32, b: i32) -> bool {
    a.eq(&b)
}
`,
  "src/badge.rs": `pub trait Badge {
    fn as_ref(&self) -> &str;
    fn crest(&self) -> String;
}

impl Badge for String {
    fn as_ref(&self) -> &str {
        self.as_str()
    }

    fn crest(&self) -> String {
        format!("[{}]", self)
    }
}
`,
  "src/garage.rs": `use crate::badge::Badge;

pub struct Garage {
    pub nickname: Option<String>,
    pub owner: String,
}

impl Garage {
    pub fn label(&self) -> String {
        let nick = self.nickname.as_ref();
        let crest = self.owner.crest();
        format!("{:?} {}", nick, crest)
    }

    pub fn column(&self) -> String {
        garages::owner.crest()
    }
}
`,
  "src/pitch.rs": `pub fn banner(owner: String) -> String {
    owner.crest()
}
`,
  "src/stand.rs": `use crate::badge::*;

pub fn banner(owner: String) -> String {
    owner.crest()
}
`,
};

describe("Rust members of a library type's project impl", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-rust-library-impl-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
      await writeFile(join(dir, "repo", rel), text);
    }
    await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 180_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const linksOf = (symbol: string, callName: string) =>
    summary.symbolLinks
      .filter((l) => l.sourceSymbol === symbol && l.callName === callName)
      .map((l) => `${l.targetFile}:${l.targetLine} ${l.targetSymbol} ${l.confidence}`);

  it("never reaches the wrapped type's impl through an Option field", () => {
    expect(linksOf("Garage.label", "nickname.as_ref")).toEqual([]);
  });

  it("never types a path's last name by the caller's field of that name", () => {
    expect(linksOf("Garage.column", "owner.crest")).toEqual([]);
  });

  it("never reaches a library trait's impl from any value of the library type", () => {
    expect(linksOf("same", "a.eq")).toEqual([]);
  });

  it("never reaches the impl where the trait is not in scope", () => {
    expect(summary.symbolLinks.filter((l) => l.sourceFile === "src/pitch.rs" && l.callName === "owner.crest")).toEqual([]);
  });

  it("reaches the impl through a glob import of the trait's module", () => {
    expect(summary.symbolLinks.filter((l) => l.sourceFile === "src/stand.rs" && l.callName === "owner.crest").map((l) => `${l.targetFile}:${l.targetLine} ${l.targetSymbol}`)).toEqual(["src/badge.rs:11 String.crest"]);
  });

  it("reaches the impl from a field of the type itself", () => {
    expect(linksOf("Garage.label", "owner.crest")).toEqual(["src/badge.rs:11 String.crest INFERRED"]);
  });
});
