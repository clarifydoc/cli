import { JAVA_LANG_CLASSES } from "../shared/java-lang-classes.js";

/**
 * The classes Groovy names with no import: every file has `java.io.*`, `java.lang.*`, `java.net.*`, `java.util.*`,
 * `groovy.lang.*` and `groovy.util.*` (and `java.math.BigInteger` / `BigDecimal`). Only the names a project class of
 * its own is likely to share (a nested `File`, `Timer`, `Node`, `Writer`) matter for the linker; an unlisted name keeps
 * today's reading. Leaf data (the manifest imports it).
 */
export const GROOVY_DEFAULT_IMPORTED_CLASSES: ReadonlySet<string> = new Set([
  // java.lang
  ...JAVA_LANG_CLASSES,
  "String", "Enum", "StringBuilder", "Number", "Long", "Short", "Byte", "Double", "Float", "Boolean", "Character",
  "Iterable", "Comparable", "CharSequence", "Cloneable", "Exception", "RuntimeException", "Error", "Throwable",
  // java.io
  "File", "FileReader", "FileWriter", "FileInputStream", "FileOutputStream", "Reader", "Writer", "BufferedReader",
  "BufferedWriter", "InputStream", "OutputStream", "InputStreamReader", "OutputStreamWriter", "PrintStream",
  "PrintWriter", "StringReader", "StringWriter", "ByteArrayInputStream", "ByteArrayOutputStream", "Closeable",
  "Serializable", "IOException", "FileNotFoundException", "ObjectInputStream", "ObjectOutputStream", "Console",
  // java.net
  "URL", "URI", "URLConnection", "HttpURLConnection", "Socket", "ServerSocket", "InetAddress", "InetSocketAddress",
  "URLEncoder", "URLDecoder", "Proxy", "DatagramSocket",
  // java.util
  "List", "ArrayList", "LinkedList", "Map", "HashMap", "LinkedHashMap", "TreeMap", "Set", "HashSet", "LinkedHashSet",
  "TreeSet", "SortedMap", "SortedSet", "Collection", "Collections", "Arrays", "Iterator", "ListIterator", "Queue", "Deque",
  "ArrayDeque", "PriorityQueue", "Stack", "Vector", "Hashtable", "Properties", "Date", "Calendar", "GregorianCalendar",
  "TimeZone", "Locale", "Random", "UUID", "Timer", "TimerTask", "Optional", "Objects", "Scanner", "StringTokenizer",
  "BitSet", "Currency", "Formatter", "Observable", "Observer", "EventListener", "EventObject", "ResourceBundle",
  "Comparator", "NoSuchElementException", "ConcurrentModificationException",
  // groovy.lang
  "Closure", "Binding", "Script", "GroovyShell", "GroovyClassLoader", "GroovyObject", "GroovyObjectSupport", "GString",
  "MetaClass", "Tuple", "Range", "IntRange", "Delegate", "Lazy", "Grab", "Mixin", "Singleton", "Sequence", "Writable",
  // groovy.util
  "Node", "NodeList", "NodeBuilder", "Expando", "ConfigObject", "ConfigSlurper", "XmlParser", "XmlSlurper",
  "ObservableList", "ObservableMap", "ObservableSet", "IndentPrinter", "GroovyTestCase", "FileNameFinder",
  "AntBuilder", "BuilderSupport", "CharsetToolkit", "ProxyGenerator", "ResourceException", "ScriptException",
  "OrderBy", "GroovyCollections", "MapEntry",
  // java.math
  "BigInteger", "BigDecimal",
]);
