/** What a file comes to whose reader in Rust traps, says an error, refuses it or hands it on, is another version's or is not there. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { analyzeWorkingFiles } from "./changed-symbols.js";
import { engineCheck, takeEngineDifferences } from "./engine-switch.js";
import { pluginFor } from "../extractors/registry.js";
import type { PreprocessOutcome } from "../types/language-plugin.js";
import { readByPatterns, readerFile } from "./file-reader-testkit.js";

/** A module that finds nothing in any file. `read` says its error, or its answer with a status of its own. */
const pit = vi.hoisted(() => ({ there: true, version: 8, pages: 2, said: "", opened: 0, read: (_text: string, _language: number): string | [number, string] => "" }));
vi.mock("./native-module.js", async (original) => {
  const real = await original<typeof import("./native-module.js")>();
  const nativeInstance = (name: string) => {
    pit.opened++;
    const memory = new WebAssembly.Memory({ initial: pit.pages });
    let length = 0;
    const answer = (text: string): number => ((length = new TextEncoder().encodeInto(text, new Uint8Array(memory.buffer, 65536)).written), 0);
    const exports = {
      memory, alloc: () => 1024, dealloc: () => {}, reader_version: () => (name === "file-reader" ? pit.version : 8), reader_open: () => 1, result_ptr: () => 65536, result_len: () => length,
      tell: () => 0,
      begin: () => answer(name === "file-reader" ? "less\nscss" : "bash"),
      read_file: (_open: number, language: number, ptr: number, size: number) => {
        const said = pit.read(new TextDecoder().decode(new Uint8Array(memory.buffer, ptr, size)), language);
        if (typeof said !== "string") return answer(said[1]) + said[0];
        if (said) return answer(said) - 1;
        return answer(JSON.stringify({ filePath: `read ${language}`, language: "scss", imports: [] }));
      },
    };
    return { exports, said: () => pit.said };
  };
  return { ...real, hasNativeModule: () => pit.there, nativeModule: () => null, nativeInstance };
});

beforeEach(() => Object.assign(pit, { there: true, version: 8, pages: 2, said: "", read: () => "" }));
afterEach(() => {
  vi.unstubAllEnvs();
  takeEngineDifferences();
});

const read = async (path: string, engine = "rust", thread?: typeof import("./regex-file.js")) => {
  const warnings: string[] = [];
  vi.stubEnv("CLARIFYDOC_ENGINE", engine);
  const reading = await readByPatterns(readerFile(path, "@mixin park($car) { }\n"), (message) => void warnings.push(message), undefined, thread);
  if (!("analysis" in reading)) throw new Error(`${path} is not read`);
  const { analysis } = reading;
  return { from: analysis.filePath, functions: analysis.functions?.map((fn) => fn.name), warnings };
};
const league = mkdtempSync(join(tmpdir(), "clarifydoc-pit-"));
writeFileSync(join(league, "flat.scss"), "@mixin park($car) { }\n");
afterAll(() => rmSync(league, { recursive: true, force: true }));
/** The functions of a file of the working tree, as a look at a change reads them. */
const changed = async () => (await analyzeWorkingFiles(league, ["flat.scss"])).get("flat.scss")?.functions.map((fn) => fn.name);
const BY_RUST = { from: "read 1", functions: undefined, warnings: [] };
const byTypeScript = (path: string, why: string) => ({ from: path, functions: ["park"], warnings: [`  The file reader in Rust failed on ${path}, so TypeScript reads it: ${why}`] });
const trap = (): never => { throw new WebAssembly.RuntimeError("unreachable"); };

// The first of the tests: once the module was there, the switch asks no more.
it("without the module, asking for it is one error that says how to build it, and nothing else needs it", async () => {
  pit.there = false;
  for (const engine of ["rust", "both"]) {
    await expect(read("bay.scss", engine)).rejects.toThrow(/^CLARIFYDOC_ENGINE asks for the file reader in Rust, and native\/file-\w+\.wasm is not built: run `node scripts\/build-engine\.mjs`/);
    // A run asks before its first file, so that no file is lost to it.
    expect(engineCheck).toThrow(/native\/file-\w+\.wasm is not built/);
    await expect(changed()).rejects.toThrow(/native\/file-\w+\.wasm is not built/);
  }
  for (const engine of ["ts", ""]) {
    expect(await read("bay.scss", engine)).toEqual({ from: "bay.scss", functions: ["park"], warnings: [] });
    expect(engineCheck).not.toThrow();
    expect(await changed()).toEqual(["park"]);
  }
});

it("a trap costs the file its reader and no other: TypeScript reads it, and the next one gets a new instance", async () => {
  expect(await read("bay.scss")).toEqual(BY_RUST);
  expect(await read("lane.scss")).toEqual(BY_RUST);
  expect(pit.opened).toBe(1);

  pit.read = trap;
  pit.said = "\nthread 'main' panicked at /cli/native/garage.rs:7:3:\nno such bay\n";
  expect(await read("flat.scss")).toEqual(byTypeScript("flat.scss", "thread 'main' panicked at /cli/native/garage.rs:7:3: no such bay"));
  expect(pit.opened).toBe(1);
  pit.said = "";
  expect(await read("flat.scss")).toEqual(byTypeScript("flat.scss", "unreachable"));
  expect(pit.opened).toBe(2);

  pit.read = () => "";
  expect(await read("bay.scss")).toEqual(BY_RUST);
  expect(await read("lane.scss")).toEqual(BY_RUST);
  expect(pit.opened).toBe(3);
});

it("the instances of all modules have one budget: the one that reads stays, and the others go where there is no room for all", async () => {
  // Two megabytes each, and then twenty: two of those are more than a thread keeps.
  for (const [pages, opens] of [[32, 0], [320, 1]] as const) {
    pit.pages = pages;
    pit.read = trap;
    for (const path of ["flat.scss", "flat.sh"]) await read(path);
    pit.read = () => "";
    await read("bay.scss");
    await read("bay.sh");
    const { opened } = pit;
    await read("lane.sh");
    expect(pit.opened).toBe(opened);
    await read("lane.scss");
    expect(pit.opened).toBe(opened + opens);
  }
});

it("an error that the module says is one of that file", async () => {
  pit.read = (text) => (text.includes("flat.scss") ? "the pit is closed" : "");
  expect(await read("flat.scss")).toEqual(byTypeScript("flat.scss", "the pit is closed"));
  expect(await read("bay.scss")).toEqual(BY_RUST);
});

it("a language that the module does not list is no reading", async () => {
  expect(await read("bay.sass")).toEqual(byTypeScript("bay.sass", "the module reads no sass"));
});

it("what the module says is shown with its hidden characters, on one line", async () => {
  pit.read = () => "no \x1b[2Jbay\n  at \u202egarage";
  expect(await read("flat.scss")).toEqual(byTypeScript("flat.scss", "no \\u{1b}[2Jbay\\u{a}  at \\u{202e}garage"));
});

it("where both run, a trap or another answer is a difference that names the file's path", async () => {
  pit.read = trap;
  await expect(read("flat.scss", "both")).rejects.toThrow('the two engines differ in unit "files", flat.scss: only Rust fails (unreachable)');
  pit.read = () => "";
  await expect(read("pit/bay.scss", "both")).rejects.toThrow(/^the two engines differ in unit "files", pit\/bay\.scss: its output at /);
});

it("a changed file is read as in an analysis: TypeScript takes over from a trap, and a difference is an error", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  pit.read = trap;
  vi.stubEnv("CLARIFYDOC_ENGINE", "rust");
  expect(await changed()).toEqual(["park"]);
  expect(warn.mock.calls).toEqual([[byTypeScript("flat.scss", "unreachable").warnings[0]]]);
  warn.mockRestore();
  vi.stubEnv("CLARIFYDOC_ENGINE", "both");
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  await expect(changed()).rejects.toThrow('the two engines differ in unit "files", flat.scss: only Rust fails (unreachable)');
  errors.mockRestore();
});

describe("what a language makes of a file before it is read", () => {
  const [REFUSED, READ_AS] = [3, 4];
  const scss = pluginFor("scss")!;
  const preprocess = vi.fn<NonNullable<typeof scss.preprocess>>();
  beforeEach(() => {
    preprocess.mockReset();
    Object.assign(scss, { preprocess });
  });
  afterEach(() => {
    Reflect.deleteProperty(scss, "preprocess");
  });

  const SOURCE = ".park(@car) { }\n";
  const handedTo = (language: PreprocessOutcome["language"]): PreprocessOutcome => ({ sourceText: SOURCE, language });
  /** What became of the file, and how often TypeScript's `preprocess` was asked. */
  const outcome = async (engine: string, path = "bay.scss") => {
    vi.stubEnv("CLARIFYDOC_ENGINE", engine);
    const warnings: string[] = [];
    const reading = await readByPatterns(readerFile(path, SOURCE), (message) => void warnings.push(message));
    const read = "refused" in reading ? reading : { from: reading.analysis.filePath, by: reading.analysis.language, functions: reading.analysis.functions?.map((fn) => fn.name) };
    return { ...read, warnings, asked: preprocess.mock.calls.length };
  };
  const failed = [byTypeScript("bay.scss", "unreachable").warnings[0]];

  it("the module's refusal is the outcome, and TypeScript is not asked", async () => {
    await outcome("rust", "lane.scss");
    const opened = pit.opened;
    pit.read = () => [REFUSED, "no kit \u{1f3c6}"];
    expect(await outcome("rust")).toEqual({ refused: "no kit \u{1f3c6}", warnings: [], asked: 0 });
    pit.read = () => [REFUSED, "\ufeff is no kit"];
    expect(await outcome("rust")).toMatchObject({ refused: "\ufeff is no kit" });
    pit.read = () => "";
    expect(await outcome("rust")).toMatchObject({ from: "read 1", asked: 0 });
    expect(pit.opened).toBe(opened);
  });

  it("the module is asked again for a language that it reads, and is told whose file it is", async () => {
    const asked: string[] = [];
    pit.read = (text, language) => {
      asked.push(`${language} ${/owner \d+\n.{4}/.exec(text)?.[0]}`);
      return language === 1 ? [READ_AS, "less"] : "";
    };
    expect(await outcome("rust")).toMatchObject({ from: "read 0", warnings: [], asked: 0 });
    expect(asked).toEqual(["1 undefined", "0 owner 4\nscss"]);
  });

  it("TypeScript reads what goes to a language that the module does not read", async () => {
    preprocess.mockReturnValue(handedTo("batch"));
    pit.read = () => [READ_AS, "batch"];
    const batch = { from: "bay.scss", by: "batch", functions: ["<setup>"], warnings: [], asked: 1 };
    expect(await outcome("rust")).toEqual(batch);
    preprocess.mockClear();
    expect(await outcome("both")).toEqual(batch);
    preprocess.mockClear();
    expect(await outcome("ts")).toEqual(batch);
  });

  it("where the module fails, the whole way is TypeScript's, and it asks once", async () => {
    let calls = 0;
    pit.read = () => {
      calls++;
      return trap();
    };
    for (const [made, becomes] of [
      [{ skip: "no kit" }, { refused: "no kit" }],
      [handedTo("less"), { from: "bay.scss", by: "less", functions: ["park"] }],
      [handedTo("batch"), { from: "bay.scss", by: "batch", functions: ["<setup>"] }],
      [null, { from: "bay.scss", by: "scss", functions: [] }],
    ] as const) {
      calls = 0;
      preprocess.mockReset().mockReturnValue(made);
      expect(await outcome("rust")).toEqual({ ...becomes, warnings: failed, asked: 1 });
      expect(calls).toBe(1);
    }
    // It can also fail on the second question.
    preprocess.mockReset().mockReturnValue(handedTo("less"));
    pit.read = (_, language) => (language === 1 ? [READ_AS, "less"] : trap());
    expect(await outcome("rust")).toEqual({ from: "bay.scss", by: "less", functions: ["park"], warnings: failed, asked: 1 });
  });

  it("where both run, the reason and the language are compared as an analysis is", async () => {
    preprocess.mockReturnValue({ skip: "no kit" });
    pit.read = () => [REFUSED, "no kit"];
    expect(await outcome("both")).toEqual({ refused: "no kit", warnings: [], asked: 1 });
    const differs = (what: string) => expect(outcome("both")).rejects.toThrow(`the two engines differ in unit "files", bay.scss: ${what}`);
    pit.read = () => [REFUSED, "No kit"];
    await differs('its output at $.refused, "no kit" in TypeScript and "No kit" in Rust');
    pit.read = () => [READ_AS, "less"];
    await differs("its output at ");
    pit.read = () => "";
    await differs("its output at ");
    preprocess.mockReturnValue(handedTo("sass"));
    pit.read = () => [READ_AS, "less"];
    await differs('its output at $.readAs, "sass" in TypeScript and "less" in Rust');
  });

  it("a file whose text the grammar cannot read is TypeScript's, and nobody is warned", async () => {
    const UNCLAIMED = 5;
    pit.read = () => [UNCLAIMED, ""];
    const mine = { from: "bay.scss", by: "scss", functions: [], warnings: [], asked: 1 };
    expect(await outcome("rust")).toEqual(mine);
    // Where both run, TypeScript's second reader says that the first one could not.
    const torn = (frontEnd: object) => preprocess.mockReset().mockReturnValue({ ...handedTo("scss"), postExtract: (analysis) => void Object.assign(analysis, { frontEnd }) });
    Object.assign(scss, { treeSitter: { grammar: "scss" } });
    try {
      for (const frontEnd of [{ parser: "antlr", grammar: "scss" }, { parser: "tree-sitter", grammar: "scss", fallback: "syntax-errors" }]) {
        torn(frontEnd);
        expect(await outcome("both")).toEqual(mine);
      }
      torn({ parser: "tree-sitter", grammar: "scss" });
      await expect(outcome("both")).rejects.toThrow('the two engines differ in unit "files", bay.scss: its output at ');
    } finally {
      Reflect.deleteProperty(scss, "treeSitter");
    }
  });

  it("a file of the working tree that is refused is none, whichever engine says so", async () => {
    preprocess.mockReturnValue({ skip: "no kit" });
    pit.read = () => [REFUSED, "no kit"];
    for (const engine of ["ts", "rust", "both"]) {
      vi.stubEnv("CLARIFYDOC_ENGINE", engine);
      expect(await changed()).toBeUndefined();
    }
  });
});

// The last of the tests: its thread gives the module up for good.
it("a module that cannot be opened is tried once and said once, and TypeScript reads every file", async () => {
  vi.resetModules();
  await (await import("../extractors/registry.js")).ensureLanguagesLoaded(["scss", "bash"]);
  const thread = await import("./regex-file.js");
  pit.version = 9;
  const opened = pit.opened;
  const why = "file-reader module is version 9, expected 8";
  const all = [await read("bay.scss", "rust", thread), await read("lane.scss", "rust", thread), await read("flat.scss", "rust", thread)];
  expect(all.map(({ from, functions }) => [from, functions])).toEqual([["bay.scss", ["park"]], ["lane.scss", ["park"]], ["flat.scss", ["park"]]]);
  expect(all.flatMap(({ warnings }) => warnings)).toEqual([`  native/file-reader.wasm cannot be opened, so TypeScript reads its files: ${why}`]);
  await expect(read("bay.scss", "both", thread)).rejects.toThrow(`only Rust fails (${why})`);
  expect(pit.opened).toBe(opened + 1);

  // The other modules are not concerned.
  vi.stubEnv("CLARIFYDOC_ENGINE", "rust");
  const script = await thread.readEither(readerFile("bay.sh", ""), undefined, async () => ({ refused: "TypeScript reads it" }), (message) => { throw new Error(message); });
  expect(script).toMatchObject({ analysis: { filePath: "read 0" } });
  expect(pit.opened).toBe(opened + 2);
});
