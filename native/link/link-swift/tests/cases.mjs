import { IMPORT_SOURCES } from "../../link-plugins/tests/import-sources.mjs";
import { SHARED_TYPES, USES } from "../../link-plugins/tests/written-types.mjs";

/** Arrays and sets, spelled short and long; dictionaries and near misses. */
const TYPES = [
  ...["[Club]", "[ Club ]", "[Club]?", "[Club]!", "[Club]??", " [Club] ? ", "[Club?]", "[League.Club]", "[club]", "[]", "[Boot: Club]", "[[Club]]", "[Club"],
  ...["Array<Club>", "Set <Club>", "ContiguousArray< Club >", "ArraySlice<Club>?", "Dictionary<Boot, Club>", "Array<club>", "Array<>", "Swift.Array<Club>", "Optional<Club>"],
  ...["(Club) -> Void", "((Club) -> Void)?", "@escaping () async throws -> Club", "[(Club) -> Void]", "(Club) - > Void", "() => Club"],
];

export const worlds = [{ files: [{ path: "Kits.swift" }], ask: [["collectionElementOf", ["swift"], [...SHARED_TYPES, ...TYPES], USES], ["isFunctionType", ["swift"], TYPES], ["importKey", ["swiftpm", "cocoapods"], IMPORT_SOURCES]] }];
