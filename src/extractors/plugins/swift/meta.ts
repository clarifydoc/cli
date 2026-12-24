import type { LanguagePluginMeta } from "../../../types/language-plugin.js";
import { extendRegexControlFlow } from "../../shared/control-flow-defaults.js";
import { COMMON_PRIMITIVES } from "../../shared/builtin-types.js";
import { swiftSpec } from "./index.js";
import { swiftPackages } from "./packages.js";
import { SWIFT_VALUE_CONFORMANCES, swiftEmptyClosurePicks, swiftFunctionType, swiftOverloadTypeKey, swiftLibraryMemberResult, swiftRefusesArgument, swiftValueNeverCalled } from "./arg-kinds.js";
import { swiftTupleElements } from "./tuple-elements.js";
import { swiftLibraryPropertyType, swiftLibrarySupertypes } from "./library-types.js";
import { swiftManifest } from "./manifest.js";
import { swiftRequestSchema } from "./request-schema.js";
import { swiftReachability } from "./reachability.js";
import { SwiftEntityExtractor } from "./entities.js";
import { screenClassResolver } from "../shared/screen-classes.js";
import { storyboardNavigationResolver } from "./storyboard-navigation.js";
import { SWIFT_SECURITY_RULES } from "./security-rules.js";

/** UIKit's screen classes: a view controller, by the platform classes a project's own derive from. */
const uikitScreenClasses = screenClassResolver("uikit-screen-classes", ["swift"], new Set([
  "UIViewController", "UITableViewController", "UICollectionViewController", "UIPageViewController",
  "UISplitViewController", "UITabBarController", "UIHostingController",
]), () => "UIKitViewController");

const SWIFT_BUILTINS: ReadonlySet<string> = new Set<string>([
  ...COMMON_PRIMITIVES,
  "Int", "Int8", "Int16", "Int32", "Int64",
  "UInt", "UInt8", "UInt16", "UInt32", "UInt64",
  "Float", "Double", "Bool", "Character",
  "String", "Substring",
  "Array", "Set", "Dictionary",
  "Optional", "Result",
  "Error", "Any", "AnyObject",
  "Void",
]);

export const swiftMeta: LanguagePluginMeta = {
  // Dead-code reachability (see reachability.ts).
  reachability: swiftReachability,
  // Swift: `guard … else { … }` is an early exit, and `repeat { } while` is
  // its do-while.
  regexControlFlow: extendRegexControlFlow([
    { match: /^guard\b\s*(.*?)\s*else\s*\{?\s*$/, type: "if_statement" },
    { match: /^repeat\s*\{?\s*$/, type: "do_statement" },
  ], { quotes: ['"'] }),
  ...swiftManifest,
  regexSpec: swiftSpec,
  securityRules: SWIFT_SECURITY_RULES,
  // `struct League { class Table … }` is `League::Table`, written `League.Table` (see nestedTypeNames in index.ts).
  nestedTypePaths: true,
  nestedTypeSeparator: ".",
  nestedTypesScopeBare: true,
  // Functions and calls read by tree-sitter-swift while the `tree-sitter:swift` feature is on (tree-sitter.ts).
  treeSitter: { grammar: "swift", load: () => import("./tree-sitter.js").then((m) => m.loadSwiftReader()) },
  // The calls are the reader's: only how a declared type compares with an argument (arg-kinds.ts).
  calls: {
    callNodeTypes: new Set<string>(),
    overloadTypeKey: swiftOverloadTypeKey,
    refusesArgument: swiftRefusesArgument,
    emptyClosurePicks: swiftEmptyClosurePicks,
    libraryMemberResult: swiftLibraryMemberResult,
    convertingMembers: new Set(["rawValue"]),
    closureFitsFunctionalTypes: "functions",
    isFunctionType: swiftFunctionType,
    callableMembers: ["callAsFunction", "dynamicallyCall"],
    valueConformances: SWIFT_VALUE_CONFORMANCES,
    undeclaredTypesUnknown: true,
    // `squad(3)` on a property `squad` of a type that declares it.
    resultApplication: { members: ["callAsFunction", "dynamicallyCall"], never: swiftValueNeverCalled },
  },
  knownPackages: swiftPackages,
  builtinTypes: SWIFT_BUILTINS,
  // `var club: Optional<Club>` is the `Club?` spelled long: `club?.save()` and `club!.save()` reach `Club.save`.
  transparentTypeWrappers: ["Optional"],
  // `NSMutableAttributedString` → `NSAttributedString`, `UIButton` → `UIControl`, `UIView`: a project extension of a
  // superclass serves the subclass (library-types.ts).
  librarySupertypes: swiftLibrarySupertypes,
  // `view` of a `UIViewController` subclass is a `UIView`.
  libraryPropertyType: swiftLibraryPropertyType,
  // `let (club, player) = load()` over a declared `(Club, Player)` / `(club: Club, player: Player)`.
  tupleElementsOf: swiftTupleElements,
  requestSchema: swiftRequestSchema,
  // SwiftData @Model and Core Data NSManagedObject classes (see entities.ts).
  entities: new SwiftEntityExtractor(),
  // UIViewController subclasses are screens (shared/screen-classes.ts).
  routeResolvers: [uikitScreenClasses, storyboardNavigationResolver],
};
