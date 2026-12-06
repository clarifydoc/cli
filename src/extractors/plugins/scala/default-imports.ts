/**
 * The classes Scala names with no import: every file has `java.lang.*`, `scala.*` (with the aliases its package object
 * states: `List`, `Seq`, `Either`, `Left`, `Right`, `Vector`) and `scala.Predef.*` (`Map`, `Set`, `String`). Only the names a
 * project class nested in another is likely to share (`Option`, `Some`, `Tuple2`, `Either`, `Range`) matter for
 * the linker; an unlisted name keeps today's reading. Leaf data (the manifest imports it).
 */
export const SCALA_DEFAULT_IMPORTED_CLASSES: ReadonlySet<string> = new Set([
  // scala
  "Any", "AnyRef", "AnyVal", "Nothing", "Null", "Unit", "Boolean", "Byte", "Short", "Char", "Int", "Long", "Float", "Double",
  "Array", "Option", "Some", "None", "Either", "Left", "Right", "List", "Nil", "Seq", "IndexedSeq", "Vector", "LazyList",
  "Iterable", "Iterator", "Traversable", "Range", "BigInt", "BigDecimal", "Ordering", "Ordered", "Numeric", "Product", "Serializable",
  "Function", "Function0", "Function1", "Function2", "PartialFunction", "Tuple1", "Tuple2", "Tuple3", "Equals", "Enumeration",
  "Symbol", "Console", "StringBuilder", "Throwable", "Exception", "Error", "RuntimeException", "NotImplementedError",
  "Stream", "Fractional", "Integral", "Dynamic",
  // scala.Predef
  "Map", "Set", "String", "Manifest",
  // java.lang
  "Object", "Class", "Thread", "Runnable", "Process", "ProcessBuilder", "Runtime", "System", "Math", "StrictMath", "Integer",
  "Void", "Record", "AutoCloseable", "StringBuffer", "ThreadLocal", "ClassLoader", "Package", "Module", "StackTraceElement",
  "InterruptedException", "IllegalArgumentException", "IllegalStateException", "UnsupportedOperationException",
  "IndexOutOfBoundsException", "NullPointerException", "NumberFormatException", "ArithmeticException", "ClassCastException",
  "Override", "FunctionalInterface", "SafeVarargs", "SuppressWarnings",
]);
