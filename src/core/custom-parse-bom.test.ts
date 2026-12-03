/** A form saved with a UTF-8 byte-order mark reads as the same form as one saved without. */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "./file-analyzer.js";

const FORM = [
  "object ClubForm: TClubForm",
  "  Left = 0",
  "  Caption = 'Club'",
  "  object SaveButton: TButton",
  "    Caption = 'Save'",
  "    OnClick = SaveButtonClick",
  "  end",
  "  object ClubQuery: TQuery",
  "  end",
  "end",
  "",
].join("\r\n");

async function read(bytes: Buffer, name: string) {
  const root = await mkdtemp(join(tmpdir(), "bom-"));
  const out = await mkdtemp(join(tmpdir(), "bom-out-"));
  await writeFile(join(root, name), bytes);
  const result = await analyzeFile({
    file: { absolutePath: join(root, name), relativePath: name, language: "dfm" },
    frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false },
    verbose: false, projectRoot: root, tsconfigAliases: new Map(),
  } as never);
  return result!.analysis;
}

describe("a custom-parsed form with a byte-order mark", () => {
  for (const name of ["ClubUnit.dfm", "ClubUnit.lfm", "ClubUnit.fmx"]) {
    it(`${name} gives the same analysis as without the mark`, async () => {
      const plain = await read(Buffer.from(FORM, "utf8"), name);
      const marked = await read(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(FORM, "utf8")]), name);
      expect(JSON.stringify(marked)).toBe(JSON.stringify(plain));
      expect(plain.screens?.[0]?.name).toBe("ClubForm");
    });
  }
});
