import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { tempTree } from "./files-testkit.js";

interface Crate {
  /** The files beside its manifest. */
  files?: Record<string, string>;
  /** The crates it needs, each with the kind of the need: `null` is one that is linked. */
  needs?: Record<string, null | "dev" | "build">;
  macro?: boolean;
  /** A crate of the workspace itself. */
  own?: boolean;
  /** Its name, where two versions of it are linked and the key is another. */
  name?: string;
  version?: string;
  /** The folders of C sources it compiles, seen from its own. */
  cSources?: string[];
  /** From a folder of the machine, as a `[patch]` can say. */
  local?: boolean;
}
const script = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "check-licences.mjs");
const { licenceProblems, writeLicences } = (await import(/* @vite-ignore */ script)) as {
  licenceProblems: (metadata: unknown, folder: string, modules: string) => string[];
  writeLicences: (metadata: unknown, folder: string, modules: string) => void;
};

/** A folder with the sources of `crates` and the texts that are kept of them, and what `cargo metadata` would say. */
function setUp(crates: Record<string, Crate>, kept: Record<string, string> = {}) {
  const files: Record<string, string> = { "modules/web-tree-sitter/LICENSE": "text of the npm package" };
  for (const [name, text] of Object.entries(kept)) files[`kept/${name}`] = text;
  for (const [name, crate] of Object.entries(crates)) for (const [file, text] of Object.entries({ "Cargo.toml": "", ...crate.files })) files[`sources/${name}/${file}`] = text;
  const dir = tempTree("licences-", files);
  mkdirSync(join(dir, "kept"), { recursive: true });
  const metadata = {
    packages: Object.entries(crates).map(([id, { macro, own, name = id, version = "1.0.0", local, cSources }]) => ({ id, name, version, metadata: cSources ? { "c-sources": cSources } : null, manifest_path: join(dir, "sources", id, "Cargo.toml"), source: own || local ? null : "registry", targets: [{ kind: [macro ? "proc-macro" : "lib"] }] })),
    resolve: { nodes: Object.entries(crates).map(([id, { needs = {} }]) => ({ id, deps: Object.entries(needs).map(([pkg, kind]) => ({ pkg, dep_kinds: [{ kind }] })) })) },
    workspace_members: Object.keys(crates).filter((name) => crates[name].own),
  };
  return { given: [metadata, join(dir, "kept"), join(dir, "modules")] as const, kept: join(dir, "kept") };
}
const problems = (crates: Record<string, Crate>, kept?: Record<string, string>) => licenceProblems(...setUp(crates, kept).given);

describe("check-licences", () => {
  it("wants the text of each crate that is linked, through others too", () => {
    const crates: Record<string, Crate> = {
      league: { own: true, needs: { club: null } },
      club: { files: { "LICENSE-MIT": "club" }, needs: { player: null } },
      player: { files: { COPYING: "player", "src/tables/LICENSE-UNICODE": "tables" } },
    };
    expect(problems(crates)).toEqual(["club.LICENSE-MIT is missing, and club is linked", "player.COPYING is missing, and player is linked", "player.src__tables__LICENSE-UNICODE is missing, and player is linked"]);
    expect(problems(crates, { "club.LICENSE-MIT": "club", "player.COPYING": "player", "player.src__tables__LICENSE-UNICODE": "tables" })).toEqual([]);
  });

  it("wants none for what only a test, a build script or a macro needs", () => {
    expect(problems({ league: { own: true, needs: { referee: "dev", kickoff: "build", whistle: null } }, referee: {}, kickoff: {}, whistle: { macro: true, needs: { pitch: null } }, pitch: {} })).toEqual([]);
  });

  it("wants none for what a crate of the workspace links that only build scripts need", () => {
    const crates: Record<string, Crate> = { league: { own: true, needs: { groundwork: "build" } }, groundwork: { own: true, needs: { roller: null } }, roller: { files: { LICENSE: "roller" } } };
    expect(problems(crates)).toEqual([]);
    expect(problems({ ...crates, stadium: { own: true, needs: { groundwork: null } } })).toEqual(["roller.LICENSE is missing, and roller is linked"]);
  });

  it("wants the text of an npm package whose C sources a crate compiles", () => {
    const crates: Record<string, Crate> = { league: { own: true, cSources: ["../../modules/node_modules/kick-grammar/src"] } };
    expect(problems(crates)).toEqual(["kick-grammar.LICENSE is missing, and kick-grammar is linked"]);
    expect(problems(crates, { "kick-grammar.LICENSE": "2026" })).toEqual([]);
  });

  it("wants that text too where the C sources are our copy of the package", () => {
    const crates: Record<string, Crate> = { league: { own: true, cSources: ["../../grammars/kick-grammar/src"] } };
    expect(problems(crates)).toEqual(["kick-grammar.LICENSE is missing, and kick-grammar is linked"]);
    expect(problems(crates, { "kick-grammar.LICENSE": "2026" })).toEqual([]);
  });

  it("wants one for a crate that a test and the module both need", () => {
    expect(problems({ league: { own: true, needs: { referee: "dev", club: null } }, club: { files: { LICENSE: "club" }, needs: { referee: null } }, referee: { files: { LICENSE: "referee" } } }, { "club.LICENSE": "club" })).toEqual(["referee.LICENSE is missing, and referee is linked"]);
  });

  it("finds a text that differs and one that belongs to no linked crate, whatever its line ends", () => {
    const crates: Record<string, Crate> = { league: { own: true, needs: { club: null, player: null } }, club: { files: { LICENSE: "2026\r\nclub" } }, player: { files: { LICENSE: "2026" } } };
    expect(problems(crates, { "club.LICENSE": "2026\nclub", "player.LICENSE": "2020", "referee.LICENSE": "2026" })).toEqual(["player.LICENSE is not the text that player ships", "referee.LICENSE belongs to no linked crate"]);
  });

  it("keeps both texts of a crate that is linked in two versions", () => {
    const crates: Record<string, Crate> = { league: { own: true, needs: { club: null, "old club": null } }, club: { version: "2.1.0", files: { LICENSE: "2026" } }, "old club": { name: "club", version: "1.4.0", files: { LICENSE: "2020" } } };
    const { given, kept } = setUp(crates, { "club.LICENSE": "2026" });
    expect(licenceProblems(...given)).toEqual(["club-2.1.0.LICENSE is missing, and club-2.1.0 is linked", "club-1.4.0.LICENSE is missing, and club-1.4.0 is linked", "club.LICENSE belongs to no linked crate"]);
    writeLicences(...given);
    expect(readdirSync(kept).sort()).toEqual(["club-1.4.0.LICENSE", "club-2.1.0.LICENSE"]);
    expect(licenceProblems(...given)).toEqual([]);
  });

  it("wants the text of a crate that comes from a folder outside the workspace, and none of a source file", () => {
    const crates: Record<string, Crate> = { league: { own: true, needs: { club: null } }, club: { local: true, files: { LICENSE: "club", "src/license.rs": "", "src/notice/mod.rs": "" } } };
    expect(problems(crates)).toEqual(["club.LICENSE is missing, and club is linked"]);
  });

  it("names a crate that ships no text and that no npm package answers for", () => {
    const crates: Record<string, Crate> = { league: { own: true, needs: { club: null, "tree-sitter": null } }, club: { files: { "src/tables/LICENSE": "tables" } }, "tree-sitter": {} };
    const found = problems(crates, { "club.src__tables__LICENSE": "tables" });
    expect(found).toHaveLength(2);
    expect(found[0]).toContain("club is linked and ships no licence text");
    expect(found[1]).toBe("tree-sitter.LICENSE is missing, and tree-sitter is linked");
  });

  it("writes the texts and removes the others", () => {
    const { given, kept } = setUp({ league: { own: true, needs: { club: null, "tree-sitter": null } }, club: { files: { LICENSE: "club\r\n" } }, "tree-sitter": {} }, { "club.LICENSE": "old", "referee.LICENSE": "gone" });
    writeLicences(...given);
    expect(Object.fromEntries(readdirSync(kept).map((name) => [name, readFileSync(join(kept, name), "utf8")]))).toEqual({ "club.LICENSE": "club\n", "tree-sitter.LICENSE": "text of the npm package" });
    expect(licenceProblems(...given)).toEqual([]);
  });
});
