import { PassThrough } from "stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LspClient } from "./lsp-client.js";

/** A language server that answers `initialize`, and every definition question with `uri`; escaped, so a character is one byte. */
function server(uri: string): LspClient {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const send = (message: unknown) => {
    const body = JSON.stringify(message).replace(/[^ -~]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
    stdout.write(`Content-Length: ${body.length}\r\n\r\n${body}`);
  };
  stdin.on("data", (chunk: Buffer) => {
    for (const [, id, method] of chunk.toString().matchAll(/"id":(\d+),"method":"([^"]+)"/g))
      send({ jsonrpc: "2.0", id: Number(id), result: method === "initialize" ? { capabilities: { definitionProvider: true } } : [{ uri, range: { start: { line: 1, character: 2 }, end: { line: 1, character: 3 } } }] });
  });
  return new LspClient({ stdin, stdout, projectRoot: "/league", mountPath: "/workspace" });
}

describe("LspClient", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("shows a long answer in its debug line without half a character at the end", async () => {
    vi.stubEnv("CLARIFYDOC_LSP_DEBUG", "1");
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const pad of ["", "x"]) {
      const client = server(`file:///workspace/${pad}${"🏆".repeat(200)}.ts`);
      await client.initialize();
      await client.getDefinition("src/match.ts", 0, 0);
    }
    const shown = said.mock.calls.flat().filter((line) => String(line).includes("raw def"));
    expect(shown).toHaveLength(2);
    for (const line of shown) expect(line).toMatch(/(?:🏆)+$/u);
  });

  it("marks half a character a server answers with", async () => {
    const client = server("file:///workspace/src/\ud83c.ts");
    await client.initialize();
    expect((await client.getDefinition("src/match.ts", 0, 0))[0]!.uri).toContain("\ufffd");
  });
});
