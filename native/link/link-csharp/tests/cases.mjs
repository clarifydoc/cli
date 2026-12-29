import { FILES } from "../../link-plugins/tests/answers.mjs";
import { IMPORT_SOURCES } from "../../link-plugins/tests/import-sources.mjs";
import { SERVICE_CLASSES } from "../../link-plugins/tests/service-classes.mjs";
import { MEDIATOR } from "./mediator.mjs";
import { JOBS } from "./jobs.mjs";
import { SCANS } from "./scans.mjs";
import { WINDOWS } from "./windows.mjs";
import { FORMS, SHARED_TYPES, STEPS, TUPLES, VALUES } from "../../link-plugins/tests/written-types.mjs";

/** Declared types: keywords and their structs, delegates, arrays, nullable ones and near misses. */
const DECLARED = [
  ...["", "->1", "->", "int", "Int32", "System.Int32", "long", "Int64", "short", "Int16", "byte", "Byte", "float", "Single", "double", "Double", "char", "Char", "bool", "Boolean", "boolean", "string", "String", "System.String", "object", "Object", "decimal", "Decimal", "toString", "constructor", "uint"],
  ...["int?", "int ? ", "int??", "string?", "Club?", "Club", "league.Club", "Club<Kit>", "league.Club<Kit, Boot>?", "int[]", "int[,]", "int[][,,]", "int[]?", "string []", "List<int>[]", "Club[]", "[]", "[,]", "Club]", "Club[,", "Club[1]", "Dictionary<string, Club>"],
  ...["Action", "Action<Club>", "Action<Club, Kit>", "Action<Club, Dictionary<string, Kit>>", "System.Action<(Club, Kit)>", "Action<>", "Action<Club,>", "Action<Club, Kit", "Action<Club", "Action<Club>>", "Func", "Func<bool>", "Func<Club, bool>", "Func<Club, Task<Kit>>?", "Func<>", "Predicate<Club>", "Predicate", "Predicate<Club, Kit>"],
  ...["Expression<Func<Club, bool>>", "System.Linq.Expressions.Expression<Action<Club>>", "Expression", "Expression<Club>", "Expression<Club, Kit>", "Expression<System.String>", "Action[]", "Func<Club, bool>[]"],
];
const KEYS = ["null", "int", "string", "[]", "->1", "?", "Club", ""];
const COLLECTIONS = ["List", "IList", "IEnumerable", "ICollection", "IReadOnlyList", "IReadOnlyCollection", "HashSet", "ISet", "IReadOnlySet", "Queue", "Stack", "Collection", "ObservableCollection", "IQueryable", "IOrderedEnumerable", "IOrderedQueryable", "ImmutableList", "ImmutableArray", "ImmutableHashSet", "SortedSet", "LinkedList", "IAsyncEnumerable", "ReadOnlyCollection", "ConcurrentBag", "ConcurrentQueue", "ConcurrentStack", "Span", "ReadOnlySpan", "Memory", "ReadOnlyMemory", "Squad", "Dictionary"].map((name) => `${name}<Club>`);
const EXCEPTIONS = ["Exception", "Club", "AuthenticationException", "toString", "", "SystemException", "ApplicationException", "AggregateException", "ArgumentException", "ArgumentNullException", "ArgumentOutOfRangeException", "InvalidOperationException", "ObjectDisposedException", "NotSupportedException", "PlatformNotSupportedException", "NotImplementedException", "NullReferenceException", "IndexOutOfRangeException", "FormatException", "UriFormatException", "InvalidCastException", "ArithmeticException", "OverflowException", "DivideByZeroException", "TimeoutException", "OperationCanceledException", "TaskCanceledException", "UnauthorizedAccessException", "OutOfMemoryException", "StackOverflowException", "InvalidProgramException", "KeyNotFoundException", "TargetInvocationException", "ThreadInterruptedException", "IOException", "FileNotFoundException", "DirectoryNotFoundException", "PathTooLongException", "EndOfStreamException", "FileLoadException", "InvalidDataException", "HttpRequestException", "WebException", "ExternalException", "Win32Exception", "SocketException", "InvalidEnumArgumentException", "DbException", "DataException", "XmlException", "SecurityException", "CryptographicException", "SerializationException", "RegexMatchTimeoutException"];

export const worlds = [
  ...MEDIATOR,
  SCANS,
  ...JOBS,
  ...WINDOWS,
  { files: [{ path: "Kits.cs" }], ask: [["valueTakes", ["csharp"], STEPS, FORMS], ["collectionElementOf", ["csharp"], SHARED_TYPES, [null]], ["valueOf", ["csharp"], VALUES, STEPS, FORMS], ["tupleElementsOf", ["csharp"], TUPLES], ["overloadTypeKey", ["csharp"], DECLARED], ["refusesArgument", ["csharp"], KEYS, DECLARED], ["handedArguments", ["csharp"], [...SHARED_TYPES, ...COLLECTIONS, "System.Collections.List<Club>?", "List<Club, Kit>", "Dictionary<string, Club>"]], ["libraryAncestors", ["csharp"], EXCEPTIONS], ["importKey", ["nuget"], IMPORT_SOURCES]] },
  { files: [{ path: "Keepers.cs", classes: SERVICE_CLASSES }], ask: [["grpcServiceOf", FILES]] },
];
