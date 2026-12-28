import { IMPORT_SOURCES } from "../../link-plugins/tests/import-sources.mjs";
import { FORMS, SHARED_TYPES, STEPS, TUPLES, USES, VALUES } from "../../link-plugins/tests/written-types.mjs";

/** Arrays and sets, spelled short and long; dictionaries and near misses. */
const TYPES = [
  ...["[Club]", "[ Club ]", "[Club]?", "[Club]!", "[Club]??", " [Club] ? ", "[Club?]", "[League.Club]", "[club]", "[]", "[Boot: Club]", "[[Club]]", "[Club"],
  ...["Array<Club>", "Set <Club>", "ContiguousArray< Club >", "ArraySlice<Club>?", "Dictionary<Boot, Club>", "Array<club>", "Array<>", "Swift.Array<Club>", "Optional<Club>"],
  ...["[Boot : Club]?", "[league.Boot: league.Club]", "[Boot: club]", "[Boot?: Club]", "[: Club]", "[Boot: Club, Kit]", "Dictionary <Boot , Club>!", "Dictionary<Boot>", "Dictionary<Boot, [Club]>"],
  ...["(Club) -> Void", "((Club) -> Void)?", "@escaping () async throws -> Club", "[(Club) -> Void]", "(Club) - > Void", "() => Club"],
];

/** Classes at the top of a chain, inside it and at its end, one that has a property of the nearest above it, and none that is known. */
const LIBRARY_CLASSES = ["UIResponder", "UIView", "UITextView", "UIButton", "NSTextStorage", "UICollectionViewCell", "UITableViewController", "UIImagePickerController", "NSViewController", "NSView", "UIVisualEffectView", "UILabel", "Club", "toString", ""];

export const worlds = [{ files: [{ path: "Kits.swift" }], ask: [["valueTakes", ["swift"], STEPS, FORMS], ["collectionElementOf", ["swift"], [...SHARED_TYPES, ...TYPES], USES], ["valueOf", ["swift"], [...VALUES, ...TYPES], STEPS, FORMS], ["tupleElementsOf", ["swift"], TUPLES], ["isFunctionType", ["swift"], TYPES], ["librarySupertypes", ["swift"], LIBRARY_CLASSES], ["libraryPropertyType", ["swift"], LIBRARY_CLASSES, ["view", "tableView", "collectionView", "contentView", "kit", "toString", ""]], ["importKey", ["swiftpm", "cocoapods"], IMPORT_SOURCES]] }];
