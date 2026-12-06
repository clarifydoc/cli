/**
 * The classes Kotlin names with no import: every file has `kotlin.*`, `kotlin.annotation.*`, `kotlin.collections.*`,
 * `kotlin.comparisons.*`, `kotlin.io.*`, `kotlin.ranges.*`, `kotlin.sequences.*`, `kotlin.text.*`, `java.lang.*` and
 * `kotlin.jvm.*`. Only the names a project class nested in another is likely to share (`Result`, `Pair`, `Lazy`,
 * `Sequence`) matter for the linker; an unlisted name keeps today's reading. Leaf data (the manifest imports it).
 */
export const KOTLIN_DEFAULT_IMPORTED_CLASSES: ReadonlySet<string> = new Set([
  // kotlin
  "Any", "Unit", "Nothing", "String", "Char", "Boolean", "Byte", "Short", "Int", "Long", "Float", "Double", "Number", "Array",
  "Pair", "Triple", "Result", "Lazy", "Comparable", "Throwable", "Exception", "Error", "RuntimeException", "Enum", "Annotation",
  "CharSequence", "Function", "Deprecated", "Suppress", "UByte", "UShort", "UInt", "ULong", "Cloneable", "Throws", "Volatile",
  "Synchronized", "Transient", "Strictfp", "Metadata", "DeprecationLevel", "LazyThreadSafetyMode", "NotImplementedError",
  "IllegalArgumentException", "IllegalStateException", "UnsupportedOperationException", "IndexOutOfBoundsException",
  "ArithmeticException", "ClassCastException", "NullPointerException", "ConcurrentModificationException",
  "NoSuchElementException", "AssertionError", "OutOfMemoryError", "StackOverflowError", "NumberFormatException",
  // kotlin.collections
  "List", "MutableList", "Map", "MutableMap", "Set", "MutableSet", "Collection", "MutableCollection", "Iterable",
  "MutableIterable", "Iterator", "MutableIterator", "ListIterator", "MutableListIterator", "ArrayList", "HashMap",
  "HashSet", "LinkedHashMap", "LinkedHashSet", "RandomAccess", "IndexedValue", "Grouping", "AbstractList", "AbstractMap",
  "AbstractSet", "AbstractCollection", "ArrayDeque",
  // kotlin.ranges, kotlin.sequences, kotlin.text
  "IntRange", "LongRange", "CharRange", "IntProgression", "LongProgression", "CharProgression", "ClosedRange", "Sequence",
  "SequenceScope", "StringBuilder", "Regex", "RegexOption", "MatchResult", "MatchGroup", "Charsets", "Appendable",
  "CharCategory", "Typography", "Readable",
  // java.lang
  "Object", "Class", "Thread", "Runnable", "Process", "ProcessBuilder", "Runtime", "System", "Math", "StrictMath", "Integer",
  "Void", "Record", "AutoCloseable", "Iterable", "StringBuffer", "ThreadLocal", "ClassLoader", "Package", "Module",
  "StackTraceElement", "InterruptedException", "CloneNotSupportedException", "SecurityException", "Override", "FunctionalInterface",
  "SafeVarargs", "SuppressWarnings", "Readable",
]);
