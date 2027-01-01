import { describe, it, expect } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { parseSource } from "../../../parsers/parser-manager.js";
import { JavaScriptDataSourceExtractor } from "./data-sources.js";
import type { DataSourceInfo } from "../../../types/analysis.js";

/**
 * Real Vue/React data layers hoist endpoints into module consts
 * (`const url = import.meta.env.VITE_X ?? '/site/cui_cart_json'`) and call
 * `fetch(url)`. The extractor only captured a string/template *literal*
 * argument, so these calls carried no URL and never joined to a backend route
 * (photo-booth: apiRouteLinks was 4). Resolving file-local URL consts is the fix.
 */
async function apiCallsOf(src: string): Promise<DataSourceInfo[]> {
  const tree = await parseSource(src, "typescript" as any, "x.ts");
  return new JavaScriptDataSourceExtractor().extract(tree, src).filter((d) => d.kind === "api-call");
}

async function dbOf(src: string): Promise<DataSourceInfo[]> {
  const tree = await parseSource(src, "typescript" as any, "x.ts");
  return new JavaScriptDataSourceExtractor().extract(tree, src).filter((d) => d.kind === "database");
}

describe("JS ORM read/write classification (access)", () => {
  it("tags write verbs as write and finders as read", async () => {
    const ds = await dbOf(`
      async function f() {
        await prisma.player.findMany();
        await prisma.player.create({ data });
        await playerRepo.save(player);
      }`);
    const byName = Object.fromEntries(ds.map((d) => [d.name, d.access]));
    expect(byName["prisma.player.findMany"]).toBe("read");
    expect(byName["prisma.player.create"]).toBe("write");
    expect(byName["playerRepo.save"]).toBe("write");
  });
});

describe("JS messages on a client are no database access", () => {
  it("reads a service worker's client.postMessage, a handle's event hook, an IndexedDB store probe and a ref's client as nothing (real-repo FP)", async () => {
    const ds = await dbOf(`
      self.addEventListener("message", async (event) => {
        const client = event.source;
        client.postMessage({ type: "MATCH_CACHED", matchId });
        db.on("error", report);
        await client.query("SELECT * FROM clubs");
        if (db.objectStoreNames.contains("fixtures")) return;
        const response = await client.value.generateAuthorization();
      });`);
    expect(ds.map((d) => d.name)).toEqual(["client.query"]);
  });
});

describe("JS request wrappers whose fetch takes a ternary", () => {
  it("reads both arms, and one path when they differ only by a query string", async () => {
    const SRC = `import * as url from './util/url'
export async function standings(club: Club, query: StandingsQuery) {
  const qs = shareToken ? new URLSearchParams({ token: shareToken }).toString() : ''
  const path = url.leaguePath(club, '/standings')
  const response = await fetch(qs ? \`\${path}?\${qs}\` : path, { method: 'POST', body: JSON.stringify(query) })
  return response.json()
}
export const mutation = async (url: string, options: { method: 'POST' | 'PUT' }) => {
  const qs = serializeParams(shareParams())
  const response = await fetch(qs ? \`\${url}?\${qs}\` : url, { method: options.method })
  return response.json()
}
export async function kit(home: boolean) {
  return fetch(home ? '/api/kits/home' : '/api/kits/away')
}
const SQUAD_ENDPOINT = '/squad'
export async function squad(club: Club) {
  return fetch(url.leaguePath(club, SQUAD_ENDPOINT))
}`;
    const calls = await apiCallsOf(SRC);
    expect(calls.map((c) => [c.target, ...(c.targetAlternatives ?? [])].join(" | "))).toEqual([
      "url.leaguePath(club, '/standings')",
      "${url}",
      "/api/kits/home | /api/kits/away",
      "url.leaguePath(club, '/squad')",
    ]);
  });
});

describe("Kysely common table expressions", () => {
  it("an insert names its table even where a CTE shares the name; a later link of the chain adds nothing", async () => {
    const rows = await dbOf(`import { Kysely, sql } from 'kysely';
export class ClubRepository {
  constructor(private db: Kysely<DB>) {}
  async create(club: Insertable<ClubTable>) {
    return this.db
      .with('club', (db) => db.insertInto('club').values(club).returningAll())
      .with('club_user', (db) => db.insertInto('club_user').expression((eb) => eb.selectFrom('club').select(({ ref }) => [ref('club.id').as('clubId')])).returningAll())
      .selectFrom('club')
      .selectAll()
      .executeTakeFirstOrThrow();
  }
}`);
    expect(rows.map((d) => `${d.target} ${d.access} @${d.line}`)).toEqual(["club write @6", "club_user write @7"]);
  });
});

describe("JS calls that are no request of their own", () => {
  it("skips supertest's request(app) wrapper and a data: URL, keeping the chained verb", async () => {
    const SRC = `import request from "supertest";
it("lists clubs", async () => {
  const { status } = await request(ctx.getHttpServer()).get("/clubs?season=invalid");
  await fetch("data:image/svg+xml;base64,PHN2Zz4=");
});`;
    expect((await apiCallsOf(SRC)).map((c) => `${c.name} ${c.target}`)).toEqual(["get /clubs?season=invalid"]);
  });
});

describe("JS fetch of a URL object built inline", () => {
  it("reads new URL(path, base): an absolute path as itself, a relative one under the base", async () => {
    const SRC = `class ScoutClient {
  async check(url: string) { return fetch(new URL('ping', url)) }
  async predict(url: string, form: FormData) { return fetch(new URL('predict', url), { method: 'POST', body: form }) }
  async kits() { return fetch(new URL('/api/kits', window.location.origin)) }
}`;
    expect((await apiCallsOf(SRC)).map((c) => c.target)).toEqual(["${url}/ping", "${url}/predict", "/api/kits"]);
  });
});

describe("JS api-call URL const resolution", () => {
  it("resolves a bare identifier fetch arg via an env-default const", async () => {
    const SRC = `const checkoutUrl = import.meta.env.VITE_CHECKOUT_URL ?? '/site/cui_checkout_json';
async function go() { await fetch(checkoutUrl, { method: 'POST' }); }`;
    const calls = await apiCallsOf(SRC);
    expect(calls.map((c) => c.target)).toContain("/site/cui_checkout_json");
  });

  it("reads an optional query string written as a ternary as a query, never part of the last segment", async () => {
    const SRC = `async function fixtures(seasonId?: number) {
  const params = [\`active=true\`]
  if (seasonId) params.push(\`seasonId=\${seasonId}\`)
  const url = \`/api/league/matches/fixtures\${params.length ? (\`?\${params.join("&")}\`) : ""}\`
  return axios.get(url)
}
async function standings(byPoints: boolean) {
  const url = \`/api/league/standings\${byPoints ? '/points' : '/goals'}\`
  return axios.get(url)
}`;
    expect((await apiCallsOf(SRC)).map((c) => c.target)).toEqual(["/api/league/matches/fixtures?{}", "/api/league/standings{}"]);
  });

  it("substitutes a ${const} interpolation in a template URL", async () => {
    const SRC = `const galleryUrl = '/site/cui_gallery_detail_json';
async function go(ownerId: number) { await fetch(\`\${galleryUrl}?ownerCustomerId=\${ownerId}\`); }`;
    const calls = await apiCallsOf(SRC);
    // Leading const resolves; the unresolved ${ownerId} query is dropped by the
    // cross-tier path normalizer, so this joins to /site/cui_gallery_detail_json.
    expect(calls[0]!.target).toBe("/site/cui_gallery_detail_json?ownerCustomerId=${ownerId}");
  });

  it("resolves a concatenation-built const URL (the old literal-only gap)", async () => {
    // `base + '/api/players/' + id` — the previous folder mishandled `+` and
    // produced a mangled partial; the symbolic resolver reduces each runtime
    // part to `{}` and strips the leading unknown base → an app-relative path
    // that joins `/api/players/:id`.
    const SRC = `function go(base, id) {
  const url = base + '/api/players/' + id;
  return fetch(url);
}`;
    const calls = await apiCallsOf(SRC);
    expect(calls[0]!.target).toBe("/api/players/{}");
  });

  it("resolves an env-base concat const and records the env var in baseEnv", async () => {
    const SRC = `const url = import.meta.env.VITE_API + '/cars';
async function go() { await fetch(url); }`;
    const calls = await apiCallsOf(SRC);
    expect(calls[0]!.target).toBe("/cars");
    expect(calls[0]!.baseEnv).toBe("VITE_API");
  });

  it("chases a const-to-const base multi-hop", async () => {
    const SRC = `const base = '/api/v2';
const url = base + '/players';
async function go() { await fetch(url); }`;
    const calls = await apiCallsOf(SRC);
    expect(calls[0]!.target).toBe("/api/v2/players");
  });

  it("still captures a literal URL and leaves an unresolved template unchanged", async () => {
    const lit = await apiCallsOf(`fetch('/api/players');`);
    expect(lit[0]!.target).toBe("/api/players");
    // No URL const in scope → template reproduced verbatim (no fixture churn).
    const tpl = await apiCallsOf("function f(base){ return fetch(`${base}/players`); }");
    expect(tpl[0]!.target).toBe("${base}/players");
  });

  it("flattens a nested template literal inside a ${} hole so the outer path stays joinable", async () => {
    // `` fetch(`/api/${`clubs/${id}`}`) `` — a hole that is itself a template
    // must splice in place (`/api/clubs/${id}`), never keep the inner backticks
    // (those break the route join). A same-named decoy path elsewhere is not
    // this call's target.
    const SRC = `async function loadClub(id: string) {
  return fetch(\`/api/\${\`clubs/\${id}\`}\`);
}
async function loadGarage(id: string) {
  const path = \`/api/\${\`garages/\${id}\`}\`;
  return fetch(path);
}`;
    const calls = await apiCallsOf(SRC);
    expect(calls.map((c) => c.target)).toEqual(["/api/clubs/${id}", "/api/garages/{}"]);
  });

  it("does not treat `<name>Router.post('/x', handler)` route defs as outbound calls", async () => {
    // Express route files name the router `partRouter`/`playerRouter` and pass an
    // imported handler identifier, so neither the literal-`router` name nor the
    // inline-function heuristic caught them → the whole route file was mis-read as
    // outbound api-calls (greencart: 17 phantom calls). The `*Router`/`*Route`
    // receiver convention fixes it.
    const SRC = `partRouter.post("/add", authSeller, addPart);
partRouter.get("/list", partList);
playerRoute.delete("/:id", removePlayer);`;
    expect(await apiCallsOf(SRC)).toHaveLength(0);
  });

  it("does not treat a verb on a router the file makes, or a wrapped handler, as an outbound call", async () => {
    // \`const reports = Router()\` names no router, and \`asyncHandler(async …)\`
    // passes no function directly: both were read as a GET to "/summary".
    const SRC = `const reports = Router();
const app = new Hono<Env>();
reports.get('/summary', asyncHandler(async (req, res) => res.json({})));
app.get('/health', (c) => c.text('ok'));
items.get('/list', catchAsync(function (req, res) { res.end(); }));
const api = axios.create({ baseURL: '/api' });
api.get('/cars');`;
    expect((await apiCallsOf(SRC)).map((c) => c.target)).toEqual(["/cars"]);
  });

  it("names the default instance of a generated SDK call on `(options?.client ?? client)`", async () => {
    const calls = await apiCallsOf(`export const labelsList = (options) => (options?.client ?? client).get({ url: '/labels', ...options });`);
    expect(calls.map((c) => [c.target, c.client])).toEqual([["/labels", "client"]]);
  });

  it("still captures a genuine client call whose receiver isn't router-shaped", async () => {
    const calls = await apiCallsOf(`apiClient.get("/api/parts");`);
    expect(calls.map((c) => c.target)).toContain("/api/parts");
  });

  it("does not map non-URL string consts (keeps the map an endpoint table)", async () => {
    const SRC = `const label = 'checkout';
async function go() { await fetch(label); }`;
    // `label` isn't URL-shaped, so it never enters the const map and the call is
    // dropped rather than emitting a bogus api-call.
    expect(await apiCallsOf(SRC)).toHaveLength(0);
  });

  // Real MERN/Vite frontends build their base from the environment inside a
  // template: `const API_URL = `${import.meta.env.VITE_API_URL || ""}/api/admin``,
  // then `fetch(`${API_URL}/donors`)`. The `||`/`??` default collapses to a
  // string so the whole const resolves, and the call substitutes it.
  it("resolves an env-base template const and substitutes it into a call", async () => {
    const SRC = `const API_URL = \`\${import.meta.env.VITE_API_URL || ""}/api/admin\`;
async function go() { await fetch(\`\${API_URL}/donors\`); }`;
    const calls = await apiCallsOf(SRC);
    expect(calls[0]!.target).toBe("/api/admin/donors");
  });

  it("resolves an env-base template const used as a bare fetch arg", async () => {
    const SRC = `const API_URL = \`\${import.meta.env.VITE_API_URL ?? ""}/api/auth/register\`;
async function go() { await fetch(API_URL, { method: "POST" }); }`;
    const calls = await apiCallsOf(SRC);
    expect(calls[0]!.target).toBe("/api/auth/register");
  });

  it("resolves a template with a leading runtime base to an app-relative path", async () => {
    // `base` is a runtime parameter (an unknown leading base). The symbolic
    // value resolver folds it to a `{}` hole, then strips that leading base so
    // the path is app-relative and joinable — where the old literal-only folder
    // dropped the call entirely.
    const SRC = `function f(base) { const u = \`\${base}/api/x\`; return fetch(u); }`;
    const calls = await apiCallsOf(SRC);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.target).toBe("/api/x");
  });
});

/**
 * DOM / JS-builtin manipulation shares verb names with ORM CRUD (`.remove()`,
 * `.values()`, `.get()`, `.update()`), so on vanilla-JS/DOM frontends the ORM
 * heuristic used to invent phantom data entities. The Food-order site's only
 * "data access" was `navbar.classList.remove` → a bogus `classList` entity. A
 * DOM/builtin receiver denylist (+ rejecting fluent builtin chains) fixes it.
 */
async function dbSourcesOf(src: string): Promise<DataSourceInfo[]> {
  const tree = await parseSource(src, "typescript" as any, "x.ts");
  return new JavaScriptDataSourceExtractor().extract(tree, src).filter((d) => d.kind === "database");
}

describe("JS ORM detection rejects DOM/builtin noise", () => {
  it("does not treat classList/style/dataset .remove as a DB op", async () => {
    expect(await dbSourcesOf(`navbar.classList.remove("open");`)).toHaveLength(0);
    expect(await dbSourcesOf(`el.style.removeProperty("x"); panel.dataset.delete;`)).toHaveLength(0);
  });

  it("does not treat document/window/localStorage chains as DB ops", async () => {
    expect(await dbSourcesOf(`document.querySelector("#x").classList.remove("y");`)).toHaveLength(0);
    expect(await dbSourcesOf(`localStorage.delete; window.history.delete;`)).toHaveLength(0);
  });

  it("does not treat a fluent builtin chain (a call in the receiver) as a DB op", async () => {
    expect(await dbSourcesOf(`const t = str.toLowerCase().split(" ").map(w => w).join(" ");`)).toHaveLength(0);
  });

  it("does not treat Map/Set .delete on a local collection as a DB op", async () => {
    expect(await dbSourcesOf(`const next = new Set(ids); next.delete(id); this.byId.delete(k); state.freePeriod.delete(p);`)).toHaveLength(0);
  });

  it("still treats .delete with ORM evidence in the chain as a DB op", async () => {
    const names = (await dbSourcesOf(
      `async function go() { await prisma.player.delete({ where: { id } }); await this.playerRepository.delete(id); await ctx.db.delete(players); await Player.delete(id); }`,
    )).map((d) => d.name);
    expect(names).toEqual(["prisma.player.delete", "this.playerRepository.delete", "ctx.db.delete", "Player.delete"]);
  });

  it("still recognises a genuine ORM call", async () => {
    const db = await dbSourcesOf(`async function go() { return prisma.player.findMany(); }`);
    expect(db.map((d) => d.name)).toContain("prisma.player.findMany");
  });
});

/**
 * Mongoose (and Sequelize/TypeORM) statics are the data layer of the typical
 * MERN backend, but the core finder/mutator verbs were absent from ORM_METHODS:
 * `Part.find({})`, `Part.findById(id)`, `Part.findByIdAndUpdate(...)`,
 * `Address.find({playerId})` produced NO data source — controllers only resolved
 * for `User.*`/`Order.*` because those names happened to be hardcoded ORM roots.
 * The fix adds the finder/mutator family + a model-like-receiver gate for the
 * Array-colliding bare `find` (greencart: symbolDataAccess 9 → all controller
 * queries).
 */
describe("JS ORM document writes", () => {
  it("write the model a local document was loaded or built as (real-repo FP)", async () => {
    const ds = await dbOf(`
      import Club from "../models/Club.js";
      import Fixture from "../models/Fixture.js";
      export const approveClub = async (req, res) => {
        const club = await Club.findById(req.params.id);
        club.approved = true;
        await club.save();
        const fixture = new Fixture({ home: club._id });
        await fixture.save();
        const draft = { name: "x" };
        await draft.save();
      };`);
    expect(ds.filter((d) => d.access === "write").map((d) => `${d.name} ${d.entity}`)).toEqual(["club.save Club", "fixture.save Fixture"]);
  });
});

describe("JS ORM detection recognises Mongoose model statics", () => {
  it("treats Model.find on a PascalCase model receiver as a DB op", async () => {
    const db = await dbSourcesOf(`async function go() { return Part.find({}); }`);
    expect(db.map((d) => d.name)).toContain("Part.find");
  });

  it("recognises the findById / findByIdAndUpdate family on any model", async () => {
    const names = (await dbSourcesOf(
      `async function go(id) {
         await Part.findById(id);
         await Part.findByIdAndUpdate(id, { inStock: true });
         await Address.find({ playerId: 1 });
         await Player.findOneAndDelete({ id });
       }`,
    )).map((d) => d.name);
    expect(names).toContain("Part.findById");
    expect(names).toContain("Part.findByIdAndUpdate");
    expect(names).toContain("Address.find");
    expect(names).toContain("Player.findOneAndDelete");
  });

  it("recognises countDocuments / deleteOne / insertMany / updateOne", async () => {
    const names = (await dbSourcesOf(
      `async function go() {
         await Car.countDocuments();
         await Car.deleteOne({ _id });
         await Car.insertMany(rows);
         await Car.updateOne({ _id }, patch);
       }`,
    )).map((d) => d.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "Car.countDocuments", "Car.deleteOne", "Car.insertMany", "Car.updateOne",
      ]),
    );
  });

  it("catches the model find inside a fluent populate/sort chain", async () => {
    // The inner `Car.find(...)` is the DB op; the outer .populate/.sort are
    // chain noise. The model entity still attributes via the inner call.
    const db = await dbSourcesOf(
      `async function go() { return Car.find({ playerId }).populate("parts").sort({ createdAt: -1 }); }`,
    );
    expect(db.map((d) => d.name)).toContain("Car.find");
  });

  it("does NOT treat Array.prototype.find on a plain collection as a DB op", async () => {
    expect(await dbSourcesOf(`const p = players.find(p => p.id === id);`)).toHaveLength(0);
    expect(await dbSourcesOf(`const p = state.players.find(p => p.id === id);`)).toHaveLength(0);
  });

  it("does NOT treat .find(predicate) on a PascalCase-named array as a DB op", async () => {
    // A React state array can be PascalCase (`const Part = useContext(...)`), so
    // `Part.find(p => p._id === id)` is Array.find, not a query — the function
    // first-arg vetoes it (greencart: AppContext/Cart/ProductDetail were false hits).
    expect(await dbSourcesOf(`const p = Part.find((item) => item._id === id);`)).toHaveLength(0);
    // An Angular signal on a selection model updated with a function (real-repo FP).
    expect(await dbSourcesOf(`this.selectionModel.includeClubs.update((clubs) => [...clubs, id]);`)).toHaveLength(0);
    // ...but a real query filter (object / id / none) is still a DB op.
    expect((await dbSourcesOf(`Part.find({ inStock: true });`)).map((d) => d.name)).toContain("Part.find");
  });

  it("does NOT treat find/all on a PascalCase JS builtin as a DB op", async () => {
    expect(await dbSourcesOf(`const xs = Array.from(items); await Promise.all(ps);`)).toHaveLength(0);
  });
});

/**
 * URL-builder helper calls: real Vue/React data layers funnel every request
 * through a helper (`axios.get(requestUri('teamtalk','v4'))`). The verb's
 * URL argument is a call expression, not a literal — captured verbatim so a
 * project-level pass can substitute the helper's template (one real repo: 187 of 190
 * axios calls were dropped before this).
 */
describe("JS api-call call-expression URL arg", () => {
  it("captures a helper call on a client member receiver (axios.get)", async () => {
    const calls = await apiCallsOf(`async function go() { return axios.get(requestUri('teamtalk', 'v4')); }`);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.target).toBe("requestUri('teamtalk', 'v4')");
  });

  it("captures a helper call wrapped in a template literal (whitespace collapsed)", async () => {
    const calls = await apiCallsOf("async function go(id) { return axios.delete(`${requestUri('teamtalk', 'v4')}/${id}`); }");
    expect(calls[0]!.target).toBe("${requestUri('teamtalk', 'v4')}/${id}");
  });

  it("does NOT treat a local data-fetcher fetchX(localArg) as an HTTP call", async () => {
    // `fetchLineup` matches the fuzzy isHttpRoot ('fetch') but is a local
    // function taking a non-URL argument — a call-expression arg needs a strict
    // HTTP signal (exact root or a client member receiver), so it's rejected.
    expect(await apiCallsOf(`function go() { return fetchLineup(ids.map((s) => s.id)); }`)).toHaveLength(0);
  });

  it("still captures fetch(helper()) — fetch is an exact client root", async () => {
    const calls = await apiCallsOf(`async function go() { return fetch(adminUri('license/product')); }`);
    expect(calls[0]!.target).toBe("adminUri('license/product')");
  });
});

describe("JS api-call — `del` is the DELETE verb", () => {
  // `delete` is a reserved word, so superagent, koa-route and the clients that
  // wrap them expose DELETE as `del`. Leaving it out of the verb set dropped
  // every DELETE call in a codebase silently: hand-labelling found all four
  // of a demo app frontend's DELETEs missing while `get`/`post`/`put`
  // resolved, at precision 1.000 — a pure blind spot, not a wrong answer.
  it("captures a del() call with a URL-shaped argument", async () => {
    const calls = await apiCallsOf(`
      const requests = {
        del: url => superagent.del(\`\${API_ROOT}\${url}\`).then(body),
        get: url => superagent.get(\`\${API_ROOT}\${url}\`).then(body),
      };
      const Articles = {
        del: slug => requests.del(\`/articles/\${slug}\`),
        get: slug => requests.get(\`/articles/\${slug}\`),
      };`);
    const targets = calls.map((c) => c.target);
    expect(targets).toContain("/articles/${slug}");
    // The `del` and `get` wrappers both resolve — the point is that they agree.
    expect(calls.filter((c) => c.name === "del").length).toBeGreaterThan(0);
  });

  it("still requires a URL-shaped argument, so `set.del(id)` is not an API call", async () => {
    const calls = await apiCallsOf(`
      function f(ids) { cache.del(id); }`);
    expect(calls).toHaveLength(0);
  });
});

describe("JS api-call bindings are resolved in the scope of the call", () => {
  it("gives each method its own `let url` (real-repo FP: a series service)", async () => {
    const calls = await apiCallsOf(`
      class SeriesService {
        wantToRead() {
          let url = '/api/want-to-read/v2';
          return this.httpClient.post(url, {});
        }
        onDeck() {
          let url = '/api/series/on-deck?libraryId=1';
          return this.httpClient.post(url, {});
        }
        updateMatch() {
          let url = '/api/series/update-match';
          return this.httpClient.post(url, {});
        }
      }`);
    expect(calls.map((c) => c.target)).toEqual([
      "/api/want-to-read/v2",
      "/api/series/on-deck?libraryId=1",
      "/api/series/update-match",
    ]);
  });

  it("lets a parameter shadow a module const of the same name — it stays a hole a call site fills", async () => {
    const calls = await apiCallsOf(`
      const url = '/api/default';
      export function load(url) { return fetch(url); }
      export function def() { return fetch(url); }`);
    expect(calls.map((c) => c.target)).toEqual(["${url}", "/api/default"]);
  });

  it("still finds a module const declared below the function using it", async () => {
    const calls = await apiCallsOf(`
      export function load() { return fetch(ENDPOINT); }
      const ENDPOINT = '/api/items';`);
    expect(calls.map((c) => c.target)).toEqual(["/api/items"]);
  });
});

describe("JS api-call trust: only a real client is believed without a URL", () => {
  it("does not read a query-param read in a test predicate as a GET", async () => {
    const calls = await apiCallsOf(`
      httpTestingController.expectOne((request) =>
        request.params.get('page') === '1' && req.request.params.get('page_size') === '25');
      const p = httpParams.get('tag');`);
    expect(calls).toEqual([]);
  });

  it("does not take a factory's first argument for its URL because its name contains fetch", async () => {
    const calls = await apiCallsOf(`
      export const fetchStatus = createFetchHandler('system.status', '/system/status');
      const comments = useCommentsFetch('core:comments');`);
    expect(calls).toEqual([]);
  });

  it("trusts a verb on a one-hop client receiver, `this.http` included", async () => {
    const calls = await apiCallsOf(`
      class S {
        list() { return this.http.get(this.getResourceUrl()); }
        one() { return apiClient.get(buildUrl('x')); }
        two() { return this.$axios.delete(urlFor(1)); }
      }`);
    expect(calls.map((c) => [c.name, c.target])).toEqual([
      ["get", "this.getResourceUrl()"],
      ["get", "buildUrl('x')"],
      ["delete", "urlFor(1)"],
    ]);
  });

  it("reads no request in a DynamoDB client's wrapper: `client.put(params)` is a table call", async () => {
    const calls = await apiCallsOf(`
      import AWS from "aws-sdk";
      const client = new AWS.DynamoDB.DocumentClient();
      export default { get: (params) => client.get(params).promise(), put: (params) => client.put(params).promise() };`);
    expect(calls).toEqual([]);
  });

  it("reads a table call on a receiver imported from a project wrapper that the file never names a SDK for", async () => {
    const ds = await dbOf(`
      import store from "./lib/store";
      import cache from "cache-lib";
      export const save = (event) => store.put({ TableName: process.env.tableName, Item: event });
      export const keep = (event) => cache.put({ TableName: process.env.tableName, Item: event });
      export const other = (event) => store.put({ Item: event });
      export const local = (map) => map.put({ TableName: process.env.tableName });`);
    expect(ds.map((d) => [d.name, d.envRef, d.access])).toEqual([["DynamoDB: put", "tableName", "write"]]);
  });

  it("keeps a verb on a plain client named like a DynamoDB one when the file builds it from a request library", async () => {
    const calls = await apiCallsOf(`
      const client = new HttpClient();
      export const list = () => client.get(buildUrl('x'));`);
    expect(calls.map((c) => c.name)).toEqual(["get"]);
  });

  it("trusts a client name as a method only on a client or global receiver", async () => {
    const calls = await apiCallsOf(`
      navigator.wakeLock.request('screen');
      $.ajax({ url: '/api/a', type: 'GET' });
      window.fetch('/api/b');
      api.request('/api/c');`);
    // `$.ajax` itself takes no URL argument; its descriptor is read by the
    // object branch (`type` is jQuery's method key).
    expect(calls.map((c) => c.target)).toEqual(["/api/a", "/api/b", "/api/c"]);
  });

  it("does not treat an inbound route config as an outbound request", async () => {
    const calls = await apiCallsOf(`
      fastify.route({ method: 'GET', url: '/api/items', handler: listItems });
      fastify.route({ method: 'POST', url: '/api/items', handler });
      axios({ method: 'get', url: '/api/players' });`);
    expect(calls.map((c) => c.target)).toEqual(["/api/players"]);
  });
});

describe("an HTTP client configured through getters", () => {
  it("reads http.silently.withRetries.put(…) as the client's request (real-repo FP)", async () => {
    const calls = await apiCallsOf(`
      import { http } from '@/services/http'
      export const lineupStore = {
        async save (players) { await http.silently.withRetries.put('lineup/state', { players }) },
        async score (id) { await http.silently.withRetriesWhenUnprocessed.post<Goal>('goals/score', { id }) },
        cached (k) { return cache.entries.get(k) },
      }`);
    expect(calls.map((c) => [c.name, c.target])).toEqual([["put", "lineup/state"], ["post", "goals/score"]]);
  });
});

describe("jQuery Ajax shorthands", () => {
  it("reads `$.get` / `$.post` / `jQuery.getJSON` with a success callback as requests (real-repo FP)", async () => {
    const calls = await apiCallsOf(`
      $(document).ready(function () {
        $('.btn-club-remove').click(function () {
          var rowId = $(this).attr('data-row');
          $.get('/ajax/club/remove', { row_id: rowId }, function (data) {
            $('.row-' + rowId).remove();
          });
        });
        function sendTransfer() {
          $.post('/ajax/transfer/send', { player_id: $('#player').val() }, function (data) {});
        }
        jQuery.getJSON('/ajax/league/table', function (table) {});
        $.post(\`/ajax/club/\${clubId}/crest\`, form);
      });`);
    expect(calls.map((c) => [c.name, c.target, c.line])).toEqual([
      ["get", "/ajax/club/remove", 5],
      ["post", "/ajax/transfer/send", 10],
      ["get", "/ajax/league/table", 12],
      ["post", "/ajax/club/${clubId}/crest", 13],
    ]);
    // The global is not a client instance whose base URL a project pass prepends.
    expect(calls.every((c) => !("client" in c) || c.client === undefined)).toBe(true);
    // A POST's data argument is its body.
    expect(calls[1]!.requestBody).toBeDefined();
  });

  it("reads a URL relative to the page as that app path (real-repo FP)", async () => {
    const calls = await apiCallsOf(`
      $.post('budgets/reorder', arr);
      $.get('rules/test-rule/' + ruleId).done(function (data) {});
      $.getJSON('./json/trigger', { count: 2 });
      $.get('standings');`);
    expect(calls.map((c) => [c.name, c.target])).toEqual([
      ["post", "/budgets/reorder"],
      ["get", "/rules/test-rule/${ruleId}"],
      ["get", "/json/trigger"],
    ]);
  });

  it("follows a URL held in a variable", async () => {
    const calls = await apiCallsOf(`
      var url = '/ajax/garage/cars';
      $.get(url, {}, function (data) {});`);
    expect(calls.map((c) => [c.name, c.target])).toEqual([["get", "/ajax/garage/cars"]]);
  });

  it("leaves a selection's DOM getter, a non-URL literal and getScript alone", async () => {
    const calls = await apiCallsOf(`
      var first = $('.player').get(0);
      $('#squad').find('li').get(2);
      $.get('standings', function () {});
      $.getScript('/js/league-widget.js');
      $.get(0);`);
    expect(calls).toEqual([]);
  });

  it("reads a bare \`$.ajax({ url })\` as a request (jQuery's default GET)", async () => {
    const calls = await apiCallsOf(`
      $.ajax({ url: '/ajax/match/live' });
      jQuery.ajax({ url: '/ajax/match/report', type: 'POST' });
      notify({ url: '/docs' });`);
    expect(calls.map((c) => [c.name, c.target])).toEqual([
      ["request", "/ajax/match/live"],
      ["post", "/ajax/match/report"],
    ]);
  });
});

describe("JS request descriptors and positional request()", () => {
  it("reads jQuery's `type` and Node's `path`, but only beside a real verb", async () => {
    const calls = await apiCallsOf(`
      $.ajax({ type: 'POST', url: '/api/a' });
      http.request({ method: 'GET', path: '/api/b' });
      notify({ type: 'success', url: '/docs' });
      this.$router.push({ path: '/players', params: { id } });`);
    expect(calls.map((c) => [c.name, c.target])).toEqual([
      ["post", "/api/a"],
      ["get", "/api/b"],
    ]);
  });

  it("takes the method from the verb a descriptor is handed to (hey-api)", async () => {
    const calls = await apiCallsOf(`
      export const migrate = (options) => (options.client ?? client).post({ url: '/migration/derby/migrate', ...options });`);
    expect(calls.map((c) => [c.name, c.target])).toEqual([["post", "/migration/derby/migrate"]]);
  });

  it("says a generated operation's `{id}` comes from its options' `path` object (hey-api)", async () => {
    const calls = await apiCallsOf(`
      export const getClub = <T extends boolean = true>(options: Options<GetClubData, T>) => (options.client ?? client).get({ url: '/clubs/{id}', ...options });
      export const listClubs = (options?: Options) => (options?.client ?? client).get({ url: '/clubs', ...options });`);
    expect(calls.map((c) => [c.target, c.pathValues ?? null])).toEqual([
      ["/clubs/{id}", { index: 0, field: "path" }],
      ["/clubs", null],
    ]);
  });

  it("accepts a method-less descriptor passed to a call with request-shaped keys (real-repo FP)", async () => {
    const calls = await apiCallsOf(`
      const promise = createAjaxRequest({ url: '/calendar', data: { start, end } }).request;
      const key = [{ url: '/api/cache-key' }];
      useThing({ url: '/not/a/request' });`);
    expect(calls.map((c) => [c.name, c.target])).toEqual([["request", "/calendar"]]);
  });

  it("reads a { url } descriptor handed to a function named for a request as a request (real-repo FP)", async () => {
    const calls = await apiCallsOf(`
      const basePath = '/api';
      export const getStandings = () => request<string[]>({ url: \`\${basePath}/standings\` });
      export const getFixtures = (season) => request({ url: '/api/fixtures', queryParams: { season } });
      useThing({ url: '/not/a/request' });`);
    expect(calls.map((c) => [c.name, c.target])).toEqual([["request", "/api/standings"], ["request", "/api/fixtures"]]);
  });

  it("reads the verb first and the URL second in request(VERB, url)", async () => {
    const calls = await apiCallsOf(`
      class A { save() { return this.http.request('POST', '/api/upload', { body }); } }
      http.request('DELETE', \`/api/items/\${id}\`);`);
    expect(calls.map((c) => [c.name, c.target])).toEqual([
      ["post", "/api/upload"],
      ["delete", "/api/items/${id}"],
    ]);
  });

  it("reads a bare request(…) as HTTP only when the file imports it", async () => {
    // VueUse: \`request\` is the wake lock's own function.
    expect(await apiCallsOf(`const { request } = useWakeLock();\nasync function lock() { await request("screen"); }`)).toEqual([]);
    const lib = await apiCallsOf(`import request from "request";\nrequest("https://api.example.com/v1/items");\nrequest("items");`);
    expect(lib.map((c) => c.target)).toEqual(["https://api.example.com/v1/items", "items"]);
    // A project's own XHR wrapper, called verb first.
    const own = await apiCallsOf(`const request = (method, url) => new XMLHttpRequest();\nrequest('POST', \`api/\${url}\`);`);
    expect(own.map((c) => [c.name, c.target])).toEqual([["post", "api/${url}"]]);
  });

  it("unwraps a .replace() on a literal path, keeping its parameter", async () => {
    const calls = await apiCallsOf(`axios({ method: 'GET', url: '/players/{id}'.replace('{id}', String(id)) });`);
    expect(calls.map((c) => c.target)).toEqual(["/players/{id}"]);
  });
});

describe("JS generated OpenAPI clients (openapi-generator typescript-axios)", () => {
  const generated = `
    export const PostV1alpha1ApiAxiosParamCreator = function (configuration?: Configuration) {
      return {
        getPost: async (name: string, options: RawAxiosRequestConfig = {}): Promise<RequestArgs> => {
          assertParamExists('getPost', 'name', name)
          const localVarPath = \`/apis/content.halo.run/v1alpha1/posts/{name}\`
              .replace(\`{\${"name"}}\`, encodeURIComponent(String(name)));
          const localVarUrlObj = new URL(localVarPath, DUMMY_BASE_URL);
          let baseOptions;
          const localVarRequestOptions = { method: 'GET', ...baseOptions, ...options};
          return { url: toPathString(localVarUrlObj), options: localVarRequestOptions };
        },
        deletePost: async (name: string, options: RawAxiosRequestConfig = {}): Promise<RequestArgs> => {
          const localVarPath = \`/apis/content.halo.run/v1alpha1/posts/{name}\`
              .replace(\`{\${"name"}}\`, encodeURIComponent(String(name)));
          const localVarRequestOptions = { method: 'DELETE', ...baseOptions, ...options};
          return { url: toPathString(localVarUrlObj), options: localVarRequestOptions };
        },
      };
    };`;

  it("emits one api-call per operation from the path and method locals", async () => {
    const calls = await apiCallsOf(generated);
    expect(calls.map((c) => [c.name, c.target])).toEqual([
      ["get", "/apis/content.halo.run/v1alpha1/posts/{name}"],
      ["delete", "/apis/content.halo.run/v1alpha1/posts/{name}"],
    ]);
  });

  it("does not count the shared request function a second time", async () => {
    const common = `
      export const createRequestFunction = function (axiosArgs: RequestArgs, globalAxios: AxiosStatic, BASE_PATH: string, configuration?: Configuration) {
        return <T = unknown, R = AxiosResponse<T>>(axios: AxiosInstance = globalAxios, basePath: string = BASE_PATH) => {
          const axiosRequestArgs = {...axiosArgs.options, url: (axios.defaults.baseURL ? '' : configuration?.basePath ?? basePath) + axiosArgs.url};
          return axios.request<T, R>(axiosRequestArgs);
        };
      };`;
    expect(await apiCallsOf(common)).toEqual([]);
  });
});

describe("JS route decorators are not outbound calls", () => {
  it("skips NestJS @Get / @Post decorators", async () => {
    const calls = await apiCallsOf(`
      @Controller('players')
      export class PlayersController {
        @Get('public/:id')
        publicProfile(@Param('id') id: string) { return id; }
        @Post('sync/all')
        sync() { return fetch('/api/remote/sync'); }
      }`);
    expect(calls.map((c) => c.target)).toEqual(["/api/remote/sync"]);
  });
});

describe("JS request factories: a descriptor URL built from a parameter", () => {
  it("reads a ternary's arms and the factory's parameter as a hole (real-repo FP: createFetchHandler)", async () => {
    const calls = await apiCallsOf(`
      export default function createFetchHandler(section, url) {
        return function(getState, payload, dispatch) {
          const { id } = payload;
          const { request } = createAjaxRequest({ url: id == null ? url : \`\${url}/\${id}\`, data: payload, traditional: true });
          return request;
        };
      }`);
    expect(calls.map((c) => [c.name, c.target, c.targetAlternatives])).toEqual([["request", "${url}", ["${url}/${id}"]]]);
  });

  it("reads a shorthand `{ url }` beside a verb", async () => {
    const calls = await apiCallsOf(`
      export function createRemoveItemHandler(section, url) {
        return () => createAjaxRequest({ url, method: 'DELETE' });
      }`);
    expect(calls.map((c) => [c.name, c.target])).toEqual([["delete", "${url}"]]);
  });

  it("does not take a non-parameter variable for a request without a verb", async () => {
    const calls = await apiCallsOf(`function f() { const x = compute(); return track({ url: x, data: 1 }); }`);
    expect(calls).toEqual([]);
  });
});

describe("JS fetch-style calls carry their verb in the options", () => {
  it("reads method from fetch's options and from a wrapped options object", async () => {
    const calls = await apiCallsOf(`
      fetch('/api/cars', { method: 'POST', body });
      oazapfts.fetchJson('/activities', oazapfts.json({ ...opts, method: 'DELETE', body }));
      fetch('/api/cars');
      fetch('/api/x', { method: someVar });
      fetch('/api/y', { headers });
      fetch('/api/z', { ...init });
      oazapfts.fetchJson(\`/albums/\${encodeURIComponent(id)}\`, { ...opts });`);
    // No init, or an init literal naming no method: the Fetch standard's GET. A method from a
    // variable or a spread is unknown.
    expect(calls.map((c) => [c.name, c.target])).toEqual([
      ["post", "/api/cars"],
      ["delete", "/activities"],
      ["get", "/api/cars"],
      ["fetch", "/api/x"],
      ["get", "/api/y"],
      ["fetch", "/api/z"],
      // A generated oazapfts SDK names every verb but GET (real-repo FP: 27 GETs linked to DELETE handlers).
      ["get", "/albums/${encodeURIComponent(id)}"],
    ]);
  });
});

describe("fetch inside a wrapper that spreads its method parameter conditionally", () => {
  it("marks the parameter's position, and nothing when the method has a default, is another spread or is never conditional", async () => {
    const calls = await apiCallsOf(`
      export async function send(path: string, method?: string, body?: unknown) {
        return fetch(\`/api/v1/league\${path}\`, { ...(method === undefined ? {} : { method }), credentials: 'include' });
      }
      export async function viaPair(path: string, verb?: string) {
        return fetch(\`/api/v1/club\${path}\`, { ...(verb ? { method: verb } : {}) });
      }
      export async function withDefault(path: string, method = 'POST') {
        return fetch(\`/api/v1/match\${path}\`, { ...(method === undefined ? {} : { method }) });
      }
      export async function openSpread(path: string, method?: string, extra?: object) {
        return fetch(\`/api/v1/car\${path}\`, { ...extra, ...(method === undefined ? {} : { method }) });
      }
      export async function withBody(path: string, method?: string, body?: unknown) {
        return fetch(\`/api/v1/pitch\${path}\`, { ...(method === undefined ? {} : { method }), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      }
      export async function unrelated(path: string, method?: string) {
        return fetch(\`/api/v1/garage\${path}\`, { ...(path === undefined ? {} : { method }) });
      }`);
    expect(calls.map((c) => [c.name, c.methodParam])).toEqual([
      ["fetch", 1], ["fetch", 1], ["fetch", undefined], ["fetch", undefined], ["fetch", 1], ["fetch", undefined],
    ]);
  });
});

describe("fetch options held by a named const", () => {
  it("reads the method from a const object literal, never from a spread or a variable method", async () => {
    const calls = await apiCallsOf(`
      const gone = { method: "DELETE" };
      export function a() { fetch("/api/garages", gone); }
      export function b() { const opts = { method: "PUT" }; fetch("/api/cars", opts); }
      export function c(m: string) { const opts = { method: m }; fetch("/api/x", opts); }
      export function d(base: object) { const opts = { ...base, method: "DELETE" }; fetch("/api/y", opts); }
      export function e() { let opts = { method: "DELETE" }; fetch("/api/z", opts); }`);
    expect(calls.map((c) => [c.name, c.target])).toEqual([
      ["delete", "/api/garages"], ["put", "/api/cars"], ["fetch", "/api/x"], ["fetch", "/api/y"], ["fetch", "/api/z"],
    ]);
  });
});

describe("openapi-generator wrappers", () => {
  it("does not read `request(this.axios, this.basePath)` as a request to the client", async () => {
    const { parseSource } = await import("../../../parsers/parser-manager.js");
    const { JavaScriptDataSourceExtractor } = await import("./data-sources.js");
    const src = `class PostApi { getPost(name) { return PostApiFp(this.configuration).getPost(name).then((request) => request(this.axios, this.basePath)); } }`;
    const tree = await parseSource(src, "typescript" as any, "post-api.ts");
    const rows = new JavaScriptDataSourceExtractor().extract(tree, src).filter((d) => d.kind === "api-call");
    expect(rows).toEqual([]);
  });
});

/**
 * A generic verb is a database operation only with evidence: an ORM/driver
 * import, a repository/model-shaped chain, or a model in scope. A real Rails
 * app's Vuex actions, vue-test-utils wrappers and API clients were database rows.
 */
describe("JS ORM rows need ORM evidence", () => {
  it("drops generic verbs on non-model receivers in a file with no ORM", async () => {
    expect(await dbSourcesOf(`import ContactAPI from '../api/contacts';
      export const actions = { async go() { await ContactAPI.create({}); } };`)).toHaveLength(0);
    expect(await dbSourcesOf(`it('x', () => { const items = wrapper.findAll('li'); view.destroy(); });`)).toHaveLength(0);
  });

  it("keeps them when the file imports an ORM or a model", async () => {
    expect((await dbSourcesOf(`import { Sequelize } from 'sequelize';
      async function go() { await item.update({ a: 1 }); }`)).map((d) => d.name)).toContain("item.update");
    expect((await dbSourcesOf(`import Report from '../models/report';
      async function go() { await Report.findAll(); }`)).map((d) => d.name)).toContain("Report.findAll");
  });
});

describe("JS parts of a driver handle that are no table", () => {
  it("reads pg-promise's SQL formatter as no access, and the statements sent beside it as before (real-repo FP)", async () => {
    const ds = await dbOf(`const { Pool } = require("pg");
      const pgp = require("pg-promise")();
      async function saveClubs(rows, cs) {
        const text = pgp.helpers.insert(rows, cs) + suffix;
        await db.none(db.$config.pgp.helpers.update(rows, cs));
        await db.one("SELECT name FROM players WHERE id = $1", [1]);
        return pgp.any("SELECT id FROM clubs");
      }`);
    expect(ds.map((d) => [d.name, d.entity])).toEqual([["db.none", undefined], ["db.one", "players"], ["pgp.any", "clubs"]]);
  });

  it("reads the SQL function module of Kysely and Knex as no access (real-repo FP)", async () => {
    const ds = await dbOf(`import { Kysely } from "kysely";
      const big = this.db.selectFrom("clubs").having((eb) => eb.fn.count("players.id"), ">", 1).execute();
      const now = db.fn.now();
      const all = db.fn.countAll<number>().as("total");`);
    expect(ds.map((d) => [d.name, d.entity])).toEqual([["this.db.selectFrom", "clubs"]]);
  });

  it("reads a list joined with a separator as no access, and a table joined to another as before", async () => {
    const ds = await dbOf(`const names = client.club_names.join(", ");
      const lines = db.names.join("\\n").trim();
      const bare = db.names.join();
      await db.clubs.join("players").find({ id: 1 });
      await db.players.join({ clubs: { on: { id: "club_id" } } }).count();
      await db.referees.join(spec).find({});`);
    const rows = ds.map((d) => d.name.replace(/\(.*\)/, "()"));
    expect(rows.sort()).toEqual(["db.clubs.join", "db.clubs.join().find", "db.players.join", "db.players.join().count", "db.referees.join", "db.referees.join().find"]);
  });

  it("reads a built-in or mock method of a handle's member as no access (real-repo FP)", async () => {
    const ds = await dbOf(`const run = db.transaction.bind(db);
      db.ready.then(() => 1);
      client.label.trim();
      client.publish.mockRejectedValue(new Error("offside"));
      client.publish.mock.calls.filter((c) => c);
      db.query("SELECT * FROM clubs").then(show);
      prisma.club.findMany().then(show);`);
    expect(ds.map((d) => d.name)).toEqual(expect.arrayContaining(["db.query", "prisma.club.findMany"]));
    expect(ds.filter((d) => !/^(?:db\.query|prisma\.club\.findMany)\b/.test(d.name))).toEqual([]);
  });

  it("keeps Knex's migrations, seeds and schema checks as access that names no table (real-repo FP)", async () => {
    const ds = await dbOf(`await db.migrate.latest();
      await db.migrate.make("add_clubs");
      await db.migrate.forceFreeMigrationsLock();
      await db.seed.run();
      await db.schema.hasTable("clubs");
      await db.schema.table("clubs", addCity);
      await db.schema.raw("DROP EXTENSION pitch");
      await db.schema.withSchema("league").createTable("clubs", addCity);`);
    expect(ds.filter((d) => !d.receiverIsInstance).map((d) => d.name)).toEqual([]);
    expect(ds.map((d) => d.name)).toEqual(expect.arrayContaining(["db.migrate.latest", "db.migrate.make", "db.migrate.forceFreeMigrationsLock", "db.seed.run", "db.schema.hasTable", "db.schema.table", "db.schema.raw"]));
  });

  it("keeps a model that shares such a name", async () => {
    const ds = await dbOf(`import { PrismaClient } from "@prisma/client";
      await prisma.helpers.update({ data });
      await prisma.fn.count();
      await db.fn.count({ where: { id: 1 } });
      await tx.fn.count();
      await prisma.migrate.findMany();
      await prisma.seed.create({ data });
      await prisma.schema.createMany({ data });`);
    expect(ds.map((d) => [d.name, d.receiverIsInstance])).toEqual(
      ["prisma.helpers.update", "prisma.fn.count", "db.fn.count", "tx.fn.count", "prisma.migrate.findMany", "prisma.seed.create", "prisma.schema.createMany"].map((n) => [n, undefined]),
    );
  });
});

describe("SWR keys are the request", () => {
  it("reads useSWR's key as a GET of that URL — string, template, or the first element of an array key", async () => {
    const calls = await apiCallsOf(`
      const fetcher = (url: string) => fetch(url).then((r) => r.json());
      export function Profile({ id, token }) {
        const { data } = useSWR("/api/player", fetcher);
        const { data: cars } = useSWR(\`/api/players/\${id}/cars\`, fetcher);
        const { data: me } = useSWRImmutable(["/api/me", token], fetcher);
        return null;
      }
    `);
    expect(calls.filter((c) => c.name === "GET").map((c) => c.target)).toEqual([
      "/api/player",
      "/api/players/${id}/cars",
      "/api/me",
    ]);
  });

  it("leaves a react-query cache key alone — it labels the cache, it is not a URL", async () => {
    const calls = await apiCallsOf(`
      export function Drills() {
        const q = useQuery({ queryKey: ["drills"], queryFn: () => listDrills() });
        const s = useSWR(shouldFetch ? null : undefined, fetcher);
        return null;
      }
    `);
    expect(calls).toEqual([]);
  });
});

describe("raw SQL handed to a driver", () => {
  it("records the table any receiver's query names, read or write", async () => {
    const ds = await dbOf(`
      export async function f(id: number) {
        await pool.query("SELECT id FROM drills WHERE id = $1", [id]);
        await client.query(\`UPDATE drills SET done = true WHERE id = \${id}\`);
        db.prepare("INSERT INTO audit_log (msg) VALUES (?)").run("x");
        await sql.unsafe("DELETE FROM sessions");
      }
    `);
    expect(ds.filter((d) => d.target).map((d) => `${d.access} ${d.target}`)).toEqual([
      "read drills",
      "write drills",
      "write audit_log",
      "write sessions",
    ]);
  });

  it("records every table the statement names, the joined ones as reads", async () => {
    const ds = await dbOf(`
      export async function f() {
        await pool.query("SELECT c.name, s.points FROM league.clubs c JOIN standings s ON s.club_id = c.id");
        await pool.query(\`UPDATE c SET tier = 1 FROM clubs c JOIN standings s ON s.club_id = c.id\`);
      }
    `);
    expect(ds.map((d) => `${d.access} ${d.target}${d.joined ? " (joined)" : ""}`)).toEqual([
      "read clubs",
      "read standings (joined)",
      "write clubs",
      "read standings (joined)",
    ]);
  });

  it("never reads prose or a non-SQL first argument as a table", async () => {
    const ds = await dbOf(`
      export function g(map: Map<string, string>) {
        map.get("Select a file from the list");
        router.all("/select from here", h);
        cache.query({ where: "players" });
      }
    `);
    expect(ds.filter((d) => d.target)).toEqual([]);
  });
});

describe("JS api-call — a verb on an untrusted receiver needs a request path", () => {
  it("drops collection lookups whose key merely contains a slash", async () => {
    const calls = await apiCallsOf(`
      const cache = new Map<string, number>();
      class Store { private seen: Set<string> = new Set(); has(k: string) { return this.seen.delete(\`a/\${k}\`); } }
      function f(id: string) {
        cache.get("player/1");
        cy.get("[data-test=a/b]");
        searchParams.get("next/page");
      }`);
    expect(calls).toEqual([]);
  });

  it("drops a slash-containing non-path argument on an unknown receiver", async () => {
    const calls = await apiCallsOf(`function f(svc: any) { return svc.get("tools/call"); }`);
    expect(calls).toEqual([]);
  });

  it("keeps rooted, absolute and base-prefixed paths on an unknown receiver", async () => {
    const calls = await apiCallsOf(`
      function f(svc: any, base: string) {
        svc.get("/api/players");
        svc.post("https://example.com/hook");
        svc.delete(\`\${base}/items/1\`);
      }`);
    expect(calls.map((c) => c.name).sort()).toEqual(["delete", "get", "post"]);
  });

  it("keeps a relative path on a trusted client receiver", async () => {
    const calls = await apiCallsOf(`function f() { return apiClient.get("players/1"); }`);
    expect(calls.map((c) => c.target)).toEqual(["players/1"]);
  });
});

describe("JS api-call — path descriptors count only when handed to a client", () => {
  it("does not read route tables and mocks as requests", async () => {
    const calls = await apiCallsOf(`
      export const routes = [{ method: "GET", path: "/players" }, { path: "/items/:id", type: "delete" }];
      register({ method: "POST", path: "/hooks" });`);
    expect(calls).toEqual([]);
  });

  it("keeps Node's http.request({ method, path })", async () => {
    const calls = await apiCallsOf(`import http from "node:http"; http.request({ method: "POST", path: "/api/jobs", host: "x" });`);
    expect(calls.map((c) => c.target)).toEqual(["/api/jobs"]);
  });
});

describe("JS api-call — an aliased Node request takes a path descriptor", () => {
  it("keeps httpRequest({ method, path }) imported from node:http", async () => {
    const calls = await apiCallsOf(`import { request as httpRequest } from "node:http"; httpRequest({ host: "127.0.0.1", path: "/rpc", method: "POST" });`);
    expect(calls.map((c) => c.target)).toEqual(["/rpc"]);
  });
});

describe("JS database — Supabase tables", () => {
  it("reads the table and the access of supabase.from(…)", async () => {
    const ds = await dbOf(`
      const { data } = await supabase.from("games").select("*").eq("id", id);
      await supabase.from('comments').insert({ body });
      const rows = list.from("x");`);
    expect(ds.map((d) => [d.entity, d.access])).toEqual([["games", "read"], ["comments", "write"]]);
  });
});

describe("JS database — SDK clients and vector stores", () => {
  it("does not read an API SDK's calls as database access", async () => {
    const ds = await dbOf(`import OpenAI from "openai";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { PrismaClient } from "@prisma/client";
const client = new OpenAI();
const mcp = new Client({ name: "x", version: "1" });
const prisma = new PrismaClient();
async function f() {
  await client.embeddings.create({ model: "m", input: "x" });
  await mcp.callTool({ name: "t" });
  await prisma.player.create({ data: {} });
}`);
    expect(ds.map((d) => d.name)).toEqual(["prisma.player.create"]);
  });

  it("reads a Qdrant client's collection operations", async () => {
    const ds = await dbOf(`import { QdrantClient } from "@qdrant/js-client-rest";
const client = new QdrantClient({ url: "http://qdrant:6333" });
async function f() {
  await client.upsert("chunks", { points });
  await client.search("chunks", { vector, limit: 5 });
  await client.createCollection("files", { vectors: { size: 768, distance: "Cosine" } });
}`);
    expect(ds.map((d) => [d.entity, d.access])).toEqual([["chunks", "write"], ["chunks", "read"], ["files", "write"]]);
  });
});

describe("JS database — a vector client returned by a factory", () => {
  it("follows a typed factory to the client it returns", async () => {
    const ds = await dbOf(`import { QdrantClient } from "@qdrant/js-client-rest";
let client: QdrantClient | null = null;
export function getClient(): QdrantClient { return (client ??= new QdrantClient({ url })); }
export async function index(collectionName: string) {
  const qdrant = getClient();
  await qdrant.upsert(collectionName, { points: [] });
}`);
    expect(ds.map((d) => [d.name, d.access])).toEqual([["qdrant.upsert", "write"]]);
  });
});

describe("JS api-call — a URL object built from a path", () => {
  it("reads the path a fetch's new URL(path, origin) was built from", async () => {
    const calls = await apiCallsOf(`
async function getJson(path: string) {
  const url = new URL(path, window.location.origin);
  url.searchParams.set("x", "1");
  return fetch(url.toString(), { headers: {} });
}
async function health() {
  const u = new URL("/api/health", base);
  return fetch(u.href);
}`);
    expect(calls.map((c) => c.target)).toEqual(["${path}", "/api/health"]);
  });
});

describe("JS api-call — the body a call sends", () => {
  it("types an object literal body from its values, through JSON.stringify and a local const", async () => {
    const calls = await apiCallsOf(`
async function save(name: string, extra: object) {
  await axios.post("/api/players", { name, age: 3, score: 1.5, admin: false, tags: ["a"], address: { city: "x" } });
  const dto = { title: "t", ...extra };
  await fetch("/api/games", { method: "POST", body: JSON.stringify(dto) });
  await axios.get("/api/players", { params: { q: 1 } });
  await http.request({ method: "PUT", url: "/api/items/1", data: { qty: 2 } });
}`);
    const body = Object.fromEntries(calls.map((c) => [`${c.name} ${c.target}`, c.requestBody]));
    expect(body["post /api/players"]).toEqual({
      type: "object",
      properties: {
        name: {}, age: { type: "integer" }, score: { type: "number" }, admin: { type: "boolean" },
        tags: { type: "array", items: { type: "string" } }, address: { type: "object", properties: { city: { type: "string" } } },
      },
    });
    expect(body["post /api/games"]).toEqual({ type: "object", properties: { title: { type: "string" } }, additionalProperties: true });
    expect(body["get /api/players"]).toBeUndefined();
    expect(body["put /api/items/1"]).toEqual({ type: "object", properties: { qty: { type: "integer" } } });
  });
});

describe("JS api-call through a local bound to a URL-builder call", () => {
  it("reads the builder call the local holds, as it reads one written inline", async () => {
    const calls = await apiCallsOf(`import axios from 'axios';
import { requestUri } from '@utils/uriUtils';
export const createRematch = async (personId: string, request: R) => {
  const url = requestUri(\`rematches/person/\${personId}\`, 'v3');
  const response = await axios.post(url, request);
  return response.data;
};`);
    expect(calls.map((c) => `${c.name} ${c.target}`)).toEqual(["post requestUri(`rematches/person/${personId}`, 'v3')"]);
  });
});

describe("Vue defineProps rows", () => {
  const propsOf = async (src: string) => {
    const tree = await parseSource(src, "typescript" as any, "x.ts");
    return new JavaScriptDataSourceExtractor().extract(tree, src).filter((d) => d.kind === "prop").map((d) => d.name);
  };

  it("names each declared prop, from an object, an array or a type argument", async () => {
    expect(await propsOf(`defineProps({ club: { type: String, required: true }, 'kick-off': Date, season });`)).toEqual(["club", "kick-off", "season"]);
    expect(await propsOf(`defineProps(['club', 'league']);`)).toEqual(["club", "league"]);
    expect(await propsOf(`const props = defineProps<{ club: string; league?: number }>();`)).toEqual(["club", "league"]);
  });

  it("keeps the macro's own row when nothing names a prop", async () => {
    expect(await propsOf(`defineProps(Fixture.props);`)).toEqual(["defineProps"]);
  });
});

describe("JS api-call through a local holding a template on the class's base", () => {
  it("keeps `${this.url}` when the URL is built in a local first", async () => {
    const ds = await apiCallsOf(`
      class ClubsAPI extends ApiClient {
        all(params = {}) {
          const requestURL = \`\${this.url}?\${buildParams(params)}\`;
          return axios.get(requestURL);
        }
        search(query = '') {
          const requestURL = \`\${this.url}/search?\${buildParams({ q: query })}\`;
          return axios.get(requestURL);
        }
      }`);
    expect(ds.map((d) => d.target)).toEqual(["${this.url}?${buildParams(params)}", "${this.url}/search?${buildParams({ q: query })}"]);
  });

  it("keeps it when that local is interpolated into the request's own template", async () => {
    const ds = await apiCallsOf(`
      class SquadPreferences {
        async clear(params) {
          const url = \`\${this.baseUrl}/preferences/bulk/clear\`;
          return fetch(\`\${url}?\${params}\`, { method: "DELETE" });
        }
      }`);
    expect(ds.map((d) => d.target)).toEqual(["${this.baseUrl}/preferences/bulk/clear?${params}"]);
  });
});

describe("Vue Options-API components", () => {
  const rowsOf = async (src: string) => {
    const tree = await parseSource(src, "javascript" as any, "x.js");
    return new JavaScriptDataSourceExtractor()
      .extract(tree, src)
      .filter((d) => d.kind === "prop" || d.kind === "store" || (d.kind === "state" && d.name === "data"))
      .map((d) => `${d.kind} ${d.name}${d.target ? ` ${d.target}` : ""}`);
  };

  it("reads props, data keys and Vuex map helpers off `export default {…}`", async () => {
    expect(await rowsOf(`
import { mapGetters, mapState } from 'vuex';
export default {
  props: { club: { type: Object, required: true }, 'kick-off': String },
  data() {
    return { showLineup: false, selectedPlayer: null };
  },
  computed: {
    ...mapGetters({ standings: 'league/getStandings', currentClub: 'getClub' }),
    ...mapGetters('fixtures', ['upcoming']),
    ...mapState('league', { season: (state) => state.season }),
  },
};`)).toEqual([
      "prop club",
      "prop kick-off",
      "state data showLineup",
      "state data selectedPlayer",
      "store mapGetters league/getStandings",
      "store mapGetters getClub",
      "store mapGetters fixtures/upcoming",
      "store mapState league/season",
    ]);
  });

  it("reads `defineComponent({…})` with an array of props and an arrow `data`", async () => {
    expect(await rowsOf(`
export const GarageCard = defineComponent({
  props: ['car', 'garage'],
  data: () => ({ open: false }),
});`)).toEqual(["prop car", "prop garage", "state data open"]);
  });

  it("leaves an exported object that declares no props or data alone", async () => {
    expect(await rowsOf(`export default { name: 'league', routes: [], data: undefined.x };`)).toEqual([]);
    expect(await rowsOf(`export default { columns: { props: 1 } };`)).toEqual([]);
  });
});

describe("JS api-call through a local that holds one of several URLs", () => {
  it("gives a ternary local, a local assigned in each branch and a ternary interpolated into a template every value", async () => {
    const ds = await apiCallsOf(`
      export async function loadFixtures(leagueId) {
        const url = leagueId ? \`\${API_BASE_URL}/fixtures/league/\${leagueId}\` : \`\${API_BASE_URL}/fixtures/all\`;
        return fetch(url, { headers });
      }
      export async function loadClub(id, byCode) {
        let url = "";
        if (byCode) url = \`/clubs/code/\${id}\`;
        else url = \`/clubs/\${id}\`;
        return axios.get(url);
      }
      export async function lookupPlayer(id, toUuid) {
        const endpoint = toUuid ? \`/players/\${id}\` : \`/players/uuid/\${id}\`;
        return fetch(\`\${API_BASE_URL}\${endpoint}\`);
      }`);
    expect(ds.map((d) => [d.target, ...(d.targetAlternatives ?? [])].join(" | "))).toEqual([
      "${API_BASE_URL}/fixtures/league/${leagueId} | ${API_BASE_URL}/fixtures/all",
      "/clubs/code/${id} | /clubs/${id}",
      "${API_BASE_URL}/players/${id} | ${API_BASE_URL}/players/uuid/${id}",
    ]);
  });

  it("gives a parameter typed as a union of strings each of them", async () => {
    const ds = await apiCallsOf(`
      const transfer = async (clubId: string, step: "preview" | "apply") =>
        fetch(\`\${API_BASE_URL}/clubs/\${clubId}/transfers/\${step}\`, { method: "POST" });
      const rename = async (clubId: string, step: string) => fetch(\`/clubs/\${clubId}/\${step}\`);`);
    expect(ds.map((d) => [d.target, ...(d.targetAlternatives ?? [])].join(" | "))).toEqual([
      "${API_BASE_URL}/clubs/${clubId}/transfers/preview | ${API_BASE_URL}/clubs/${clubId}/transfers/apply",
      "/clubs/${clubId}/${step}",
    ]);
  });

  it("gives a loop variable every URL of the array it walks", async () => {
    const ds = await apiCallsOf(`
      export async function loadSeasons(leagueId) {
        const urls = leagueId ? [\`/seasons/league/\${leagueId}\`, "/seasons/current"] : ["/seasons/current"];
        for (const url of urls) { const res = await fetch(url); if (res.ok) return res.json(); }
      }
      export async function warm() {
        for (const url of ["/clubs"]) await fetch(url);
      }`);
    expect(ds.map((d) => [d.target, ...(d.targetAlternatives ?? [])].join(" | "))).toEqual([
      "/seasons/league/${leagueId} | /seasons/current",
      "/clubs",
    ]);
  });

  it("leaves a local that is also built up to the fold", async () => {
    const ds = await apiCallsOf(`
      export async function search(q) {
        let url = "/players?";
        if (q) url += \`q=\${q}\`;
        return axios.get(url);
      }`);
    expect(ds.map((d) => d.targetAlternatives)).toEqual([undefined]);
  });
});

describe("Kysely", () => {
  it("reads each clause's table and never a common table expression's name (real-repo FP: today, res, agg, cte tables)", async () => {
    const ds = await dbOf(`
      this.db.with('recent', (qb) => qb.selectFrom('fixture').selectAll().limit(5))
        .selectFrom('recent')
        .innerJoin('club', 'club.id', 'recent.clubId')
        .execute();
      this.db.insertInto('match_report').values(row).execute();`);
    expect(ds.filter((d) => d.kind === "database").map((d) => d.entity).sort()).toEqual(["fixture", "match_report"]);
  });
});

describe("streams and API documents a page loads", () => {
  it("reads EventSource, sse.js, Redoc and Swagger UI requests", async () => {
    const calls = await apiCallsOf(`
const live = new EventSource("/api/matches/live");
const sse = new SSE("/api/clubs/import/stream", { headers, payload: JSON.stringify(body) });
const specUrl = "/specs/league.yaml";
Redoc.init(specUrl, options, container);
SwaggerUIBundle({ url: "/specs/kits.json", dom_id: "#ui" });
const img = new EventSource(blobUrl);
const feed = new WebSocket(\`\${wsBase}ws/scores/\`);`);
    expect(calls.map((c) => `${c.name} ${c.target}`)).toEqual([
      "get /api/matches/live",
      "post /api/clubs/import/stream",
      "get /specs/league.yaml",
      "get /specs/kits.json",
      "get ${wsBase}ws/scores/",
    ]);
  });
});

describe("JS lookups keyed by a path are no requests (real-repo FP)", () => {
  it("never reads a lookup keyed by a source file or a symbol in one, nor a local named like an HTTP library", async () => {
    const calls = await apiCallsOf(`
      import ky from "ky";
      export function check() {
        const result = detectCommunities(graph);
        result.assignments.get("/league/standings.ts");
        index.get("/league/table.ts:rank");
        const got = expectedNodes({ ops: [] });
        got.get("s");
        ky.get("/api/clubs");
        api.get("/assets/app.js");
      }`);
    expect(calls.map((c) => `${c.name} ${c.target}`)).toEqual(["get /api/clubs", "get /assets/app.js"]);
  });
});

describe("JS request URLs held in an imported constant", () => {
  it("keeps an imported name as a hole for the project pass, and drops a name the file neither defines nor imports", async () => {
    const calls = await apiCallsOf(`
      import axios from 'axios';
      import { CLUBS_URL } from '../shared/links';
      export const listClubs = () => axios.get(CLUBS_URL);
      export const listCars = () => axios.get(GARAGE_URL);`);
    expect(calls.map((c) => c.target)).toEqual(["${CLUBS_URL}"]);
  });
});

describe("JS api-calls — a URL concatenated from a helper's result (real-repo FP)", () => {
  it("keeps the helper call, inline or held in a local, for the URL-builder pass to substitute", async () => {
    const rows = await apiCallsOf(`class StandingsService {
  private readonly apiUrl = environment.apiUrl;
  encode(filter) {
    const route = StandingsFilter.routeFor('filter/encode/', filter.kind);
    return this.http.post(this.apiUrl + route, filter);
  }
  decode(filter) {
    return this.http.post(this.apiUrl + StandingsFilter.routeFor('filter/decode/', filter.kind), filter);
  }
}`);
    expect(rows.map((r) => `${r.name} ${r.target}`)).toEqual([
      "post ${this.apiUrl}${StandingsFilter.routeFor('filter/encode/', filter.kind)}",
      "post ${this.apiUrl}${StandingsFilter.routeFor('filter/decode/', filter.kind)}",
    ]);
  });
});

describe("JS api-calls — a route-table URL with an optional query string appended (real-repo FP)", () => {
  it("reads the query string a local holds, or nothing, after the URL", async () => {
    const rows = await apiCallsOf(`const routes = { base: "/api/leagues/reports" };
export class LeagueReportsApi extends BaseAPI {
  async getAll(season: string | null) {
    const query = season ? \`?season=\${season}\` : "";
    return await this.requests.get(routes.base + query);
  }
  async other(n: number) {
    const count = n ? 1 : 0;
    return await this.requests.get(routes.base + count);
  }
}`);
    expect(rows.map((r) => `${r.name} ${r.target}`)).toEqual(["get ${routes.base}?season=${season}"]);
  });
});

describe("JS data sources — a generated HTTP client's or a query cache's own API (real-repo FP)", () => {
  it("reads no database access on `client.interceptors…`, `client.setConfig` or TanStack `client.getQueryData`", async () => {
    const rows = await dbOf(`import { client } from './generated/client.gen'
export function configure(base) {
  client.setConfig({ baseUrl: base })
  client.interceptors.request.use((req) => req)
  client.interceptors.error.clear()
}
export function boards(queryClient) {
  const client = queryClient
  return client.getQueriesData<BoardData>({ queryKey: ['boards'] }).filter(Boolean)
}
export async function clubs() {
  return client.findMany({ where: { active: true } })
}`);
    expect(rows.map((r) => r.name)).toEqual(["client.findMany"]);
  });
});

describe("JS ORM filter fields (whereFields)", () => {
  it("reads the fields a filter compares with a parameter or a request value, literals left out", async () => {
    const src = `import prisma from "./db";
export async function getClub(slug: string, season: number) {
  return prisma.club.findUnique({ where: { slug, season: Number(season), active: true }, include: { players: true } });
}
export async function clubsOfLeague(leagueId: string) {
  return clubRepository.findOneBy({ leagueId });
}
export const removeMatch = (req, res) => prisma.match.delete({ where: { id: req.params.id } });
export async function listClubs(page: number) {
  return prisma.club.findMany({ skip: page, take: 20 });
}`;
    const rows = (await dbOf(src)).map((d) => [d.name, d.whereFields ?? null]);
    expect(rows).toEqual([
      ["prisma.club.findUnique", [
        { field: "slug", origin: { kind: "param", name: "slug", index: 0 } },
        { field: "season", origin: { kind: "param", name: "season", index: 1 }, transform: "Number" },
      ]],
      ["clubRepository.findOneBy", [{ field: "leagueId", origin: { kind: "param", name: "leagueId", index: 0 } }]],
      ["prisma.match.delete", [{ field: "id", origin: { kind: "route-param", name: "id" } }]],
      ["prisma.club.findMany", null],
    ]);
  });
});


describe("needle and Node https clients", () => {
  it("reads needle's verb-first call, its verb methods and https.get with a response callback", async () => {
    const calls = await apiCallsOf(`
      const needle = require('needle');
      const https = require('https');
      async function saveCar(car) { return needle('post', '/api/v2/cars', car, { json: true }); }
      function loadCar(id) { needle.get('/api/v2/cars/' + id, (err, res) => res.body); }
      function fixtures() { https.get('https://fixtures.example.com/api/v1/matches', (res) => res.pipe(process.stdout)); }
    `);
    expect(calls.map((c) => `${c.name} ${c.target}`)).toEqual([
      "post /api/v2/cars",
      "get /api/v2/cars/${id}",
      "get https://fixtures.example.com/api/v1/matches",
    ]);
  });
});

describe("JS client instances named like a library", () => {
  it("keeps the base of an instance named `http`, not of the `http` library", async () => {
    const own = await apiCallsOf(`
      import axios from 'axios';
      export const http = axios.create({ baseURL: '/v2' });
      export function saveFixture() { return http.post('/fixtures', {}); }`);
    expect(own.map((c) => c.client)).toEqual(["http"]);
    const imported = await apiCallsOf(`
      import { http } from './http';
      export function saveFixture() { return http.post('/fixtures', {}); }`);
    expect(imported.map((c) => c.client)).toEqual(["http"]);
    const library = await apiCallsOf(`
      const http = require('http');
      export function ping() { return http.get('/health'); }`);
    expect(library.map((c) => c.client)).toEqual([undefined]);
  });
});

describe("JS requests on a client instance", () => {
  it("reads a relative path on an instance the file builds as a request through it", async () => {
    const calls = await apiCallsOf(`
      import axios from 'axios';
      const clubAPI = axios.create({ baseURL: \`\${host}/\` });
      export const login = (c) => clubAPI.post('auth/sign_in', c);
      export const resend = (email) => clubAPI.post('resend_confirmation', { email });`);
    expect(calls.map((c) => [c.name, c.target, c.client, c.clientUnconfirmed])).toEqual([
      ["post", "auth/sign_in", "clubAPI", undefined],
      ["post", "resend_confirmation", "clubAPI", undefined],
    ]);
  });

  it("leaves a request on an imported binding for the project pass to confirm", async () => {
    const calls = await apiCallsOf(`
      import clubAPI from './apiClient';
      import { fixtures } from '../store/fixtures';
      export const login = (c) => clubAPI.post('auth/sign_in', c);
      export const warm = () => fixtures.get('/clubs/1');
      export const note = () => fixtures.get('note');`);
    // A rooted path was a request before any project fact: it stays one, unflagged.
    expect(calls.map((c) => [c.name, c.target, c.client, c.clientUnconfirmed])).toEqual([
      ["post", "auth/sign_in", "clubAPI", true],
      ["get", "/clubs/1", "fixtures", undefined],
      ["get", "note", "fixtures", true],
    ]);
  });

  it("reads nothing off a package's import or a binding the file shadows", async () => {
    expect(await apiCallsOf(`
      import store from 'vuex-store';
      export const a = () => store.post('auth/sign_in', 1);`)).toEqual([]);
    expect(await apiCallsOf(`
      import clubAPI from './apiClient';
      export function f() { const clubAPI = new Map(); return clubAPI.get('auth/sign_in'); }`)).toEqual([]);
  });
});

describe("JS server registrations are no client calls", () => {
  it("reads nothing from a Fastify plugin's instance, a required Fastify app or a tRPC server procedure", async () => {
    const calls = await apiCallsOf(`
      import type { FastifyInstance } from 'fastify';
      import { initTRPC } from '@trpc/server';
      const app = require('fastify')({ logger: true });
      const t = initTRPC.create();
      async function partsRoutes(instance, opts) { instance.get('/parts', listParts); }
      export default async function carRoutes(server: FastifyInstance) { server.post('/cars', createCar); }
      app.get('/health', health);
      export const garageRouter = t.router({ garage: t.procedure.query(getGarage) });`);
    expect(calls).toEqual([]);
  });

  it("still reads a client handed in with its options", async () => {
    const calls = await apiCallsOf(`
      export async function loadGarage(apiClient, options) { return apiClient.get('/garages', options); }`);
    expect(calls.map((c) => `${c.name} ${c.target}`)).toEqual(["get /garages"]);
  });
});

describe("JS MQTT topics", () => {
  it("reads publish and subscribe as queue operations on their topics in a file that imports a client", async () => {
    const src = `
      const mqtt = require('mqtt');
      const client = mqtt.connect('mqtt://broker');
      function sendScore() { client.publish('stadium/score', '1-0'); }
      function listen() { client.subscribe(['stadium/score', 'stadium/+/cards']); }`;
    const tree = await parseSource(src, "typescript" as any, "x.ts");
    const rows = new JavaScriptDataSourceExtractor().extract(tree, src).filter((d) => d.kind !== "env");
    expect(rows.map((d) => `${d.kind} ${d.name} ${d.target}`)).toEqual([
      "queue-publish MQTT: publish stadium/score",
      "queue-consume MQTT: subscribe stadium/score",
      "queue-consume MQTT: subscribe stadium/+/cards",
    ]);
  });
});

describe("JS MQTT topics held in constants", () => {
  const rowsOf = async (src: string) => {
    const tree = await parseSource(src, "typescript" as any, "x.ts");
    return new JavaScriptDataSourceExtractor().extract(tree, src).filter((d) => d.kind.startsWith("queue")).map((d) => `${d.kind} ${d.name} ${d.target}${d.handler ? " " + d.handler : ""}`);
  };
  it("reads a const, a key of a const object and a list of them, in the call and in the message handler", async () => {
    expect(await rowsOf(`
      import mqtt from 'mqtt';
      const SCORES = 'league/scores';
      const TOPICS = { cards: "league/+/cards" } as const;
      const client = mqtt.connect('mqtt://broker');
      client.on('message', onMessage);
      client.subscribe([SCORES, TOPICS.cards]);
      function send() { client.publish(SCORES, '1-0'); }`)).toEqual([
      "queue-consume MQTT: message league/scores onMessage",
      "queue-consume MQTT: message league/+/cards onMessage",
      "queue-consume MQTT: subscribe league/scores",
      "queue-consume MQTT: subscribe league/+/cards",
      "queue-publish MQTT: publish league/scores",
    ]);
  });
  it("names no topic for a name declared twice, reassigned or built at run time", async () => {
    expect(await rowsOf(`
      import mqtt from 'mqtt';
      const client = mqtt.connect('mqtt://broker');
      let live = 'league/live';
      live = 'league/other';
      const dup = 'a/b';
      function f() { const dup = 'c/d'; client.subscribe(dup); }
      client.subscribe(live);
      client.subscribe(topicFor(id));`)).toEqual([]);
  });

  it("keeps template-literal hole text, fills a known constant, and leaves a Class.member for the project pass", async () => {
    const src = `
      import mqtt from 'mqtt';
      const DIVISION = 'premier';
      const SCORE_TOPIC = \`league/\${clubId}/score\`;
      class ClubTopics { static readonly TOPIC = 'club/scores'; }
      class LeagueTopics { static readonly TOPIC = 'league/scores'; }
      class GarageTopics { static readonly TOPIC = 'garage/bays'; }
      const client = mqtt.connect('mqtt://broker');
      function send(clubId: string) {
        client.publish(\`league/\${clubId}/score\`, '1-0');
        client.publish(\`league/\${DIVISION}/score\`, '1-0');
        client.publish(SCORE_TOPIC, '1-0');
        client.publish(ClubTopics.TOPIC, '1-0');
        client.publish(LeagueTopics.TOPIC, 'x');
      }`;
    const tree = await parseSource(src, "typescript" as any, "x.ts");
    const rows = new JavaScriptDataSourceExtractor().extract(tree, src).filter((d) => d.kind.startsWith("queue"));
    expect(rows.map((d) => `${d.target ?? "∅"}|${d.targetRef ?? ""}`)).toEqual([
      "league/${clubId}/score|",
      "league/premier/score|",
      "league/${clubId}/score|",
      "∅|ClubTopics.TOPIC",
      "∅|LeagueTopics.TOPIC",
    ]);
  });
});

describe("JS MQTT message handlers", () => {
  it("gives `client.on('message', …)` a consume row on each topic the client subscribes to, with a named handler", async () => {
    const src = `
      const mqtt = require('mqtt');
      const client = mqtt.connect('mqtt://broker');
      client.on('message', onScore);
      client.on('connect', () => client.subscribe(['league/+/score', 'league/cards']));
      other.on('message', () => {});`;
    const tree = await parseSource(src, "typescript" as any, "x.ts");
    const rows = new JavaScriptDataSourceExtractor().extract(tree, src).filter((d) => d.kind !== "env");
    expect(rows.map((d) => `${d.kind} ${d.name} ${d.target} ${d.handler ?? ""} ${d.topicSyntax}`)).toEqual([
      "queue-consume MQTT: message league/+/score onScore mqtt",
      "queue-consume MQTT: message league/cards onScore mqtt",
      "queue-consume MQTT: subscribe league/+/score  mqtt",
      "queue-consume MQTT: subscribe league/cards  mqtt",
    ]);
  });
});

describe("Nuxt $fetch and useFetch", () => {
  it("request with GET unless the options state another method", async () => {
    const calls = await apiCallsOf(`
      const { data } = await useFetch('/api/clubs');
      const rows = await $fetch('/api/players');
      await $fetch('/api/clubs', { method: 'POST', body: {} });
      await useLazyFetch('/api/cars', { query: { page: 1 } });`);
    expect(calls.map((c) => `${c.name} ${c.target}`)).toEqual(["get /api/clubs", "get /api/players", "post /api/clubs", "get /api/cars"]);
  });
});

describe("Angular httpResource", () => {
  const head = "import { httpResource } from '@angular/common/http';\n";
  const rows = async (src: string) => (await apiCallsOf(src)).map((d) => `${d.name} ${d.target}`);

  it("reads the URL a function or options object states, GET unless a method is", async () => {
    expect(await rows(`${head}
      const a = httpResource<Club[]>(() => '/api/clubs');
      const b = httpResource(() => \`/api/clubs/\${id()}\`);
      const c = httpResource(() => ({ url: '/api/transfers', method: 'POST' }));
      const d = httpResource({ url: '/api/transfers', method: 'PUT' });
      const e = httpResource.text(() => { return '/api/report'; });
      const f = httpResource.blob('/api/badge');`)).toEqual([
      "get /api/clubs", "get /api/clubs/${id()}", "post /api/transfers", "put /api/transfers", "get /api/report", "get /api/badge",
    ]);
  });

  it("states nothing for a namesake from another module, or a request it cannot read", async () => {
    expect(await rows(`import { httpResource } from './own-http';\nconst a = httpResource(() => '/api/clubs');`)).toEqual([]);
    expect(await rows(`${head}const a = httpResource(() => id() ? { url: '/api/clubs' } : undefined);`)).toEqual([]);
  });

  it("follows an aliased import, and only the alias", async () => {
    expect(await rows(`import { httpResource as hr, HttpClient } from '@angular/common/http';
      const a = hr(() => '/api/clubs');
      const b = hr.text({ url: '/api/report', method: 'POST' });
      const c = httpResource(() => '/api/decoy');`)).toEqual(["get /api/clubs", "post /api/report"]);
  });

  it("reads a method held by a const, and none held by a parameter", async () => {
    expect(await rows(`${head}
      const verb = 'POST';
      const a = httpResource(() => ({ url: '/api/transfers', method: verb }));
      function mk(method: string) { return httpResource(() => ({ url: '/api/decoy', method })); }`)).toEqual(["post /api/transfers"]);
  });
});

describe("an HTTP method held in a variable", () => {
  const rows = async (src: string) => (await apiCallsOf(src)).map((d) => `${d.name} ${d.target}`);

  it("is read through a const, shorthand included, never through a parameter or a let", async () => {
    expect(await rows(`
      const verb = 'DELETE';
      fetch('/api/clubs', { method: verb });
      function a() { const method = 'PUT'; return fetch('/api/players', { method }); }
      function b(method: string) { return fetch('/api/decoy', { method }); }
      function c() { let method = 'POST'; return fetch('/api/decoy-let', { method }); }
      function d(verb: string) { return fetch('/api/decoy-shadow', { method: verb }); }`)).toEqual([
      "delete /api/clubs", "put /api/players", "fetch /api/decoy", "fetch /api/decoy-let", "fetch /api/decoy-shadow",
    ]);
  });
});

describe("AdonisJS Lucid model statics", () => {
  it("reads findOrFail, all, findBy and updateOrCreate on a model the file imports", async () => {
    const ds = await dbOf(`
      import Club from '#models/club'
      export default class ClubsController {
        async index() { return Club.all() }
        async show({ params }) { return Club.findOrFail(params.id) }
        async byName() { return Club.findBy('name', 'Rovers') }
        async sign() { return Club.updateOrCreate({ id: 1 }, { name: 'x' }) }
        async both() { return Promise.all([1, 2]) }
      }`);
    expect(ds.map((d) => `${d.name} ${d.access}`)).toEqual([
      "Club.all read",
      "Club.findOrFail read",
      "Club.findBy read",
      "Club.updateOrCreate write",
    ]);
  });
});

describe("JS Dapr pub/sub", () => {
  async function rows(src: string) {
    const tree = await parseSource(src, "typescript" as any, "clubs.ts");
    return new JavaScriptDataSourceExtractor().extract(tree, src).filter((d) => d.kind.startsWith("queue-")).map((d) => `${d.kind} ${d.name} ${d.target} ${d.entity} ${d.line}`);
  }
  it("reads pubsub.publish and pubsub.subscribe", async () => {
    expect(await rows(`import { DaprClient, DaprServer } from "@dapr/dapr";
const client = new DaprClient();
const server = new DaprServer();
export async function create(club) {
  await client.pubsub.publish("pubsub", "club-created", club);
}
export async function serve() {
  await server.pubsub.subscribe("pubsub", "car-parked", async (car) => {});
}`)).toEqual([
      "queue-publish Dapr: publish club-created club-created 5",
      "queue-consume Dapr: subscribe car-parked car-parked 8",
    ]);
  });
  it("reads nothing without the SDK imported", async () => {
    expect(await rows(`export async function f(garage) { await garage.pubsub.publish("pubsub", "car-parked", 1); }`)).toEqual([]);
  });
});

describe("a URL that is made of itself", () => {
  const targets = async (src: string) => (await apiCallsOf(src)).map((call) => call.target);

  it("is no longer followed where it comes back to itself", async () => {
    expect(await targets("function load() { const url = new URL(url, base); fetch(url); }")).toEqual([]);
    expect(await targets("function load() { const a = new URL(b, base); const b = new URL(a, base); fetch(a); fetch(b.href); }")).toEqual([]);
    expect(await targets("function load() { const url = new URL('/clubs', url); fetch(url); }")).toEqual(["/clubs"]);
  });

  it("is given up where signals name each other", async () => {
    expect(await targets("class Club { a = signal(this.b()); b = signal(this.a()); load() { fetch(this.a()); this.a.set(this.b()); this.b.set(this.a()); } }")).toEqual(["this.a()"]);
    expect(await targets("class Club { a = signal(this.b()); b = signal(''); load() { fetch(this.a()); this.a.set(this.b()); this.b.set('/clubs'); } }")).toEqual(["/clubs"]);
  });

  it("is given up after so many values of signals that are set from each other", async () => {
    const signals = Array.from({ length: 24 }, (_, i) => `a${i} = signal('');`).join(" ");
    const sets = Array.from({ length: 24 }, (_, i) => `this.a${i}.set(this.a${i + 1}()); this.a${i}.set(this.a${i + 1}());`).join("\n");
    expect(await targets(`class Club { ${signals} load() { fetch(this.a0()); ${sets} } }`)).toEqual(["this.a24()"]);
  });
});
