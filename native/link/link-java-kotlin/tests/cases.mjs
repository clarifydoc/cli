import { FILES } from "../../link-plugins/tests/answers.mjs";
import { SERVICE_CLASSES } from "../../link-plugins/tests/service-classes.mjs";
import { FORMS, SHARED_TYPES, STEPS, TUPLES, USES, VALUES } from "../../link-plugins/tests/written-types.mjs";

/** Wrappers of one value and of streams, with bounds and packages; near misses of each. */
const TYPES = [
  ...["Mono<Club>", "Flux<Club>", "CompletableFuture<Club>", "CompletionStage<Club>", "Optional<Club>", "Stream<Club>", "Deferred<Club>", "Flow<Club>", "Box<Club>", "reactor.core.publisher.Mono<Club>", ".Mono<Club>", "1x.Mono<Club>", " Mono <Club> ? ", "Mono<Club>??"],
  ...["Mono<? extends Club>", "Mono<?super Club>", "Mono<? extendsClub>", "Mono<?>", "Mono<out Club>", "Mono<outClub>", "Mono<out\nClub>", "Mono<in Club>", "Mono<List<Club>>", "Mono<Club?>", "Mono<Club, Boot>", "Mono<league.Club>", "Mono<>", "Mono< Club >", "List<? extends Club>", "MutableList<out Club>"],
];

/** Declared types: values and their boxes, arrays, annotations, nullable ones and functions. */
const DECLARED = [
  ...["", "->1", "->", "int", "Integer", "Int", "long", "Long", "short", "Short", "byte", "Byte", "float", "Float", "double", "Double", "char", "Character", "Char", "boolean", "Boolean", "String", "java.lang.String", "Object", "Any", "Any?", "Int?", "Int??", "Int? ", "String?", "Unit", "kotlin.Unit"],
  ...["int[]", "int [ ]", "int[][]", "int...", "String...", "String[]...", "Integer[]", "List<Club>[]", "Club[]?", "[]", "...", "?", "Club", "league.Club", "Club<X>", "league.Club<X, Y>", "Map.Entry<Club, Boot>", "Club<X>?", "toString", "constructor", "Clüb"],
  ...["@Nullable Club", "@NotNull String", "@Size(max = 11) int", "@league.Kit(a = \"b\") @Nullable Integer", "@Kit", "@Size(max = 11", "@ Club", "Club @Nullable []"],
  ...["(Club) -> Unit", "() -> Unit", "() -> Club", "(Club, Boot) -> Boolean", "(Map<Club, Boot>, Int) -> Unit", "((Club) -> Unit)?", "(() -> Unit)?", "suspend (Club) -> Int", "suspend () -> Unit", "Club.(Boot) -> Unit", "league.Club<X>.() -> Club", "(Club)->Unit", "( ) -> Unit ", "(club: Club) -> Unit?", "((Club) -> Unit) -> Unit", "() -> () -> Unit", "(Club,\nBoot,) -> Unit", "(Club) ->\nUnit", "(Club) - > Unit", "Club -> Unit"],
];
const NUMBERS = ["", "Int", "Long", "Double", "Boolean", "Obj", "ObjInt", "To", "ToInt", "ToLong", "IntTo", "IntToLong", "DoubleToInt", "ToIntBi", "IntBi", "Bi", "Float"];
const FUNCTIONAL = ["Runnable", "Callable", "Supplier", "Consumer", "Predicate", "UnaryOperator", "BinaryOperator", "Function", ""].flatMap((name) => NUMBERS.map((number) => number + name)).filter(Boolean);
const KEYS = ["null", "int", "long", "short", "byte", "float", "double", "char", "boolean", "string", "object", "[]", "->1", "?", "Club", "toString", ""];
/** Classes of the library near `Throwable` and far from it, one with an interface of its own, and names that the table leaves out. */
const LIBRARY_CLASSES = ["Throwable", "Exception", "Error", "IOException", "NumberFormatException", "UnknownHostException", "SQLException", "SQLWarning", "DataTruncation", "SQLTimeoutException", "SAXParseException", "TimeoutException", "ConnectException", "Club", "toString", ""];

export const worlds = [
  { files: [{ path: "Kits.java" }, { path: "Kits.kt" }], ask: [["valueTakes", ["java", "kotlin"], STEPS, FORMS], ["collectionElementOf", ["java", "kotlin"], [...SHARED_TYPES, ...TYPES], USES], ["valueOf", ["java", "kotlin"], [...VALUES, ...TYPES], STEPS, FORMS], ["tupleElementsOf", ["kotlin"], TUPLES], ["overloadTypeKey", ["java", "kotlin"], [...DECLARED, ...FUNCTIONAL]], ["valueForm", ["java"], DECLARED], ["valueSupertypes", ["java", "kotlin"], KEYS], ["refusesArgument", ["kotlin"], KEYS, DECLARED], ["libraryAncestors", ["kotlin"], LIBRARY_CLASSES]] },
  { files: [{ path: "Keepers.java", classes: SERVICE_CLASSES }, { path: "Keepers.kt", classes: SERVICE_CLASSES }], ask: [["grpcServiceOf", FILES]] },
];
