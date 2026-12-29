import { dispatchWorlds } from "./dispatch.mjs";
import { IMPORT_SOURCES } from "../../link-plugins/tests/import-sources.mjs";
import { SHARED_TYPES, USES } from "../../link-plugins/tests/written-types.mjs";

/** Types of PHPDoc: lists, keyed ones and those of a library; near misses of each. */
const TYPES = [
  ...["array<Club>", "array<int, Club>", "array<string, Club>", "array<positive-int, Club>", "array<non-negative-int,Club>", "array<int, Club, Boot>", "non-empty-array<Club>", "?non-empty-list<Club>", "non-empty-?list<Club>", "??list<Club>", "? list<Club>", "list<?Club>", "list<??Club>"],
  ...["iterable<Club>", "Collection<int, Club>", "\\League\\Collection<int, \\League\\Club>", "League\\Collection<Club>", "\\\\Collection<Club>", "Enumerable<Club>", "Traversable<Club>", "Generator<int, Club>", "ArrayObject<Club>", "Set<Club>", "list<>", "list< >", "list <Club>", "list<Club>|null", "array{club: Club}"],
  ...["int[]", "Int[]", "mixed[]", "FALSE[]", "self[]", "static[]", "selfish[]", "\\int[]", "Club[]|null", "?Club[]", "\\League\\Club[]", "list<string>", "array<int, int>", "list<list<Club>>"],
];

export const worlds = [{ files: [{ path: "Kits.php" }], ask: [["collectionElementOf", ["php"], [...SHARED_TYPES, ...TYPES], USES], ["importKey", ["composer"], IMPORT_SOURCES]] }, ...dispatchWorlds];
