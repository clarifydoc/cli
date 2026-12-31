import type { Shape } from "./canonical-json.js";
import type { UnitShapes } from "./engine-switch.js";

const VALUE: Shape = { kind: "value" };
const list = (items: Shape): Shape => ({ kind: "array", items });
const record = (values: string, fields: Record<string, Shape> = {}): Shape => ({
  kind: "record",
  fields: { ...Object.fromEntries(values.split(" ").map((name) => [name, VALUE])), ...fields },
});

const PLACE = record("file line");

/** `SymbolLink`: the TypeScript writes its keys in several orders, each literal in its own. */
export const SYMBOL_LINK_SHAPE = record(
  "sourceFile sourceSymbol sourceLine callName targetFile targetSymbol targetLine overloadsFit viaMacro resolvedBy confidence strategy relation decorator " +
    "entry jump ownInstance navigational viaType viaTypeFile twin overload sourceColumn targetColumn declared chosen handed",
  {
    callColumns: list(VALUE),
    typeArgs: list(VALUE),
    alsoAt: list(record("line column confidence")),
    viaUsage: list(record("file line", { through: list(PLACE) })),
  },
);

/** `ChainOutput`. */
export const CHAIN_OUTPUT_SHAPE = record("droppedRoutes dispatchLinks", {
  links: list(SYMBOL_LINK_SHAPE),
  needs: list(record("id inSolve unknown", { owner: record("file symbol line"), sites: { kind: "dictionary", values: VALUE } })),
  attributeWrites: list(record("function file line member typeName typeFile")),
  libraryTypes: list(record("file", { names: list(list(VALUE)) })),
});

/** `JoinedEdges` of edges-from-links.ts. */
export const EDGES_SHAPES: UnitShapes = {
  output: record("bridges", { links: list(SYMBOL_LINK_SHAPE), launches: list(record("sourceFile sourceSymbol targetFile launcher line sourceScreen targetScreen confidence")) }),
};

/**
 * What the unit `linker` takes and gives (`linkChain`), as `readShapes` reads it from the types; a test holds the two
 * together. Of the input only the pending links are described: the rest starts as one value on both sides, so the
 * order of its keys may differ nowhere.
 */
export const LINKER_SHAPES: UnitShapes = {
  input: record("", { pendingLinks: list(SYMBOL_LINK_SHAPE) }),
  output: CHAIN_OUTPUT_SHAPE,
};
