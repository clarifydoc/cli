/**
 * Reads what TypeScript types say about the JSON written from them: which objects are records (a fixed set of field
 * names) and which are dictionaries (keys that are data). The result is what `src/core/canonical-json.ts` compares by.
 *
 *   const { shapes, table, unread } = await readShapes([{ name: "summary", file: "src/core/car.ts", type: "Car" }]);
 *
 * The types are read by `type-model.mjs`; a shape is what is left of one when only the form of its objects counts. A
 * construct that reader does not know becomes `unknown` and is listed in `unread`: an object under it is then reported
 * by the comparison, not guessed.
 */
import { readTypes } from "./type-model.mjs";

export { CLI_ROOT, typescriptParser } from "./type-model.mjs";

const VALUE = { kind: "value" };

/** The alternatives of a type as one shape: plain values say nothing beside an object or a list. */
function oneOf(types, of) {
  const shapes = types.map(of).filter((shape) => shape !== VALUE);
  return shapes.length === 0 ? VALUE : shapes.length === 1 ? shapes[0] : { kind: "union", members: shapes };
}

/** What is left of a type when only the form of its objects counts. */
function shapeOf(type) {
  switch (type.kind) {
    case "unknown":
    case "unread":
      return { kind: "unknown" };
    case "named":
      return type;
    case "array":
      return { kind: "array", items: shapeOf(type.items) };
    case "tuple":
      return { kind: "array", items: oneOf(type.items.map((item) => item.type), shapeOf) };
    case "dictionary":
      return { kind: "dictionary", values: shapeOf(type.values) };
    case "record":
      return { kind: "record", fields: Object.fromEntries(Object.entries(type.fields).map(([name, field]) => [name, shapeOf(field.type)])) };
    case "union":
      return oneOf(type.members, shapeOf);
    default:
      return VALUE;
  }
}

/**
 * @param roots - `{ name, file, type }`: the types to read, `file` relative to `root`
 * @param options.root - the folder the files are named from (default: the root of this package)
 * @returns `shapes` by root name, the `table` of named types they refer to, and `unread`: what became `unknown`
 */
export async function readShapes(roots, options) {
  const { types, table, unread } = await readTypes(roots, options);
  const shapes = (of) => Object.fromEntries(Object.entries(of).map(([name, type]) => [name, shapeOf(type)]));
  return { shapes: shapes(types), table: shapes(table), unread };
}

/** The type each file of an output folder is written from. Anything else in it is a source file's analysis. */
const OUTPUT_TYPES = {
  "project-summary.json": { file: "src/core/element-registry.ts", type: "NormalizedProjectAnalysis" },
  "report-data.json": { file: "src/core/report-payload.ts", type: "ReportPayload" },
  "summary-head.json": { file: "src/core/output-writer.ts", type: "SummaryHead" },
  "manifest.json": { file: "src/core/manifest.ts", type: "Manifest" },
  "impact-latest.json": { file: "src/core/impact-diff.ts", type: "ImpactDiffResult" },
  "lsp-enhancement.json": { file: "src/core/output-writer.ts", type: "LspEnhancement" },
  "lsp-ground-truth.json": { file: "src/core/output-writer.ts", type: "LspGroundTruth" },
  ".doc-history.json": { file: "src/core/doc-history.ts", type: "CacheFile" },
  ".loop-shapes.json": { file: "src/core/loop-shape-cache.ts", type: "CacheFile" },
  ".deploy-rejects.json": { file: "src/core/deploy-rejects.ts", type: "CacheFile" },
};
const PER_FILE = { file: "src/types/analysis.ts", type: "FileAnalysis" };
const OUTPUT_ROOTS = [...Object.entries(OUTPUT_TYPES).map(([name, root]) => ({ name, ...root })), { name: "file", ...PER_FILE }];
/** Whether a JSON file of an output folder, by its path in it, holds the facts of a source file. */
export const isFactsFile = (path) => !Object.hasOwn(OUTPUT_TYPES, path);
/** What describes one output file, by its path in the output folder. */
const outputOf = (all) => (path) => all[isFactsFile(path) ? "file" : path];

/** The types of everything an analysis writes, as `readTypes` gives them; `of` gives the one of an output file. */
export async function outputTypes(options) {
  const { types, table, unread } = await readTypes(OUTPUT_ROOTS, options);
  return { table, unread, of: outputOf(types) };
}

/** The shapes of everything an analysis writes; `of` gives the one of an output file. The options are those of {@link readShapes}. */
export async function outputShapes(options) {
  const { shapes, table, unread } = await readShapes(OUTPUT_ROOTS, options);
  return { table, unread, of: outputOf(shapes) };
}
