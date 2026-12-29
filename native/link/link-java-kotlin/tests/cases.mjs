import { FILES } from "../../link-plugins/tests/answers.mjs";
import { ADVICE } from "./advice.mjs";
import { MANIFESTS } from "./manifests.mjs";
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

/** Classes of the library that are no exceptions: at the top, inside and at the end of a chain, one with two of them above it. */
const LIBRARY_TYPES = [
  ...["Closeable", "InputStream", "FilterInputStream", "BufferedInputStream", "DataInputStream", "PushbackInputStream", "GZIPInputStream", "ZipInputStream", "ByteArrayInputStream", "FileInputStream", "ObjectInputStream", "SequenceInputStream"],
  ...["OutputStream", "FilterOutputStream", "BufferedOutputStream", "DataOutputStream", "PrintStream", "GZIPOutputStream", "ZipOutputStream", "ByteArrayOutputStream", "FileOutputStream", "ObjectOutputStream"],
  ...["Reader", "BufferedReader", "LineNumberReader", "InputStreamReader", "FileReader", "StringReader", "CharArrayReader", "Writer", "BufferedWriter", "OutputStreamWriter", "FileWriter", "StringWriter", "PrintWriter"],
  ...["Collection", "List", "ArrayList", "LinkedList", "Vector", "Stack", "Set", "SortedSet", "NavigableSet", "HashSet", "LinkedHashSet", "TreeSet", "Queue", "Deque", "ArrayDeque", "PriorityQueue", "SortedMap", "NavigableMap", "ConcurrentMap", "HashMap", "LinkedHashMap", "TreeMap", "ConcurrentHashMap", "Map", "Iterable", "AutoCloseable"],
];
/** Classes whose methods are listed, and values of them as declared; the members of each and near misses. */
const LIBRARY_VALUES = [
  ...["", "Number", "Integer", "Long", "Short", "Byte", "Float", "Double", "BigDecimal", "BigInteger", "Boolean", "Character", "ResultSet", "CallableStatement", "Blob", "Clob", "NClob", "String", "java.lang.String", "Path", "File", "Class", "Class<Club>", "Throwable", "IOException", "SQLException", "ProcessBuilder", "Process", "Club", "a b"],
  ...["List", "List<Club>", "List<String>?", "ArrayList<? extends Club>", "Set<Club>", "Vector<Club, Boot>", "Map<Boot, Club>", "ConcurrentHashMap<Boot, List<Club>>", "Map<Boot>", "Optional<Club>", "Optional", "Stream<Club>", "Stream<Club, Boot>", "Queue<Club>", "LinkedList<Club>", "Box<Club>", "Box<Boot, Club>", "Club[]", "List<?>", "List<? extends >", "Map<Boot, ? super >"],
];
const MEMBERS = [
  ...["toString", "hashCode", "equals", "getClass", "constructor", "", "intValue", "longValue", "floatValue", "doubleValue", "shortValue", "byteValue", "booleanValue", "charValue"],
  ...["getString", "getNString", "getInt", "getLong", "getShort", "getByte", "getDouble", "getFloat", "getBoolean", "wasNull", "getBytes", "getBinaryStream", "getAsciiStream", "getCharacterStream", "getNCharacterStream", "getBlob", "getClob", "getTime", "getTimestamp", "getBigDecimal", "getSubString", "length", "position"],
  ...["concat", "intern", "repeat", "replace", "replaceAll", "replaceFirst", "strip", "substring", "toLowerCase", "toUpperCase", "trim", "codePointAt", "compareTo", "indexOf", "lastIndexOf", "contains", "endsWith", "equalsIgnoreCase", "isBlank", "isEmpty", "matches", "startsWith", "charAt", "toCharArray", "split"],
  ...["getFileName", "getParent", "getRoot", "normalize", "relativize", "resolve", "resolveSibling", "toAbsolutePath", "toRealPath", "toFile", "toUri", "getAbsolutePath", "getName", "getPath", "getAbsoluteFile", "getParentFile", "toPath", "toURI", "getCanonicalName", "getPackageName", "getSimpleName", "getTypeName"],
  ...["getLocalizedMessage", "getMessage", "getCause", "inheritIO", "start", "getErrorStream", "getInputStream", "getOutputStream", "destroyForcibly", "exitValue", "directory"],
  ...["get", "getOrDefault", "keySet", "values", "orElse", "orElseGet", "orElseThrow", "filter", "sorted", "distinct", "limit", "skip", "peek", "takeWhile", "dropWhile", "parallel", "sequential", "map", "findFirst", "findAny", "find", "toList", "stream", "parallelStream", "getFirst", "getLast", "subList"],
];
const STATIC_OWNERS = ["String", "Integer", "Long", "Double", "Float", "Boolean", "Paths", "Path", "Files", "Arrays", "Collections", "List", "Set", "Map", "URI", "UUID", "Time", "Timestamp", "BigDecimal", "BigInteger", "Class", "Duration", "Instant", "LocalDate", "LocalDateTime", "LocalTime", "OffsetDateTime", "Period", "ZonedDateTime", "Club", "toString", ""];
const STATIC_MEMBERS = [
  ...["copyValueOf", "format", "join", "valueOf", "parseInt", "parseLong", "parseDouble", "parseBoolean", "toBinaryString", "toHexString", "toOctalString", "toString", "get", "of", "asList", "copyOf", "ofEntries", "create", "fromString", "randomUUID", "forName", "constructor", ""],
  ...["newInputStream", "newOutputStream", "newBufferedReader", "newBufferedWriter", "readString", "readAllBytes", "readAllLines", "createDirectories", "createDirectory", "createFile", "createTempDirectory", "createTempFile"],
  ...["emptyList", "nCopies", "singletonList", "synchronizedList", "unmodifiableList", "emptySet", "singleton", "synchronizedSet", "unmodifiableSet", "emptyMap", "singletonMap", "synchronizedMap", "unmodifiableMap", "unmodifiableCollection"],
  ...["ofSeconds", "ofX1_", "of1", "ofseconds", "ofSéc", "off", "parse", "parseX", "now", "from", "between", "ofClub\n"],
];
/** Arguments that are chains of calls: a getter at the end, a factory, and near misses of each. */
const CHAINS = [
  ...[".cs.getTime(12)", ".cs.getTime()", ".row.cup.getBlob(1)", ".$row.getX(1, a)", ".cs.gettime(1)", ".cs.get(1)", ".getTime(12)", "cs.getTime(12)", ".cs.getTime(at(1))", ".cs.getTime(1).x", ".cs.getTime", ".cs(1).getTime(2)", ".cs.getTime(\n1)", ".cs.getTime(1)\n"],
  ...['.Time.valueOf("")', ".Club.of(1)", ".Club.from(kit)", ".Club.parse()", ".Club.parseText(1)", ".Club.parsetext(1)", ".Club.parse_all(1)", ".club.of(1)", ".Club.offer(1)", ".Kit.Club.of(1)", ".Club.of(at(1))", ".Kit.getClub(1)", "", "null", "+Club"],
];

export const worlds = [
  ADVICE,
  MANIFESTS,
  { files: [{ path: "Kits.java" }, { path: "Kits.kt" }], ask: [["valueTakes", ["java", "kotlin"], STEPS, FORMS], ["collectionElementOf", ["java", "kotlin"], [...SHARED_TYPES, ...TYPES], USES], ["valueOf", ["java", "kotlin"], [...VALUES, ...TYPES], STEPS, FORMS], ["tupleElementsOf", ["kotlin"], TUPLES], ["overloadTypeKey", ["java", "kotlin"], [...DECLARED, ...FUNCTIONAL]], ["valueForm", ["java"], DECLARED], ["valueSupertypes", ["java", "kotlin"], KEYS], ["refusesArgument", ["java", "kotlin"], KEYS, DECLARED], ["libraryAncestors", ["java", "kotlin"], [...LIBRARY_CLASSES, ...LIBRARY_TYPES]], ["handedArguments", ["java"], [...SHARED_TYPES, ...TYPES, ...LIBRARY_VALUES, "Page<Club>", "Slice<Club>", "ListIterator<Club>", "BlockingQueue<Club>", "Map<Boot, Club, Kit>"]], ["resultTypeHint", ["java", "kotlin"], CHAINS], ["libraryMemberResult", ["java"], LIBRARY_VALUES, MEMBERS, [null]], ["libraryStaticResult", ["java"], STATIC_OWNERS, STATIC_MEMBERS]] },
  { files: [{ path: "Keepers.java", classes: SERVICE_CLASSES }, { path: "Keepers.kt", classes: SERVICE_CLASSES }], ask: [["grpcServiceOf", FILES]] },
];
