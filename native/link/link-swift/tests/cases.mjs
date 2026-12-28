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

/** Declared types: values, optionals, lists and dictionaries in both spellings, functions with all that stands before and in them. */
const DECLARED = [
  ...["", " ", "->1", " ->2! ", "String", "Int", "Int64", "Int32", "Double", "Float", "Bool", "Any", "AnyObject", "AnyHashable", "Swift.String", "Swift.Int?", "String?", "String!", "String? ?", "Club", "any League.Scoring", "some Scoring", "inout Club", "inout String", "League.Club<Kit>", "Club<\nKit>", "Self", "Club & Kit", "toString", "constructor", "Club...", "Int?...", "?", ".", "Club ."],
  ...["[Club]", "[String]", "[]", "[[Int]]", "[Int: Club]", "[Int:Club]?", "[(Int, Club)]", "[(Int) -> Club]", "Array<Club>", "Swift.Array <Int>", "Array<Array<Int>>", "Optional<Club>", "Optional<Int>?", "Swift.Optional<[Club]>", "Dictionary<Int, Club>", "Set<Club>", "Array", "Array<>", "[Club", "Array<Club>.Index", "Result<Club, Never>"],
  ...["()", "( )", "(Club)", "(Int)?", "((Int))", "(Club, Int)", "(club: Club, Int)", "Void", "Swift.Void", "Never", "Range<Int>", "Date", "URL?"],
  ...["() -> Void", "(Club) -> Void", "(Club, Int) -> Void", "((Club, Int)) -> Void", "(Void) -> Void", "(()) -> Void", "(Swift.Void) -> Kit", "(_ club: Club) -> Void", "(_ club: (Club, Int)) -> Void", "(inout Element) -> Void", "(League.T) -> Void", "(T) -> U", "(T?) -> U", "(Pair) -> Void", "([Int: Club], Set<Kit>) -> Kit", "((Club) -> Kit) -> Boot", "(Club) -> (Kit) -> Boot", "(Club,) -> Kit"],
  ...["(Club) throws -> Void", "(Club) throws(Never) -> Void", "(Club) throws( Never ) -> Void", "(Club) throws(KitError) -> Void", "(Club) async throws -> Void", "() async -> Club", "(throws) -> Void", "Club -> Kit", "Club throws -> Kit", ") -> Kit", "(Club -> Kit"],
  ...["@escaping (Club) -> Void", "@Sendable @escaping () -> Void", "@MainActor() (Club) -> Void", "@autoclosure () -> Bool", "@autoclosure @escaping () -> Club?", "@escaping @autoclosure () throws -> String", "@autoclosure Club", "((Club) -> Void)?", "((Club) -> Void)!", "(@escaping (Club) -> Void)", "(((Club, Int)) -> Void)?", "@escapingClub", "sending Club", "repeat each Club"],
  ...["Club.Type", "Club .Type", "[Any].Type", "Array<Any>.Type", "[Int : Club].Type?", "Dictionary<Int, Club>.Type", "Optional<Club>.Type", "Club?.Type", "(Club).Type", "(Club, Int).Type", "((Club)).Type", "any Scoring.Type", "(any Scoring).Type", "Scoring.Protocol", "TimeInterval.Type", "Float32.Type", "Float64.Type", "Swift.Int.Type", "Foundation . Date.Type", "SwiftUI.View.Type", "Set<[Any]>.Type", "Set<Array<Any>>.Type", "League . Club.Type", "club.Type", "Self.Type", "League.Self.Type", "Club.Type.Type", "(() -> Void).Type", "[Int: Club: Kit].Type", "Club<Kit.Type", "Optional<Club, Kit>.Type", "Array.Type", "Array<>.Type", ".Type", "[Club.Type]", "Dictionary<Int>.Type", "Swift. Int.Type", "T.Type", "Element.Type", "[T].Type", "[Element]?.Type", "String.Type", "Int.Type", "[String].Type", "[Int].Type", "[Club].Type", "[League.Club].Type", "[Kit].Type", "Result<Club, Kit>.Type"],
];
/** The kinds of arguments that the language has a say on: `nil`, closures, types passed as values, and others. */
const KINDS = ["null", "->0", "->1", "->2!", "int", "+Club", "", "?", ".Type", "String.Type", "Int.Type", "Any.Type", "[Any].Type", "[Int].Type", "[String].Type", "[Club].Type", "[Kit].Type", "[Int:Club].Type", "Club.Type", "League.Club.Type", "[T].Type", "[Element].Type", "Int?.Type", "Double.Type", "Set<[Int]>.Type", "Result<Kit,Club>.Type", "Club<.Type"];
/** What is known of names: which stand for any type, and which the project declares. */
const OPEN = [[], ["T", "Pair", "Club", "String"]];
const OWN = [[], ["Club", "Kit", "Int", "League.Club"]];
/** The types that two overloads write for the closures of a call. */
const CLOSURES = [
  ...["() -> Void", "@escaping () -> Void", "(() -> Void)?", "() -> ()", "() -> ( )", "() -> Swift.Void", "() throws -> Void", "() async -> Void", "() -> Club", "@autoclosure () -> Void", "Club", "(Kit) -> Void"],
  ...["(T) -> Void", "(@escaping (T) -> Void)!", "(T) throws -> Void", "(T) async -> Void", "(T) -> T", "(T) -> U", "(T) -> ()", "(T, U) -> Void", "() -> T", "((T) -> Void", "(T)"],
].map((type) => [type]);
const CLOSURE_LISTS = [[], ["() -> Void", "() -> Void"], ["(Match) -> Void", "(Kit) -> Match"], ["(Kit) -> Void", "() -> Void"], ["() -> Void", "(Kit) -> Void"], ["(Match) -> Void", "() -> Void"], ["() -> Match", "(Match) -> Void"], ["(Kit) -> Match", "(Match) -> Void"]];
const BOXED = ["NSNumber", "NSNumber?", " NSNumber! ", "Foundation.NSNumber", "Foundation.NSString?!", "NSDecimalNumber", "NSString", "NSDate", "NS", "Number", "League.NSNumber", "NSNumber.Kit", "NSNumber ?", ""];
const BOXED_MEMBERS = ["intValue", "uintValue", "int8Value", "uint8Value", "int16Value", "uint16Value", "int32Value", "uint32Value", "int64Value", "uint64Value", "doubleValue", "floatValue", "boolValue", "stringValue", "decimalValue", "length", "integerValue", "longLongValue", "constructor", ""];

export const worlds = [{ files: [{ path: "Kits.swift" }], ask: [["valueTakes", ["swift"], STEPS, FORMS], ["collectionElementOf", ["swift"], [...SHARED_TYPES, ...TYPES], USES], ["valueOf", ["swift"], [...VALUES, ...TYPES], STEPS, FORMS], ["tupleElementsOf", ["swift"], TUPLES], ["overloadTypeKey", ["swift"], DECLARED], ["neverApplied", ["swift"], DECLARED, OWN], ["resultTakes", ["swift"], ["String", "[Club]"]], ["refusesArgument", ["swift"], KINDS, DECLARED], ["refusesArgumentKnowing", ["swift"], KINDS, DECLARED, OPEN, OWN], ["emptyClosurePicks", ["swift"], CLOSURES, CLOSURES], ["emptyClosurePicks", ["swift"], CLOSURE_LISTS.filter((list) => list.length > 1), CLOSURE_LISTS.filter((list) => list.length > 1)], ["emptyClosurePicks", ["swift"], [[]], [[]]], ["libraryMemberResult", ["swift"], BOXED, BOXED_MEMBERS, [null]], ["isFunctionType", ["swift"], TYPES], ["librarySupertypes", ["swift"], LIBRARY_CLASSES], ["libraryPropertyType", ["swift"], LIBRARY_CLASSES, ["view", "tableView", "collectionView", "contentView", "kit", "toString", ""]], ["importKey", ["swiftpm", "cocoapods"], IMPORT_SOURCES]] }];
