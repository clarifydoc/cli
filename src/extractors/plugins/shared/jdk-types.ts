import { genericParts } from "./element-chain.js";
import { jvmLibraryAncestors } from "./jvm-library-ancestors.js";
import { ownValue } from "../../shared/own-value.js";

/**
 * What Java states of the JDK's own types: their supertypes (`calls.libraryAncestors`) and what their methods return
 * (`calls.libraryMemberResult`, `calls.libraryStaticResult`), so an overload argument that is a JDK call or construction
 * (`rs.getBinaryStream(1)`, `Path.of(name)`, `new StringReader(text)`) has a type. Only methods whose every overload
 * returns the one type are listed; a class the project declares under one of the names is never asked about.
 */

/** Supertypes by class, nearest first; a class of the table named here brings its own along. */
const DIRECT_SUPERTYPES: Readonly<Record<string, readonly string[]>> = {
  Closeable: ["AutoCloseable"],
  // java.io, java.util.zip
  InputStream: ["Closeable"],
  FilterInputStream: ["InputStream"],
  BufferedInputStream: ["FilterInputStream"],
  DataInputStream: ["FilterInputStream"],
  PushbackInputStream: ["FilterInputStream"],
  GZIPInputStream: ["FilterInputStream"],
  ZipInputStream: ["FilterInputStream"],
  ByteArrayInputStream: ["InputStream"],
  FileInputStream: ["InputStream"],
  ObjectInputStream: ["InputStream"],
  SequenceInputStream: ["InputStream"],
  OutputStream: ["Closeable"],
  FilterOutputStream: ["OutputStream"],
  BufferedOutputStream: ["FilterOutputStream"],
  DataOutputStream: ["FilterOutputStream"],
  PrintStream: ["FilterOutputStream"],
  GZIPOutputStream: ["FilterOutputStream"],
  ZipOutputStream: ["FilterOutputStream"],
  ByteArrayOutputStream: ["OutputStream"],
  FileOutputStream: ["OutputStream"],
  ObjectOutputStream: ["OutputStream"],
  Reader: ["Closeable"],
  BufferedReader: ["Reader"],
  LineNumberReader: ["BufferedReader"],
  InputStreamReader: ["Reader"],
  FileReader: ["InputStreamReader"],
  StringReader: ["Reader"],
  CharArrayReader: ["Reader"],
  Writer: ["Closeable"],
  BufferedWriter: ["Writer"],
  OutputStreamWriter: ["Writer"],
  FileWriter: ["OutputStreamWriter"],
  StringWriter: ["Writer"],
  PrintWriter: ["Writer"],
  // java.util
  Collection: ["Iterable"],
  List: ["Collection"],
  ArrayList: ["List"],
  LinkedList: ["List", "Deque"],
  Vector: ["List"],
  Stack: ["Vector"],
  Set: ["Collection"],
  SortedSet: ["Set"],
  NavigableSet: ["SortedSet"],
  HashSet: ["Set"],
  LinkedHashSet: ["HashSet"],
  TreeSet: ["NavigableSet"],
  Queue: ["Collection"],
  Deque: ["Queue"],
  ArrayDeque: ["Deque"],
  PriorityQueue: ["Queue"],
  SortedMap: ["Map"],
  NavigableMap: ["SortedMap"],
  ConcurrentMap: ["Map"],
  HashMap: ["Map"],
  LinkedHashMap: ["HashMap"],
  TreeMap: ["NavigableMap"],
  ConcurrentHashMap: ["ConcurrentMap"],
};

const ANCESTORS: ReadonlyMap<string, readonly string[]> = new Map(
  Object.keys(DIRECT_SUPERTYPES).map((name): [string, readonly string[]] => {
    const out = [...ownValue(DIRECT_SUPERTYPES, name)!];
    for (let i = 0; i < out.length; i++) for (const up of ownValue(DIRECT_SUPERTYPES, out[i]!) ?? []) if (!out.includes(up)) out.push(up);
    return [name, Object.freeze(out)];
  }),
);

/** The supertypes of a JDK exception, stream, reader, writer or collection by simple name, nearest first; undefined for any other name. */
export function javaLibraryAncestors(name: string): readonly string[] | undefined {
  return jvmLibraryAncestors(name) ?? ANCESTORS.get(name);
}

/** `String: "trim strip"`: the methods returning the type, by class. */
type Results = Readonly<Record<string, string>>;
const lookup = (table: Readonly<Record<string, Results>>): ReadonlyMap<string, ReadonlyMap<string, string>> =>
  new Map(Object.entries(table).map(([owner, results]) => [owner, new Map(Object.entries(results).flatMap(([type, names]) => names.split(" ").map((n): [string, string] => [n, type])))]));

const ROW_GETTERS: Results = {
  String: "getString getNString", int: "getInt", long: "getLong", short: "getShort", byte: "getByte", double: "getDouble", float: "getFloat",
  boolean: "getBoolean wasNull", "byte[]": "getBytes", InputStream: "getBinaryStream getAsciiStream", Reader: "getCharacterStream getNCharacterStream",
  Blob: "getBlob", Clob: "getClob", Time: "getTime", Timestamp: "getTimestamp", BigDecimal: "getBigDecimal",
};
const CLOB: Results = { Reader: "getCharacterStream", InputStream: "getAsciiStream", String: "getSubString", long: "length position" };

const NUMBER: Results = { int: "intValue", long: "longValue", float: "floatValue", double: "doubleValue", short: "shortValue", byte: "byteValue" };

const INSTANCE = lookup({
  Number: NUMBER,
  Integer: NUMBER,
  Long: NUMBER,
  Short: NUMBER,
  Byte: NUMBER,
  Float: NUMBER,
  Double: NUMBER,
  BigDecimal: NUMBER,
  BigInteger: NUMBER,
  Boolean: { boolean: "booleanValue" },
  Character: { char: "charValue" },
  ResultSet: ROW_GETTERS,
  CallableStatement: ROW_GETTERS,
  Blob: { InputStream: "getBinaryStream", "byte[]": "getBytes", long: "length position" },
  Clob: CLOB,
  NClob: CLOB,
  String: {
    String: "concat intern repeat replace replaceAll replaceFirst strip substring toLowerCase toUpperCase trim",
    int: "codePointAt compareTo indexOf lastIndexOf length", boolean: "contains endsWith equalsIgnoreCase isBlank isEmpty matches startsWith",
    char: "charAt", "char[]": "toCharArray", "byte[]": "getBytes", "String[]": "split",
  },
  Path: { Path: "getFileName getParent getRoot normalize relativize resolve resolveSibling toAbsolutePath toRealPath", File: "toFile", URI: "toUri" },
  File: { String: "getAbsolutePath getName getParent getPath", File: "getAbsoluteFile getParentFile", Path: "toPath", URI: "toURI" },
  Class: { String: "getCanonicalName getName getPackageName getSimpleName getTypeName" },
  Throwable: { String: "getLocalizedMessage getMessage", Throwable: "getCause" },
  ProcessBuilder: { ProcessBuilder: "inheritIO", Process: "start" },
  Process: { InputStream: "getErrorStream getInputStream", OutputStream: "getOutputStream", Process: "destroyForcibly", int: "exitValue" },
});

/** The methods whose overload with arguments alone returns the type: `builder.directory()` gives the folder. */
const INSTANCE_WITH_ARGUMENTS = lookup({
  ProcessBuilder: { ProcessBuilder: "command directory redirectError redirectErrorStream redirectInput redirectOutput" },
});

const NUMBER_TEXT = "toBinaryString toHexString toOctalString toString";
const STATIC = lookup({
  String: { String: "copyValueOf format join valueOf" },
  Integer: { int: "parseInt", Integer: "valueOf", String: NUMBER_TEXT },
  Long: { long: "parseLong", Long: "valueOf", String: NUMBER_TEXT },
  Double: { double: "parseDouble", Double: "valueOf" },
  Boolean: { boolean: "parseBoolean", Boolean: "valueOf" },
  Paths: { Path: "get" },
  Path: { Path: "of" },
  Files: {
    InputStream: "newInputStream", OutputStream: "newOutputStream", BufferedReader: "newBufferedReader", BufferedWriter: "newBufferedWriter",
    String: "readString", "byte[]": "readAllBytes", "List<String>": "readAllLines", Path: "createDirectories createDirectory createFile createTempDirectory createTempFile",
  },
  Arrays: { List: "asList" },
  Collections: {
    List: "emptyList nCopies singletonList synchronizedList unmodifiableList", Set: "emptySet singleton synchronizedSet unmodifiableSet",
    Map: "emptyMap singletonMap synchronizedMap unmodifiableMap", Collection: "unmodifiableCollection",
  },
  List: { List: "copyOf of" },
  Set: { Set: "copyOf of" },
  Map: { Map: "copyOf of ofEntries" },
  URI: { URI: "create" },
  UUID: { UUID: "fromString randomUUID" },
  Time: { Time: "valueOf" },
  Timestamp: { Timestamp: "valueOf" },
  BigDecimal: { BigDecimal: "valueOf" },
  BigInteger: { BigInteger: "valueOf" },
  Class: { Class: "forName" },
});
/** The `java.time` values, whose factories (`of…`, `parse`, `now`, `from`) each give the class itself. */
const TIME_VALUES: ReadonlySet<string> = new Set(["Duration", "Instant", "LocalDate", "LocalDateTime", "LocalTime", "OffsetDateTime", "Period", "ZonedDateTime"]);
const TIME_FACTORY = /^(?:of(?:[A-Z]\w*)?|parse|now|from|between)$/;

/** `Object`'s own methods, whose result no class may change. */
const OF_ANY_OBJECT: ReadonlyMap<string, string> = new Map([["toString", "String"], ["hashCode", "int"], ["equals", "boolean"], ["getClass", "Class"]]);

/** What a method of a JDK value returns, `type` as declared (`List<String>` asked for `get` is a `String`); `Object`'s own methods for any receiver, an unknown one (`""`) too. */
export function javaLibraryMemberResult(type: string, member: string): string | null {
  const universal = OF_ANY_OBJECT.get(member);
  if (universal) return universal;
  const of = genericParts(type);
  if (!of) return null;
  const own = INSTANCE.get(of.name)?.get(member) ?? (jvmLibraryAncestors(of.name)?.includes("Serializable") ? INSTANCE.get("Throwable")!.get(member) : undefined);
  return own ?? containerResult(of.name, of.args, member);
}

/** One call of a chain: the method, and whether it passes arguments. */
export interface ChainCall {
  name: string;
  args: boolean;
}

/**
 * The JDK classes a chain of calls goes through from a value of class `owner`, that one first and the result's last
 * (`new ProcessBuilder(cmd).start()`: `ProcessBuilder`, `Process`); null where a call has no stated result that is a class. What a
 * type argument would decide (`list.get(0)`) is no JDK class: `owner` comes without them.
 */
export function javaLibraryChain(owner: string, calls: readonly ChainCall[]): string[] | null {
  const through = [owner];
  for (const call of calls) {
    const last = through[through.length - 1]!;
    const result = (call.args ? INSTANCE_WITH_ARGUMENTS.get(last)?.get(call.name) : undefined) ?? javaLibraryMemberResult(last, call.name);
    if (!result || !/^[A-Z]\w*$/.test(result)) return null;
    through.push(result);
  }
  return through;
}

/** What a static method of a JDK class returns (`Paths.get(name)` is a `Path`). */
export function javaLibraryStaticResult(owner: string, member: string): string | null {
  return STATIC.get(owner)?.get(member) ?? (TIME_VALUES.has(owner) && TIME_FACTORY.test(member) ? owner : null);
}

const STREAM_KEEPS: ReadonlySet<string> = new Set(["filter", "sorted", "distinct", "limit", "skip", "peek", "takeWhile", "dropWhile", "parallel", "sequential"]);

/** A collection's, map's, stream's or `Optional`'s element or view, by the type arguments it is declared with. */
function containerResult(name: string, args: readonly string[], member: string): string | null {
  const [first, second] = args;
  if (!first) return null;
  const is = (kind: string): boolean => name === kind || !!ANCESTORS.get(name)?.includes(kind);
  if (args.length === 2 && is("Map")) {
    if (member === "get" || member === "getOrDefault") return second!;
    if (member === "keySet") return `Set<${first}>`;
    return member === "values" ? `Collection<${second!}>` : null;
  }
  if (args.length !== 1) return null;
  if (name === "Optional") return /^(?:get|orElse|orElseGet|orElseThrow)$/.test(member) ? first : null;
  if (name === "Stream") {
    if (STREAM_KEEPS.has(member)) return `Stream<${first}>`;
    if (/^find(?:First|Any)$/.test(member)) return `Optional<${first}>`;
    return member === "toList" ? `List<${first}>` : null;
  }
  if (!is("Collection")) return null;
  if (member === "stream" || member === "parallelStream") return `Stream<${first}>`;
  if (member === "get" || member === "getFirst" || member === "getLast") return is("List") ? first : null;
  return member === "subList" && is("List") ? `List<${first}>` : null;
}
