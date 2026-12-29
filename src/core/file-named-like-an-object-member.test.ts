import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { analyze } from "./analyzer.js";

const roots: string[] = [];
afterAll(() => Promise.all(roots.map((root) => rm(root, { recursive: true, force: true }))));

/** The project, with `name` written wherever a file or a text of it says `NAME`. */
async function summaryOf(files: Record<string, string>, name: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "object-member-"));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    const file = join(root, "src", path.replaceAll("NAME", name));
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text.replaceAll("NAME", name));
  }
  await analyze({ projectRoot: join(root, "src"), outputDir: join(root, "out"), stableOutput: true, gitHistory: false, lsp: false });
  return (await readFile(join(root, "out", "project-summary.json"), "utf8")).replaceAll(root, "");
}

/** Keys in one order, texts where `name` stands as a word of its own with `NAME` for it, and no slug: it writes the name in its own way. */
const told = (summary: string, name: string): unknown => {
  const plain = (value: unknown): unknown => {
    if (typeof value === "string") return value.replaceAll(new RegExp(`(?<![\\w.])${name}(?!\\w)`, "g"), "NAME");
    if (Array.isArray(value)) return value.map(plain);
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "slug").map(([key, held]) => [plain(key) as string, plain(held)]).sort(([a], [b]) => (a! < b! ? -1 : 1)));
  };
  return plain(JSON.parse(summary));
};

const KICK = "#!/usr/bin/env python3\nimport sys\n\ndef kick():\n    return pass_ball()\n\ndef pass_ball():\n    return kick()\n";

/** The names of the other files stand before and after every name that is tried, so the files keep their order. */
const PROJECTS: Record<string, Record<string, string>> = {
  "a script that no file loads and that loads none": {
    NAME: KICK,
    "Club.py": "def goal():\n    return 1\n",
    "zone.py": "from Club import goal\n\ndef main():\n    return goal()\n\nmain()\n",
  },
  "a script that another one loads": {
    NAME: "#!/bin/bash\nkick() {\n  echo kick\n}\n",
    "Club.sh": "#!/bin/bash\nsource ./NAME\nsource ./zone.sh\nkick\n",
    "zone.sh": "#!/bin/bash\npass_ball() {\n  echo pass\n}\n",
  },
  "a script that runs another file": {
    NAME: "#!/bin/bash\nsource ./Club.sh\npython3 zone.py\ngoal\n",
    "Club.sh": "#!/bin/bash\ngoal() {\n  echo goal\n}\n",
    "zone.py": "def main():\n    return 1\n\nmain()\n",
  },
};

describe("a file named like a member that every object has", () => {
  describe.each(Object.keys(PROJECTS))("%s", (project) => {
    it.each(["constructor", "toString", "hasOwnProperty"])("%s is analyzed as any other name", async (name) => {
      const [plain, tried] = await Promise.all(["kickoff", name].map(async (each) => told(await summaryOf(PROJECTS[project]!, each), each)));
      expect(tried).toEqual(plain);
    });

    // As a key of a plain object this one sets the prototype, so a table loses its row for the file; the analysis still ends.
    it("__proto__ does not end the analysis", async () => {
      const { files } = JSON.parse(await summaryOf(PROJECTS[project]!, "__proto__")) as { files: Array<string | { path: string }> };
      expect(files.map((file) => (typeof file === "string" ? file : file.path))).toContain("__proto__");
    });
  });
});
