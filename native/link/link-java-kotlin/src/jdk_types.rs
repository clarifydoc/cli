//! What Java states of the JDK's own types: what stands above them and what their methods return, so that an argument that is a
//! call or a construction of the JDK has a type (`new StringReader(text)`). Only methods whose every overload returns the one
//! type are here. A class that the project declares under one of the names is never asked about.

use link_shared::jvm_library_ancestors;
use link_shared::written::generic_parts;
use std::borrow::Cow;

/// What stands right above a stream, a reader, a writer or a collection.
fn direct_supertypes(name: &str) -> &'static [&'static str] {
    match name {
        "Closeable" => &["AutoCloseable"],
        "InputStream" | "OutputStream" | "Reader" | "Writer" => &["Closeable"],
        "FilterInputStream" | "ByteArrayInputStream" | "FileInputStream" | "ObjectInputStream" | "SequenceInputStream" => &["InputStream"],
        "BufferedInputStream" | "DataInputStream" | "PushbackInputStream" | "GZIPInputStream" | "ZipInputStream" => &["FilterInputStream"],
        "FilterOutputStream" | "ByteArrayOutputStream" | "FileOutputStream" | "ObjectOutputStream" => &["OutputStream"],
        "BufferedOutputStream" | "DataOutputStream" | "PrintStream" | "GZIPOutputStream" | "ZipOutputStream" => &["FilterOutputStream"],
        "BufferedReader" | "InputStreamReader" | "StringReader" | "CharArrayReader" => &["Reader"],
        "LineNumberReader" => &["BufferedReader"],
        "FileReader" => &["InputStreamReader"],
        "BufferedWriter" | "OutputStreamWriter" | "StringWriter" | "PrintWriter" => &["Writer"],
        "FileWriter" => &["OutputStreamWriter"],
        "Collection" => &["Iterable"],
        "List" | "Set" | "Queue" => &["Collection"],
        "ArrayList" | "Vector" => &["List"],
        "LinkedList" => &["List", "Deque"],
        "Stack" => &["Vector"],
        "SortedSet" | "HashSet" => &["Set"],
        "NavigableSet" => &["SortedSet"],
        "LinkedHashSet" => &["HashSet"],
        "TreeSet" => &["NavigableSet"],
        "Deque" | "PriorityQueue" => &["Queue"],
        "ArrayDeque" => &["Deque"],
        "SortedMap" | "ConcurrentMap" | "HashMap" => &["Map"],
        "NavigableMap" => &["SortedMap"],
        "LinkedHashMap" => &["HashMap"],
        "TreeMap" => &["NavigableMap"],
        "ConcurrentHashMap" => &["ConcurrentMap"],
        _ => &[],
    }
}

/// All that stands above it, the nearest first and each once.
fn supertypes(name: &str) -> Vec<&'static str> {
    let mut above = direct_supertypes(name).to_vec();
    let mut at = 0;
    while at < above.len() {
        for up in direct_supertypes(above[at]) {
            if !above.contains(up) {
                above.push(up);
            }
        }
        at += 1;
    }
    above
}

/// What stands above an exception, a stream, a reader, a writer or a collection of the JDK. Nothing for any other name.
// port: src/extractors/plugins/shared/jdk-types.ts#javaLibraryAncestors@3e97f0eb94ab
pub(crate) fn library_ancestors(name: &str) -> Option<Vec<&'static str>> {
    jvm_library_ancestors(name).or_else(|| Some(supertypes(name)).filter(|above| !above.is_empty()))
}

/// What a method of a class of the JDK returns, whatever its arguments are.
fn of_instance(owner: &str, member: &str) -> Option<&'static str> {
    Some(match (owner, member) {
        ("Number" | "Integer" | "Long" | "Short" | "Byte" | "Float" | "Double" | "BigDecimal" | "BigInteger", _) => match member {
            "intValue" => "int",
            "longValue" => "long",
            "floatValue" => "float",
            "doubleValue" => "double",
            "shortValue" => "short",
            "byteValue" => "byte",
            _ => return None,
        },
        ("Boolean", "booleanValue") => "boolean",
        ("Character", "charValue") => "char",
        ("ResultSet" | "CallableStatement", _) => match member {
            "getString" | "getNString" => "String",
            "getInt" => "int",
            "getLong" => "long",
            "getShort" => "short",
            "getByte" => "byte",
            "getDouble" => "double",
            "getFloat" => "float",
            "getBoolean" | "wasNull" => "boolean",
            "getBytes" => "byte[]",
            "getBinaryStream" | "getAsciiStream" => "InputStream",
            "getCharacterStream" | "getNCharacterStream" => "Reader",
            "getBlob" => "Blob",
            "getClob" => "Clob",
            "getTime" => "Time",
            "getTimestamp" => "Timestamp",
            "getBigDecimal" => "BigDecimal",
            _ => return None,
        },
        ("Blob", "getBinaryStream") => "InputStream",
        ("Blob", "getBytes") => "byte[]",
        ("Blob" | "Clob" | "NClob", "length" | "position") => "long",
        ("Clob" | "NClob", "getCharacterStream") => "Reader",
        ("Clob" | "NClob", "getAsciiStream") => "InputStream",
        ("Clob" | "NClob", "getSubString") => "String",
        ("String", _) => match member {
            "concat" | "intern" | "repeat" | "replace" | "replaceAll" | "replaceFirst" | "strip" | "substring" | "toLowerCase" | "toUpperCase" | "trim" => {
                "String"
            }
            "codePointAt" | "compareTo" | "indexOf" | "lastIndexOf" | "length" => "int",
            "contains" | "endsWith" | "equalsIgnoreCase" | "isBlank" | "isEmpty" | "matches" | "startsWith" => "boolean",
            "charAt" => "char",
            "toCharArray" => "char[]",
            "getBytes" => "byte[]",
            "split" => "String[]",
            _ => return None,
        },
        ("Path", "getFileName" | "getParent" | "getRoot" | "normalize" | "relativize" | "resolve" | "resolveSibling" | "toAbsolutePath" | "toRealPath") => {
            "Path"
        }
        ("Path", "toFile") => "File",
        ("Path", "toUri") => "URI",
        ("File", "getAbsolutePath" | "getName" | "getParent" | "getPath") => "String",
        ("File", "getAbsoluteFile" | "getParentFile") => "File",
        ("File", "toPath") => "Path",
        ("File", "toURI") => "URI",
        ("Class", "getCanonicalName" | "getName" | "getPackageName" | "getSimpleName" | "getTypeName") => "String",
        ("Throwable", "getLocalizedMessage" | "getMessage") => "String",
        ("Throwable", "getCause") => "Throwable",
        ("ProcessBuilder", "inheritIO") => "ProcessBuilder",
        ("ProcessBuilder", "start") | ("Process", "destroyForcibly") => "Process",
        ("Process", "getErrorStream" | "getInputStream") => "InputStream",
        ("Process", "getOutputStream") => "OutputStream",
        ("Process", "exitValue") => "int",
        _ => return None,
    })
}

/// What a method of a value of the JDK returns, whose type is as declared: a `List<String>` asked for `get` gives a `String`. No
/// class may change what the methods of `Object` return, so they answer for every receiver and for an unknown one (`""`).
// port: src/extractors/plugins/shared/jdk-types.ts#javaLibraryMemberResult@a86bc1cea06d
pub(crate) fn library_member_result<'t>(written: &'t str, member: &str, _: Option<&'t str>) -> Option<Cow<'t, str>> {
    let of_any_object = match member {
        "toString" => Some("String"),
        "hashCode" => Some("int"),
        "equals" => Some("boolean"),
        "getClass" => Some("Class"),
        _ => None,
    };
    if let Some(universal) = of_any_object {
        return Some(Cow::Borrowed(universal));
    }
    let (name, arguments) = generic_parts(written)?;
    let is_thrown = || jvm_library_ancestors(name).is_some_and(|above| above.contains(&"Serializable"));
    let own = of_instance(name, member).or_else(|| of_instance("Throwable", member).filter(|_| is_thrown()));
    own.map(Cow::Borrowed).or_else(|| of_container(name, &arguments, member))
}

/// The element or a view of a collection, a map, a stream or an `Optional`, by the arguments that it is declared with.
// port: src/extractors/plugins/shared/jdk-types.ts#containerResult@535ab2bbf1d7
fn of_container<'t>(name: &str, arguments: &[&'t str], member: &str) -> Option<Cow<'t, str>> {
    let first = *arguments.first().filter(|first| !first.is_empty())?;
    let is = |kind: &str| name == kind || supertypes(name).contains(&kind);
    let element = Some(Cow::Borrowed(first));
    let of_first = |held: &str| Some(Cow::Owned(format!("{held}<{first}>")));
    if let (&[_, second], true) = (arguments, is("Map")) {
        return match member {
            "get" | "getOrDefault" => Some(Cow::Borrowed(second)),
            "keySet" => of_first("Set"),
            "values" => Some(Cow::Owned(format!("Collection<{second}>"))),
            _ => None,
        };
    }
    if arguments.len() != 1 {
        return None;
    }
    match (name, member) {
        ("Optional", "get" | "orElse" | "orElseGet" | "orElseThrow") => element,
        ("Stream", "filter" | "sorted" | "distinct" | "limit" | "skip" | "peek" | "takeWhile" | "dropWhile" | "parallel" | "sequential") => of_first("Stream"),
        ("Stream", "findFirst" | "findAny") => of_first("Optional"),
        ("Stream", "toList") => of_first("List"),
        ("Optional" | "Stream", _) => None,
        (_, "stream" | "parallelStream") if is("Collection") => of_first("Stream"),
        (_, "get" | "getFirst" | "getLast") if is("List") => element,
        (_, "subList") if is("List") => of_first("List"),
        _ => None,
    }
}

/// What a static method of a class of the JDK returns: `Paths.get(name)` is a `Path`. The values of `java.time` give themselves.
// port: src/extractors/plugins/shared/jdk-types.ts#javaLibraryStaticResult@b4dd825df8a6
pub(crate) fn library_static_result<'t>(owner: &'t str, member: &str) -> Option<&'t str> {
    Some(match (owner, member) {
        ("String", "copyValueOf" | "format" | "join" | "valueOf") => "String",
        ("Integer", "parseInt") => "int",
        ("Long", "parseLong") => "long",
        ("Double", "parseDouble") => "double",
        ("Boolean", "parseBoolean") => "boolean",
        ("Integer" | "Long", "toBinaryString" | "toHexString" | "toOctalString" | "toString") => "String",
        ("Integer" | "Long" | "Double" | "Boolean" | "Time" | "Timestamp" | "BigDecimal" | "BigInteger", "valueOf") => owner,
        ("Paths", "get") | ("Path", "of") => "Path",
        ("Files", "newInputStream") => "InputStream",
        ("Files", "newOutputStream") => "OutputStream",
        ("Files", "newBufferedReader") => "BufferedReader",
        ("Files", "newBufferedWriter") => "BufferedWriter",
        ("Files", "readString") => "String",
        ("Files", "readAllBytes") => "byte[]",
        ("Files", "readAllLines") => "List<String>",
        ("Files", "createDirectories" | "createDirectory" | "createFile" | "createTempDirectory" | "createTempFile") => "Path",
        ("Arrays", "asList") => "List",
        ("Collections", "emptyList" | "nCopies" | "singletonList" | "synchronizedList" | "unmodifiableList") => "List",
        ("Collections", "emptySet" | "singleton" | "synchronizedSet" | "unmodifiableSet") => "Set",
        ("Collections", "emptyMap" | "singletonMap" | "synchronizedMap" | "unmodifiableMap") => "Map",
        ("Collections", "unmodifiableCollection") => "Collection",
        ("List" | "Set" | "Map", "copyOf" | "of") | ("Map", "ofEntries") => owner,
        ("URI", "create") | ("UUID", "fromString" | "randomUUID") | ("Class", "forName") => owner,
        ("Duration" | "Instant" | "LocalDate" | "LocalDateTime" | "LocalTime" | "OffsetDateTime" | "Period" | "ZonedDateTime", _) if makes_time(member) => {
            owner
        }
        _ => return None,
    })
}

/// `of`, `ofSeconds`, `parse`, `now`, `from` and `between`.
fn makes_time(member: &str) -> bool {
    let of_unit = |unit: &str| unit.is_empty() || link_shared::written::is_class_like(unit);
    matches!(member, "parse" | "now" | "from" | "between") || member.strip_prefix("of").is_some_and(of_unit)
}
