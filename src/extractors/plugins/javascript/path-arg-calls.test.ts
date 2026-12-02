import { describe, it, expect } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { parseSource } from "../../../parsers/parser-manager.js";
import { extractPathArgCalls } from "./path-arg-calls.js";

async function sitesOf(src: string) {
  const tree = await parseSource(src, "javascript" as never, "x.js");
  return extractPathArgCalls(tree, src);
}

describe("extractPathArgCalls", () => {
  it("records a call handing a path literal to a project function, every argument by position", async () => {
    expect(await sitesOf(`export const fetchStatus = createFetchHandler('system.status', '/system/status');`)).toEqual([
      { callee: "createFetchHandler", args: ["system.status", "/system/status"], line: 1 },
    ]);
  });

  it("records non-literal arguments as null and keeps member callees", async () => {
    expect(await sitesOf(`handlers.createRemoveItemHandler(section, '/tag');`)).toEqual([
      { callee: "createRemoveItemHandler", args: [null, "/tag"], line: 1 },
    ]);
  });

  it("skips HTTP clients themselves, module loads, and calls with no path argument", async () => {
    expect(await sitesOf(`fetch('/api/x'); axios.get('/api/y'); require('./lib/x'); log('hello', 'world');`)).toEqual([]);
  });
  it("records a template on a base constant as written, and the verb its options state", async () => {
    expect(await sitesOf(`await sendRequest(\`\${API_BASE_URL}/clubs/\${clubId}/squad\`, { method: "POST", body });
await sendRequest(\`\${API_BASE_URL}/clubs/all\`);`)).toEqual([
      { callee: "sendRequest", args: ["${API_BASE_URL}/clubs/${clubId}/squad", null], line: 1, method: "POST" },
      { callee: "sendRequest", args: ["${API_BASE_URL}/clubs/all"], line: 2 },
    ]);
  });
});

describe("a bare word handed to a helper", () => {
  it("records the site with its verb, and none for a label call", async () => {
    expect(await sitesOf(`import { Info } from "./log";
import { ref } from "vue";
function submit() {}
await submit("players", "POST");
logger.info("players"); t("players"); console.log("players"); Info("players"); ref("players"); other("players");`)).toEqual([
      { callee: "submit", args: ["players", "POST"], line: 4, method: "POST", bare: true },
      { callee: "Info", args: ["players"], line: 5, bare: true },
    ]);
  });

  it("records a method of this or of a module binding, not of an unknown receiver or a builtin member", async () => {
    expect(await sitesOf(`import clubs from "./clubs";
import pkg from "pkg";
const cache = new Map();
class Squad { load() { this.stats("overview"); clubs.fetchStats("form"); cache.get("k"); el.closest("li"); other.stats("x"); pkg.stats("y"); } }`)).toEqual([
      { callee: "stats", args: ["overview"], line: 4, bare: true },
      { callee: "fetchStats", args: ["form"], line: 4, bare: true },
    ]);
  });
});

describe("URLs a module object holds", () => {
  it("records a member of an object of paths as a hole, and nothing else of it", async () => {
    const sites = await sitesOf(`const prefix = "/api";
const routes = { clubImport: \`\${prefix}/clubs/import/stream\`, pageSize: 20 };
class ClubsApi {
  importClub(payload) { return this.stream(routes.clubImport, payload); }
  page() { return this.load(routes.pageSize, settings.theme); }
}`);
    expect(sites.map((s) => [s.callee, s.args])).toEqual([["stream", ["${routes.clubImport}", null]]]);
  });
});

describe("a local URL's constant holes", () => {
  it("names a plain string const of the caller, never a reassigned or computed one", async () => {
    const sites = await sitesOf(`class Matches {
  start(item) {
    const kind = "club";
    const side = item.side;
    let round = "one";
    const url = \`\${this.baseUrl}download/\${kind}/\${side}/\${round}\` + "?t=1";
    this.fetchMatch(item, url);
  }
}`);
    expect(sites.map((s) => s.args[1])).toEqual(["${this.baseUrl}download/club/${side}/${round}?t=1"]);
  });
});
