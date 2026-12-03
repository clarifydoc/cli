import { describe, it, expect } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { parseSource } from "../../../parsers/parser-manager.js";
import { JavaScriptExtractor } from "./functions-classes.js";
import { extractTopLevelCalls } from "../../shared/call-graph.js";

/**
 * A handler handed to a wrapper that is no identity (`withAuth(async (req, res) => …)`) and bound to a module-level
 * name is that name's function: its calls are the binding's, never the module's `<setup>`.
 */
const SRC = `import { listClubs, listCars, listPlayers } from "./db";
import { withAuth } from "./auth";
const getClubs = withAuth(async (req, res) => { res.json(await listClubs()); });
export const GET = withAuth(async (req) => Response.json(await listCars()));
export const makeStore = create((set) => ({ players: listPlayers() }));
const plain = withAuth((req, res) => { listPlayers(); });
router.get("/players", withAuth(async (req, res) => { res.json(await listPlayers()); }));`;

describe("non-identity handler wrappers", () => {
  it("names the binding's function and keeps the handler's calls out of <setup>", async () => {
    const tree = await parseSource(SRC, "typescript" as never, "clubs.ts");
    const fns = new JavaScriptExtractor().extractFunctions(tree, SRC);
    const names = fns.map((f) => f.name);
    expect(names).toContain("getClubs");
    expect(names).toContain("GET");
    expect(fns.find((f) => f.name === "getClubs")!.calls.map((c) => c.name)).toEqual(["listClubs"]);
    const setup = extractTopLevelCalls(tree, "typescript" as never).map((c) => c.name);
    expect(setup).toContain("withAuth");
    // The handlers' own calls are not the module's.
    expect(setup).not.toContain("listClubs");
    expect(setup).not.toContain("listCars");
    // A factory object and a non-async expression body are no handler: still the module's.
    expect(names).not.toContain("makeStore");
    expect(names).not.toContain("plain");
  });
});

describe("VueUse debounced and throttled handlers", () => {
  it("names the binding's function, as lodash's debounce does", async () => {
    const src = `import { useDebounceFn, useThrottleFn } from "@vueuse/core";
import { searchClubs, saveDraft } from "./clubs";
const onSearch = useDebounceFn((term) => { searchClubs(term); }, 300);
const onType = useThrottleFn(() => saveDraft(), 500);`;
    const tree = await parseSource(src, "typescript" as never, "Clubs.ts");
    const fns = new JavaScriptExtractor().extractFunctions(tree, src);
    expect(fns.find((f) => f.name === "onSearch")!.calls.map((c) => c.name)).toEqual(["searchClubs"]);
    expect(fns.find((f) => f.name === "onType")!.calls.map((c) => c.name)).toEqual(["saveDraft"]);
  });
});

describe("a handler a component binds through its own wrapper", () => {
  const SRC_TSX = `import { removeCar, washCar as wash, parkCar } from "./garage";
export function Garage({ onDone }) {
  const guard = useCallback((run) => async () => { try { await run(); } catch (e) { onDone(e); } }, []);
  const sellCar = guard(async () => { await removeCar(1); });
  const cleanCar = guard(async () => { await wash(2); });
  const pending = guard(async () => { await parkCar(3); });
  const rows = useMemo(() => listCars(), []);
  const pick = useSelector((s) => s.picker);
  const total = compute(() => removeCar(id));
  const guarded = withGuard(async () => { await parkCar(4); });
  return <div><button onClick={sellCar}>sell</button><button onClick={() => cleanCar()}>wash</button><button onClick={sellCar}>sell again</button><Table rows={rows} /><button onClick={pick}>p</button><button onClick={total}>t</button><button onClick={guarded}>g</button></div>;
}`;
  it("names the binding's function when the name is handed to the markup,", async () => {
    const tree = await parseSource(SRC_TSX, "typescript" as never, "Garage.tsx");
    const fns = new JavaScriptExtractor().extractFunctions(tree, SRC_TSX);
    expect(fns.find((f) => f.name === "sellCar")!.calls.map((c) => c.name)).toEqual(["removeCar"]);
    expect(fns.find((f) => f.name === "garage")).toBeUndefined();
    // Never a name the markup does not hand on: a promise held in a variable is no handler.
    expect(fns.map((f) => f.name)).not.toContain("pending");
    // …and a hook that makes a value is no wrapper, though its name is handed to the markup.
    expect(fns.map((f) => f.name)).not.toContain("rows");
    // …nor a hook or helper that hands back a value, whatever the markup does with its name; an imported wrapper spelled as one is.
    for (const value of ["pick", "total"]) expect(fns.map((f) => f.name)).not.toContain(value);
    expect(fns.find((f) => f.name === "guarded")!.calls.map((c) => c.name)).toEqual(["parkCar"]);
  });
});
