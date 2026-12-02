import { describe, it, expect } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { parseSource } from "../../../parsers/parser-manager.js";
import { JavaScriptExtractor } from "./functions-classes.js";

/**
 * Methods of an object literal a module-level call is handed (a model, a store, a registry): each is a
 * function named by its binding and key path, so its calls belong to it, not to `<setup>` or nothing.
 */
async function fns(src: string) {
  const tree = await parseSource(src, "typescript" as any, "league.ts");
  return new JavaScriptExtractor().extractFunctions(tree, src);
}
const callsOf = (out: { name: string; calls: { name: string }[] }[], n: string) => out.find((f) => f.name === n)?.calls.map((c) => c.name);

describe("object literal methods in call arguments", () => {
  it("reads effects, reducers, a store builder, a handler table and a direct method", async () => {
    const out = await fns(`
export const clubs = createModel<RootModel>()({
  reducers: { put(state, club) { return state; } },
  effects: (dispatch) => ({
    async save(input) { await saveClub(input); },
    reload: async () => { await loadClubs(); },
  }),
});
export const players = createModel<RootModel>()({
  effects: { async save(input) { await savePlayer(input); } },
});
export const useClubs = create((set) => ({ async load() { await fetchClubs(1); } }));
export const h = register({ handlers: { async kick() { await kickOff(); } } });
export const i = register({ async direct() { await loadPlayers(); } });
`);
    expect(callsOf(out, "clubs.effects.save")).toEqual(["saveClub"]);
    expect(callsOf(out, "clubs.effects.reload")).toEqual(["loadClubs"]);
    expect(out.some((f) => f.name === "clubs.reducers.put")).toBe(true);
    expect(callsOf(out, "players.effects.save")).toEqual(["savePlayer"]);
    expect(callsOf(out, "useClubs.load")).toEqual(["fetchClubs"]);
    expect(callsOf(out, "h.handlers.kick")).toEqual(["kickOff"]);
    expect(callsOf(out, "i.direct")).toEqual(["loadPlayers"]);
    const setup = out.find((f) => f.name === "<setup>");
    expect(setup?.calls.map((c) => c.name) ?? []).not.toContain("loadClubs");
  });

  it("names a default export's members default.<key path>, beside a real function of the same name", async () => {
    const out = await fns(`export default register({ handlers: { async kick() { await kickOff(); } }, load() { loadClubs(); } });
export function load() { return 1; }`);
    expect(callsOf(out, "default.handlers.kick")).toEqual(["kickOff"]);
    expect(callsOf(out, "default.load")).toEqual(["loadClubs"]);
    expect(out.filter((f) => f.name === "load")).toHaveLength(1);
    expect(callsOf(out, "load")).toEqual([]);
  });

  it("leaves the decoys alone", async () => {
    const out = await fns(`
export const names = items.map((c) => ({ id: c.id }));
export const opts = configure({ retries: 3, timeout: 10 });
export const Garage = defineComponent({ methods: { async park() { await parkCar(); } } });
export const useCarStore = defineStore("car", { actions: { async drive() { await driveCar(); } } });
export const table = useVueTable({ onPaginationChange: () => { nextPage(); } });
export const props = defineProps({ cars: { default: () => [] } });
export const speed = computed({ get() { return readSpeed(); } });
export const state = $derived({ onKick() { kickOff(); } });
export const store = createStore({ actions: { async sync() { await syncCars(); } } });
`);
    const names = out.map((f) => f.name).filter((n) => n !== "<setup>");
    expect(names).not.toContain("methods.park");
    expect(names.some((n) => /^(?:table|props|speed|state)\./.test(n))).toBe(false);
    expect(names.some((n) => /^Garage\.|^opts\.|^names\./.test(n))).toBe(false);
    expect(names.filter((n) => n === "actions.sync")).toHaveLength(1);
    expect(names.filter((n) => n.startsWith("store.") && n !== "store.sync")).toEqual([]);
  });

  it("leaves a Convex function's handler and an RPC service's handlers to their own rules", async () => {
    const convex = await fns(`import { mutation } from "./_generated/server";
export const sign = mutation({ args: {}, handler: async (ctx, a) => { await ctx.db.insert("clubs", a); } });`);
    expect(convex.map((f) => f.name).filter((n) => n.startsWith("sign."))).toEqual([]);
    const rpc = await fns(`const server = new grpc.Server();
export const service = server.addService(Club.service, { async list(call) { await loadClubs(); } });`);
    expect(rpc.map((f) => f.name).filter((n) => n.startsWith("service."))).toEqual([]);
  });
});
