//! How a type as written folds to the key that the kind of an argument is compared with, and what the language says of an
//! argument itself.

use js_regex::js_regex;
use link_api::NamesInSight;
use link_shared::written::{after_word, is_word, matching_paren};
use link_shared::{split_top_level, Split};
use model::{is_space, trim};
use std::borrow::Cow;

/// The key of a value of the language and of its top types. The other numbers keep their names: a literal may be one of them, a
/// variable is none.
fn value_key(name: &str) -> Option<&'static str> {
    Some(match name {
        "String" => "string",
        "Int" => "int",
        "Int64" => "long",
        "Double" => "double",
        "Float" => "float",
        "Bool" => "boolean",
        "Any" | "AnyObject" => "object",
        _ => return None,
    })
}

/// `(Club) -> Void`, also where it is optional, escaping or a function that waits.
// port: src/extractors/plugins/swift/arg-kinds.ts#swiftFunctionType@20b2a2191817
pub(crate) fn is_function_type(written: &str) -> bool {
    written.contains("->")
}

/// The type without `@escaping`, `inout` and the like before it, and whether one of them was `@autoclosure`, whose argument is
/// evaluated by the function itself.
// port: src/extractors/plugins/swift/arg-kinds.ts#withoutPrefixes@2ca51da9197b
fn without_prefixes(written: &str) -> (&str, bool) {
    let prefix = js_regex!(r"^(?:@\w+(?:\([^()]*\))?|inout|borrowing|consuming|sending|isolated|__owned|__shared|any|some|repeat|each)\s+");
    let (mut bare, mut evaluated) = (trim(written), false);
    while let Some(found) = prefix.exec(bare, 0) {
        evaluated |= found.text().starts_with("@autoclosure");
        bare = &bare[found.end()..];
    }
    (bare, evaluated)
}

// port: src/extractors/plugins/swift/arg-kinds.ts#withoutOptionalMarks@851917a2bae7
fn without_optional_marks(written: &str) -> &str {
    written.trim_end_matches(|c| matches!(c, '?' | '!') || is_space(c))
}

/// The types of a list, each trimmed (`Club, [Int: Car]`).
// port: src/extractors/plugins/swift/arg-kinds.ts#typesOf@be5fa9fd8509
fn types_of(list: &str) -> Vec<&str> {
    split_top_level(trim(list), Split { brackets: "()[]<>", quotes: "", trim: true, ..Split::default() })
}

/// The one type, or the two of a dictionary, between square brackets.
fn listed_types(inner: &str) -> Vec<&str> {
    split_top_level(inner, Split { separator: ':', brackets: "()[]<>", quotes: "", ..Split::default() })
}

/// What stands between a pair of brackets around all of the text.
fn between(written: &str, opens: char, closes: char) -> Option<&str> {
    written.strip_prefix(opens)?.strip_suffix(closes)
}

/// The types that brackets hold: one is the type itself, several are a tuple. Nothing for a type without brackets.
// port: src/extractors/plugins/swift/arg-kinds.ts#parenthesized@bd792975e843
fn parenthesized(written: &str) -> Option<Vec<&str>> {
    between(written, '(', ')').map(types_of)
}

/// Where the first `->` stands that is in no bracket. The arrow of a function inside closes no `<`.
// port: src/extractors/plugins/shared/text-scan.ts#typeArrowAt@c0d2221002fc
fn type_arrow_at(written: &str) -> Option<usize> {
    let bytes = written.as_bytes();
    let (mut depth, mut at) = (0, 0);
    while at < bytes.len() {
        match bytes[at] {
            b'-' if bytes.get(at + 1) == Some(&b'>') => {
                if depth == 0 {
                    return Some(at);
                }
                at += 1;
            }
            b'(' | b'[' | b'<' => depth += 1,
            b')' | b']' | b'>' => depth -= 1,
            _ => {}
        }
        at += 1;
    }
    None
}

/// A type of a function taken apart: `(Club, Int) async throws -> Void`.
struct FunctionType<'t> {
    params: Vec<&'t str>,
    waits: bool,
    /// `throws(Never)` does not.
    throws: bool,
    result: &'t str,
}

// port: src/extractors/plugins/swift/arg-kinds.ts#functionTypeOf@95be8c6d52b1
fn function_type_of(written: &str) -> Option<FunctionType<'_>> {
    let arrow = type_arrow_at(written)?;
    let head = &written[..arrow];
    let open = head.find('(');
    let end = open.and_then(|open| matching_paren(head, open)).unwrap_or(head.len());
    let effects = &head[end..];
    Some(FunctionType {
        params: types_of(&head[open.map_or(0, |open| open + 1)..end]),
        waits: js_regex!(r"\basync\b").test(effects),
        throws: js_regex!(r"\bthrows\b(?!\s*\(\s*Never\s*\))").test(effects),
        result: &written[arrow + 2..],
    })
}

/// `String?` is `string`, `[Club]` is `Club[]`, `any League.Scoring` is `Scoring` and a dictionary is `Dictionary`. A function is
/// what it takes, marked where it may throw: `@escaping (Club, Int) throws -> Void` is `->2!`. One that the function evaluates
/// itself is its result. `?` for a tuple, for `A & B` and for `Self`.
// port: src/extractors/plugins/swift/arg-kinds.ts#swiftOverloadTypeKey@fcc3cb82a061
pub(crate) fn overload_type_key(written: &str) -> Cow<'_, str> {
    let written = trim(written);
    if written.starts_with("->") {
        return Cow::Borrowed(written);
    }
    let (bare, evaluated) = without_prefixes(written);
    if let Some(function) = function_type_of(bare) {
        if evaluated {
            return overload_type_key(function.result);
        }
        return Cow::Owned(format!("->{}{}", function.params.len(), if function.throws { "!" } else { "" }));
    }
    let bare = without_optional_marks(bare.strip_suffix("...").unwrap_or(bare));
    if let Some(held) = parenthesized(bare) {
        return if let [one] = held[..] { overload_type_key(one) } else { Cow::Borrowed("?") };
    }
    if bare.is_empty() || bare == "Self" || bare.contains('&') {
        return Cow::Borrowed("?");
    }
    if let Some(of) = metatype_of(bare) {
        return metatype_key(of);
    }
    if let Some(inner) = between(bare, '[', ']') {
        let is_dictionary = listed_types(inner).len() > 1;
        return if is_dictionary { Cow::Borrowed("Dictionary") } else { Cow::Owned(format!("{}[]", overload_type_key(inner))) };
    }
    if let Some(found) = js_regex!(r"^(?:Swift\.)?(Array|Optional)\s*<(.*)>$", "s").exec(bare, 0) {
        let held = overload_type_key(found.get(2).unwrap_or_default());
        return if found.get(1) == Some("Array") { Cow::Owned(format!("{held}[]")) } else { held };
    }
    let name = bare.split_once('<').map_or(bare, |(name, _)| name);
    let name = trim(name.rsplit_once('.').map_or(name, |(_, name)| name));
    Cow::Borrowed(value_key(name).unwrap_or(if name.is_empty() { "?" } else { name }))
}

/// What `Club.Type` and `Scoring.Protocol` are the type of.
// port: src/extractors/plugins/swift/arg-kinds.ts#metatypeOf@01a56314b843
fn metatype_of(written: &str) -> Option<&str> {
    written.strip_suffix(".Type").or_else(|| written.strip_suffix(".Protocol")).map(|of| of.trim_end_matches(is_space))
}

/// A type taken apart: a name, or `[]`, `[:]` and `?` for a list, a dictionary and an optional, with the types that it is written
/// with. A bare `Array` has none.
struct TypeParts<'t> {
    head: Cow<'t, str>,
    arguments: Vec<TypeParts<'t>>,
}

/// One spelling for `Array<Any>` and `[Any]`. Nothing where a part of the type is not a plain one: a function, a tuple, `A & B`,
/// `Self`, a type of a type.
// port: src/extractors/plugins/swift/arg-kinds.ts#typeParts@ab9b671be3e2
fn type_parts(written: &str) -> Option<TypeParts<'_>> {
    fn over<'t>(head: impl Into<Cow<'t, str>>, types: &[&'t str]) -> Option<TypeParts<'t>> {
        Some(TypeParts { head: head.into(), arguments: types.iter().map(|written| type_parts(written)).collect::<Option<_>>()? })
    }
    let written = trim(written);
    let written = after_word(written, "any").unwrap_or(written);
    if written.contains("->") || written.contains('&') {
        return None;
    }
    if let Some(held) = written.strip_suffix(['?', '!']) {
        return over("?", &[held]);
    }
    if let Some(held) = parenthesized(written) {
        return if let [one] = held[..] { type_parts(one) } else { None };
    }
    if let Some(inner) = between(written, '[', ']') {
        let types = listed_types(inner);
        return match types.len() {
            0 | 1 => over("[]", &types),
            2 => over("[:]", &types),
            _ => None,
        };
    }
    let (name, inner) = match written.split_once('<') {
        Some((name, rest)) => (name, rest.strip_suffix('>')?),
        None => (written, ""),
    };
    let name = trim(name);
    let of_library = ["Swift", "Foundation"].iter().find_map(|module| name.strip_prefix(module)?.trim_start_matches(is_space).strip_prefix('.'));
    let name = of_library.unwrap_or(name);
    let is_type = js_regex!(r"^[A-Z]\w*(?:\s*\.\s*[A-Z]\w*)*$").test(name) && !js_regex!(r"(?:^|\.)\s*(?:Self|Type|Protocol)$").test(name);
    if !is_type {
        return None;
    }
    let head = match name {
        "Array" => Cow::Borrowed("[]"),
        "Dictionary" => Cow::Borrowed("[:]"),
        "Optional" => Cow::Borrowed("?"),
        "TimeInterval" | "Float64" => Cow::Borrowed("Double"),
        "Float32" => Cow::Borrowed("Float"),
        _ if name.contains(is_space) => Cow::Owned(name.chars().filter(|c| !is_space(*c)).collect()),
        _ => Cow::Borrowed(name),
    };
    over(head, &types_of(inner))
}

/// `[Any]` for a list of `Any`.
// port: src/extractors/plugins/swift/arg-kinds.ts#writtenParts@420ee1190294
fn written_parts(TypeParts { head, arguments }: &TypeParts) -> String {
    let types: Vec<String> = arguments.iter().map(written_parts).collect();
    match (&**head, types.len()) {
        ("?", 1) => format!("{}?", types[0]),
        ("[]", 1) | ("[:]", 2) => format!("[{}]", types.join(":")),
        (_, 0) => head.to_string(),
        _ => format!("{head}<{}>", types.join(",")),
    }
}

/// The key of a type passed as a value, of what a parameter writes (`Array<Any>.Type`) and of an argument (`[Any].self`):
/// `[Any].Type`.
// port: src/extractors/plugins/swift/arg-kinds.ts#metatypeKey@557a69342246
fn metatype_key(of: &str) -> Cow<'static, str> {
    type_parts(of).map_or(Cow::Borrowed("?"), |parts| Cow::Owned(format!("{}.Type", written_parts(&parts))))
}

/// Whether a value of the type is no function and cannot be called like one: a `String`, a list, a tuple, a type. One written
/// with a function anywhere in it may hold one, and a name that the project gives a type of its own is not the library's.
// port: src/extractors/plugins/swift/arg-kinds.ts#swiftValueNeverCalled@10c2c2de18ba
pub(crate) fn value_never_called(written: &str, own_type: &dyn Fn(&str) -> bool) -> bool {
    if written.contains("->") {
        return false;
    }
    let bare = without_optional_marks(without_prefixes(written).0);
    if let Some(held) = parenthesized(bare) {
        return if let [one] = held[..] { value_never_called(one, own_type) } else { true };
    }
    if bare.contains('&') {
        return false;
    }
    if bare.starts_with('[') || metatype_of(bare).is_some() {
        return true;
    }
    let name = bare.strip_prefix("Swift.").unwrap_or(bare);
    let name = name.split_once('<').map_or(name, |(name, _)| name.trim_end_matches(is_space));
    is_value_type(name) && !own_type(name)
}

/// A type of the library that is a value, so that nothing stands below it.
// port: src/extractors/plugins/swift/arg-kinds.ts#isValueType@774d6a637162
fn is_value_type(name: &str) -> bool {
    let is_listed = matches!(
        name,
        "Void"
            | "Never"
            | "Character"
            | "Substring"
            | "Int8"
            | "Int16"
            | "Int32"
            | "UInt"
            | "UInt8"
            | "UInt16"
            | "UInt32"
            | "UInt64"
            | "CGFloat"
            | "Decimal"
            | "Array"
            | "ArraySlice"
            | "Dictionary"
            | "Set"
            | "Range"
            | "ClosedRange"
            | "Result"
            | "Date"
            | "TimeInterval"
            | "URL"
            | "Data"
            | "UUID"
    );
    is_listed || value_key(name).is_some_and(|key| key != "object")
}

/// The names that the library gives its type parameters. In an extension of a type of the library no declaration of the project
/// says that they are ones.
fn is_library_type_parameter(name: &str) -> bool {
    matches!(name, "Element" | "Key" | "Value" | "Wrapped" | "Success" | "Failure" | "Output" | "Input" | "Bound")
}

/// What Swift says of an argument itself. `nil` fills an optional, whatever it holds. A closure fills no list, no tuple and no
/// type of a type, and one written out fills a function of one parameter with any number of its own where that parameter is a
/// tuple, `Void` or a name that may stand for either: `{ club, seat in … }` is a `((Club, Int)) -> Void`. A type passed as a value
/// fills no parameter for the type of another value.
// port: src/extractors/plugins/swift/arg-kinds.ts#swiftRefusesArgument@9f23e8a0e9f0
pub(crate) fn refuses_argument(kind: &str, written: &str, names: &NamesInSight) -> Option<bool> {
    let written = trim(written);
    if let Some(of) = kind.strip_suffix(".Type") {
        return metatype_refused(of, written, names).then_some(true);
    }
    if kind == "null" {
        let is_optional = written.ends_with(['?', '!']) || js_regex!(r"^(?:Swift\.)?Optional\s*<").test(written);
        return is_optional.then_some(false);
    }
    if !kind.starts_with("->") {
        return None;
    }
    let (bare, evaluated) = without_prefixes(written);
    if evaluated {
        return None;
    }
    if let Some(function) = function_type_of(bare) {
        let [only] = function.params[..] else { return None };
        let only = js_regex!(r"^_\s+\w+\s*:\s*").replace(without_prefixes(only).0, "");
        let name = only.rsplit_once('.').map_or(&*only, |(_, name)| name);
        let takes_any_number = only.starts_with('(') || matches!(&*only, "Void" | "Swift.Void") || (names.open)(name) || is_library_type_parameter(name);
        return takes_any_number.then_some(false);
    }
    let bare = without_optional_marks(bare);
    if let Some(held) = parenthesized(bare) {
        return if let [one] = held[..] { refuses_argument(kind, one, names) } else { Some(true) };
    }
    (bare.starts_with('[') || metatype_of(bare).is_some()).then_some(true)
}

/// Whether the head stands for a list, a dictionary or an optional.
fn is_form(head: &str) -> bool {
    head.starts_with(|c| !is_word(c))
}

/// Whether the type passed as a value is surely none of the parameter's. The parameter is for the type of a value, below which
/// nothing stands (one of a class takes a class below it), and the two differ in a name that is known on each side: one of the
/// library or of the project, that stands for no other.
// port: src/extractors/plugins/swift/arg-kinds.ts#metatypeRefused@e0d1b759fe99
fn metatype_refused(of: &str, param: &str, names: &NamesInSight) -> bool {
    let mut bare = without_optional_marks(without_prefixes(param).0);
    while let Some([one]) = parenthesized(bare).as_deref() {
        bare = without_optional_marks(one);
    }
    let Some(wanted) = metatype_of(bare).and_then(type_parts) else { return false };
    let Some(given) = type_parts(of) else { return false };
    let is_value = is_form(&wanted.head) || (is_value_type(&wanted.head) && !(names.open)(&wanted.head) && !(names.declared)(&wanted.head));
    is_value && differ(&given, &wanted, names)
}

/// Whether two types differ in a name that is known on each side.
fn differ(a: &TypeParts, b: &TypeParts, names: &NamesInSight) -> bool {
    if a.head == b.head {
        return a.arguments.len() == b.arguments.len() && a.arguments.iter().zip(&b.arguments).any(|(a, b)| differ(a, b, names));
    }
    is_known(&a.head, names) && is_known(&b.head, names) && !same_leaf(&a.head, &b.head)
}

/// Whether it is known what the head stands for.
fn is_known(head: &str, names: &NamesInSight) -> bool {
    if is_form(head) {
        return true;
    }
    if (names.open)(leaf(head)) || is_library_type_parameter(head) {
        return false;
    }
    is_value_type(head) || matches!(head, "Any" | "AnyObject" | "AnyHashable") || (names.declared)(head)
}

fn leaf(name: &str) -> &str {
    name.rsplit_once('.').map_or(name, |(_, leaf)| leaf)
}

/// `Club` and `League.Club` may be one type.
// port: src/extractors/plugins/swift/arg-kinds.ts#sameLeaf@128937986e08
fn same_leaf(a: &str, b: &str) -> bool {
    leaf(a) == leaf(b)
}

/// The function that a parameter is written with, escaping, optional or in brackets. Nothing for another type and for one that is
/// evaluated by the function.
// port: src/extractors/plugins/swift/arg-kinds.ts#writtenFunction@47ebb3202304
fn written_function(written: &str) -> Option<FunctionType<'_>> {
    let (bare, evaluated) = without_prefixes(written);
    if evaluated {
        return None;
    }
    function_type_of(bare).or_else(|| {
        let inner = between(trim(bare).trim_end_matches(['?', '!']), '(', ')')?;
        if inner.contains("->") {
            written_function(inner)
        } else {
            None
        }
    })
}

/// `() -> Void` goes before `(Match) -> Void`, whose parameter stands for nothing. A body that waits, throws or returns a value
/// may fill one of the two only, so types that differ in the first, one with a type parameter that alone may throw, and results
/// other than `Void` leave both. The parameter that stands for nothing does so as a result too.
// port: src/extractors/plugins/swift/arg-kinds.ts#swiftEmptyClosurePicks@7e95da2b0292
pub(crate) fn empty_closure_picks(written: &[&str], open: &[&str]) -> bool {
    let differing = || written.iter().zip(open).filter(|(own, other)| own != other);
    let pairs: Vec<_> = differing().map(|(own, other)| (written_function(own), written_function(other))).collect();
    let stands_for_void = |result: &str| {
        pairs.iter().any(|(own, other)| {
            let takes_nothing = own.as_ref().is_some_and(|own| own.params.is_empty());
            takes_nothing && other.as_ref().is_some_and(|other| other.params[..] == [result])
        })
    };
    let is_void = |result: &str| js_regex!(r"^(?:(?:Swift\.)?Void|\(\s*\))$").test(result);
    pairs.iter().all(|(own, other)| {
        let (Some(own), Some(other)) = (own, other) else { return false };
        if own.waits != other.waits || (other.throws && !own.throws) {
            return false;
        }
        let result = trim(other.result);
        is_void(trim(own.result)) && (is_void(result) || stands_for_void(result))
    })
}

/// What a member of a boxed value of Foundation gives: `id.int64Value` of an `NSNumber` is an `Int64`.
// port: src/extractors/plugins/swift/arg-kinds.ts#swiftLibraryMemberResult@0924834e2768
pub(crate) fn library_member_result<'t>(written: &'t str, member: &str, _: Option<&'t str>) -> Option<Cow<'t, str>> {
    let name = trim(written).trim_end_matches(['?', '!']);
    let name = name.strip_prefix("Foundation.").unwrap_or(name);
    let result = match (name, member) {
        ("NSNumber" | "NSDecimalNumber" | "NSString", "doubleValue") => "Double",
        ("NSNumber" | "NSDecimalNumber" | "NSString", "floatValue") => "Float",
        ("NSNumber" | "NSDecimalNumber" | "NSString", "boolValue") => "Bool",
        ("NSNumber" | "NSDecimalNumber", _) => match member {
            "intValue" => "Int",
            "uintValue" => "UInt",
            "int8Value" => "Int8",
            "uint8Value" => "UInt8",
            "int16Value" => "Int16",
            "uint16Value" => "UInt16",
            "int32Value" => "Int32",
            "uint32Value" => "UInt32",
            "int64Value" => "Int64",
            "uint64Value" => "UInt64",
            "stringValue" => "String",
            "decimalValue" => "Decimal",
            _ => return None,
        },
        ("NSString", "length" | "integerValue") => "Int",
        ("NSString", "intValue") => "Int32",
        ("NSString", "longLongValue") => "Int64",
        _ => return None,
    };
    Some(Cow::Borrowed(result))
}
