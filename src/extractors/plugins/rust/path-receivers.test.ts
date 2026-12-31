import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";
import { ownerBefore } from "./path-receivers.js";

describe("the value a name is read from", () => {
  const owner = (code: string) => ownerBefore(code, code.lastIndexOf("kit"));
  it("is the path before it", () => {
    expect([owner("wash(kit"), owner("0..kit"), owner("kit")]).toEqual(["", "", ""]);
    expect(owner("return self\n    .club . kit")).toBe("self.club");
  });
  it("is unknown behind a call, an index or a type", () => {
    expect([owner("clubs[0].kit"), owner("load().await.kit"), owner("Club::X.kit")]).toEqual([null, null, null]);
  });
});

/** A field, and a parameter or a local that has its name and another type (real-repo FP). */
const FILES: Record<string, string> = {
  "Cargo.toml": '[package]\nname = "league"\nversion = "0.1.0"\n',
  "src/kit.rs": `pub struct Kit;
impl Kit {
    pub fn wash(&self) {}
    pub fn get(&self) {}
}
pub struct Shirt;
impl Shirt {
    pub fn wash(&self) {}
    pub fn get(&self) {}
}
`,
  "src/club.rs": `use crate::kit::{Kit, Shirt};

pub struct Club { pub kit: Kit, pub spare: Option<Kit> }

impl Club {
    fn field(&self, kit: &Shirt) {
        self.kit.wash();
        self.kit.get();
    }
    fn field_then_param(&self, kit: &Shirt) {
        self.kit.wash();
        kit.wash();
    }
    fn param_then_field(&self, kit: &Shirt) { kit.get(); self.kit.get(); }
    fn local(&self) {
        let kit = Shirt;
        self
            .kit
            .wash();
    }
    fn field_of_unknown(&self, kit: &Shirt) {
        scouted().kit.wash();
    }
    fn hidden(&self) {
        let spare = scouted();
        spare.unwrap().wash();
    }
    fn behind_a_url(&self) {
        let a = 1; kick("https://league.example/kits", self.spare.unwrap().wash()); }
    fn chain(&self, spare: Option<Shirt>) {
        self.spare.unwrap().wash();
    }
    fn in_a_comment(&self, kit: &Shirt) {
        /* self.kit.get(); */
        kit.get();
        kit.wash(); /* once
        self.kit.wash() */
    }
    fn in_a_text(&self, kit: &Shirt) {
        let help = r#"{"expr": "self.kit.get()"}"#;
        kit.get();
        let more = "how to:
            self.kit.wash()
        ";
        kit.wash();
    }
    fn behind_a_comment(&self, kit: &Shirt) {
        kick("https://league.example/kits"); kit.wash(); self /* own */ .kit.wash();
    }
}

fn of_another(clubs: Vec<Club>, kit: &Shirt) {
    for club in clubs.iter() {
        club.kit.wash();
    }
}

async fn signed() -> Result<Club, String> { Err(String::new()) }
async fn awaited(kit: &Shirt) {
    let club = signed().await?;
    club.kit.wash();
}
`,
};

FILES["src/dressing.rs"] = `use crate::club::Club;
use crate::kit::{Kit, Shirt};

impl Club {
    fn stored(&mut self, spare: Option<Kit>) {
        self.spare = spare;
        self.spare.as_ref().unwrap().wash();
    }
    fn stored_later(&mut self, spare: Option<Shirt>, drawer: Option<Kit>) {
        self.spare = drawer;
        self.spare.as_ref().unwrap().wash();
    }
    fn stored_changed(&mut self, spare: Option<Shirt>) {
        let spare = pressed(spare);
        self.spare = spare;
        self.spare.as_ref().unwrap().wash();
    }
    fn stored_elsewhere(&mut self, other: &mut Club, spare: Option<Shirt>) {
        other.spare = spare;
        self.spare.as_ref().unwrap().wash();
    }
}
`;

describe("Rust calls on a field that shares its name with a parameter or a local", () => {
  let dir = "";
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-rs-paths-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
      await writeFile(join(dir, "repo", rel), text);
    }
    await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const targets = (from: string) =>
    summary.symbolLinks.filter((l) => l.sourceSymbol.split(".").pop() === from && /wash|get/.test(l.callName)).map((l) => l.targetSymbol).sort();

  it("reach the field's type", () => {
    expect(targets("field")).toEqual(["Kit.get", "Kit.wash"]);
    expect(targets("local")).toEqual(["Kit.wash"]);
    expect(targets("of_another")).toEqual(["Kit.wash"]);
    expect(targets("awaited")).toEqual(["Kit.wash"]);
  });

  it("stand beside the calls on the parameter itself", () => {
    expect(targets("field_then_param")).toEqual(["Kit.wash", "Shirt.wash"]);
    expect(targets("param_then_field")).toEqual(["Kit.get", "Shirt.get"]);
  });

  it("have the type of the parameter that a method of another file puts into the field", () => {
    expect(targets("stored")).toEqual(["Kit.wash"]);
    expect(targets("stored_later")).toEqual([]);
    expect(targets("stored_changed")).toEqual([]);
    expect(targets("stored_elsewhere")).toEqual([]);
  });

  it("are none in a comment or a string", () => {
    expect(targets("in_a_comment")).toEqual(["Shirt.get", "Shirt.wash"]);
    expect(targets("in_a_text")).toEqual(["Shirt.get", "Shirt.wash"]);
    expect(targets("behind_a_comment")).toEqual(["Kit.wash", "Shirt.wash"]);
  });

  it("have no type where the value they are read from has none", () => {
    expect(targets("field_of_unknown")).toEqual([]);
  });

  it("type a chain by the name that begins it", () => {
    expect(targets("hidden")).toEqual([]);
    expect(targets("chain")).toEqual(["Kit.wash"]);
    expect(targets("behind_a_url")).toEqual(["Kit.wash"]);
  });
});
