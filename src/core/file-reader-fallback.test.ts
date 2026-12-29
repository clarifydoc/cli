/** What a file comes to whose reader in Rust traps, says an error, is another version's or is not there. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { analyzeWorkingFiles } from "./changed-symbols.js";
import { requireEngine, takeEngineDifferences } from "./engine-switch.js";
import { readerFile } from "./file-reader-testkit.js";
import { readRegexFile } from "./regex-file.js";

/** A module that finds one import in every file. */
const pit = vi.hoisted(() => ({ there: true, version: 2, said: "", opened: 0, read: (_text: string): string => "" }));
vi.mock("./native-module.js", async (original) => {
  const real = await original<typeof import("./native-module.js")>();
  const nativeInstance = () => {
    pit.opened++;
    const memory = new WebAssembly.Memory({ initial: 2 });
    let length = 0;
    const answer = (text: string): number => ((length = new TextEncoder().encodeInto(text, new Uint8Array(memory.buffer, 65536)).written), 0);
    const exports = {
      memory, alloc: () => 1024, dealloc: () => {}, reader_version: () => pit.version, reader_open: () => 1, result_ptr: () => 65536, result_len: () => length,
      begin: () => answer("less\nscss"),
      read_file: (_open: number, language: number, ptr: number, size: number) => {
        const said = pit.read(new TextDecoder().decode(new Uint8Array(memory.buffer, ptr, size)));
        if (said) return answer(said) - 1;
        return answer(JSON.stringify({ filePath: `read ${language}`, language: "scss", imports: [] }));
      },
    };
    return { exports, said: () => pit.said };
  };
  return { ...real, hasNativeModule: () => pit.there, nativeModule: () => null, nativeInstance };
});

beforeEach(() => Object.assign(pit, { there: true, version: 2, said: "", read: () => "" }));
afterEach(() => {
  vi.unstubAllEnvs();
  takeEngineDifferences();
});

const read = (path: string, engine = "rust") => {
  const warnings: string[] = [];
  vi.stubEnv("CLARIFYDOC_ENGINE", engine);
  const { analysis } = readRegexFile(readerFile(path, "@mixin park($car) { }\n"), (message) => warnings.push(message));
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
    expect(() => read("bay.scss", engine)).toThrow("CLARIFYDOC_ENGINE asks for the file reader in Rust, and native/file-reader.wasm is not built: run `node scripts/build-engine.mjs`");
    // A run asks before its first file, so that no file is lost to it.
    expect(requireEngine).toThrow("native/file-reader.wasm is not built");
    await expect(changed()).rejects.toThrow("native/file-reader.wasm is not built");
  }
  for (const engine of ["ts", ""]) {
    expect(read("bay.scss", engine)).toEqual({ from: "bay.scss", functions: ["park"], warnings: [] });
    expect(requireEngine).not.toThrow();
    expect(await changed()).toEqual(["park"]);
  }
});

it("a trap costs the file its reader and no other: TypeScript reads it, and the next one gets a new instance", () => {
  expect(read("bay.scss")).toEqual(BY_RUST);
  expect(read("lane.scss")).toEqual(BY_RUST);
  expect(pit.opened).toBe(1);

  pit.read = trap;
  pit.said = "\nthread 'main' panicked at /cli/native/garage.rs:7:3:\nno such bay\n";
  expect(read("flat.scss")).toEqual(byTypeScript("flat.scss", "thread 'main' panicked at /cli/native/garage.rs:7:3: no such bay"));
  expect(pit.opened).toBe(1);
  pit.said = "";
  expect(read("flat.scss")).toEqual(byTypeScript("flat.scss", "unreachable"));
  expect(pit.opened).toBe(2);

  pit.read = () => "";
  expect(read("bay.scss")).toEqual(BY_RUST);
  expect(read("lane.scss")).toEqual(BY_RUST);
  expect(pit.opened).toBe(3);
});

it("an error that the module says is one of that file", () => {
  pit.read = (text) => (text.includes("flat.scss") ? "the pit is closed" : "");
  expect(read("flat.scss")).toEqual(byTypeScript("flat.scss", "the pit is closed"));
  expect(read("bay.scss")).toEqual(BY_RUST);
});

it("a language that the module does not list, and a module of another version, are no reading", () => {
  expect(read("bay.sass")).toEqual(byTypeScript("bay.sass", "the module reads no sass"));
  pit.version = 3;
  expect(read("bay.scss").warnings).toEqual(["  The file reader in Rust failed on bay.scss, so TypeScript reads it: file-reader module is version 3, expected 2"]);
});

it("where both run, a trap or another answer is a difference that names the file's path", () => {
  pit.read = trap;
  expect(() => read("flat.scss", "both")).toThrow('the two engines differ in unit "files", flat.scss: only Rust fails (unreachable)');
  pit.read = () => "";
  expect(() => read("pit/bay.scss", "both")).toThrow(/^the two engines differ in unit "files", pit\/bay\.scss: its output at /);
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
