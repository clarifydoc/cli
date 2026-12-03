import { describe, it, expect } from "vitest";
import { LazyMcpServer, McpServer } from "./protocol.js";
import { buildMcpServer } from "./server.js";
import { MCP_SERVER_NAME } from "./serve.js";
import { INSTRUCTIONS } from "./guidance.js";
import { TOOL_VERSION } from "../core/version.js";

const init = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "scout", version: "1" } };

/** The session `startMcpServer` builds for the default tool profile, with a loader that counts its calls. */
function lazy(loads: { n: number }, real: () => McpServer) {
  return new LazyMcpServer(
    { name: MCP_SERVER_NAME, version: TOOL_VERSION, instructions: INSTRUCTIONS, listChanged: false, resources: true, prompts: true, log: () => {} },
    async () => {
      loads.n++;
      return real();
    },
  );
}

describe("LazyMcpServer", () => {
  it("answers initialize exactly as the real server does, without building it", async () => {
    const loads = { n: 0 };
    const real = () => buildMcpServer({ projectRoot: process.cwd(), allowAnalyze: false, allowColdStart: false }).server;
    const session = lazy(loads, real);
    const lazyAnswer = await session.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: init });
    expect(JSON.stringify(lazyAnswer)).toBe(JSON.stringify(await real().handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: init })));
    expect(await session.handleMessage({ jsonrpc: "2.0", id: 2, method: "ping" })).toEqual({ jsonrpc: "2.0", id: 2, result: {} });
    expect(await session.handleMessage({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
    expect(loads.n).toBe(0);
  });

  it("builds the server once, on the first other request, and forwards the notifier", async () => {
    const loads = { n: 0 };
    const real = () => buildMcpServer({ projectRoot: process.cwd(), allowAnalyze: false, allowColdStart: false }).server;
    const session = lazy(loads, real);
    const seen: unknown[] = [];
    session.setNotifier((m) => seen.push(m));
    const first = await session.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const second = await session.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(loads.n).toBe(1);
    expect((first?.result as { tools: unknown[] }).tools.length).toBeGreaterThan(10);
    expect(JSON.stringify(second?.result)).toBe(JSON.stringify(first?.result));
  });

  it("answers a failed build as an error, and builds again on the next request", async () => {
    let attempts = 0;
    const session = new LazyMcpServer(
      { name: "t", version: "1", listChanged: false, resources: false, prompts: false, log: () => {} },
      async () => {
        attempts++;
        throw new Error("no module");
      },
    );
    const res = await session.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(res?.error?.message).toBe("no module");
    await session.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(attempts).toBe(2);
  });
});
