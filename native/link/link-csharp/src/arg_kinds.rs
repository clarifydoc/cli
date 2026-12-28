//! How a type as written folds to the key that the kind of an argument is compared with, and what the language says of `null`.

use link_shared::written::{generic_parts, trim_end};
use model::{is_space, trim};
use std::borrow::Cow;

/// The key of a type of the language, by its keyword or by the name of its struct in `System`.
fn value_key(name: &str) -> Option<&'static str> {
    Some(match name {
        "int" | "Int32" => "int",
        "long" | "Int64" => "long",
        "short" | "Int16" => "short",
        "byte" | "Byte" => "byte",
        "float" | "Single" => "float",
        "double" | "Double" => "double",
        "char" | "Char" => "char",
        "bool" | "Boolean" => "boolean",
        "string" | "String" => "string",
        "object" | "Object" => "object",
        "decimal" | "Decimal" => "decimal",
        _ => return None,
    })
}

/// The arguments of the outermost brackets, none of them blank. Where the brackets are never closed, those before the last comma.
// port: src/extractors/plugins/csharp/arg-kinds.ts#typeArgs@cf7075d924c9
fn type_arguments(written: &str) -> Vec<&str> {
    let Some(open) = written.find('<') else { return Vec::new() };
    let (mut arguments, mut depth, mut start) = (Vec::new(), 0, open + 1);
    for (at, c) in written.bytes().enumerate().skip(open + 1) {
        match c {
            b'<' | b'(' => depth += 1,
            b'>' | b')' if depth > 0 => depth -= 1,
            b'>' | b')' => {
                arguments.push(trim(&written[start..at]));
                break;
            }
            b',' if depth == 0 => {
                arguments.push(trim(&written[start..at]));
                start = at + 1;
            }
            _ => {}
        }
    }
    arguments.retain(|argument| !argument.is_empty());
    arguments
}

/// The name before the brackets of an array, of one dimension or more (`int[][,]`: `int`).
fn without_arrays(name: &str) -> &str {
    let mut name = name;
    while let Some(held) = name.strip_suffix(']').and_then(|open| open.trim_end_matches(',').strip_suffix('[')) {
        name = held;
    }
    name
}

/// `int?` is `int`, `System.String` is `string`, and a delegate is what it takes and whether it returns something: `Action<Club>`
/// is `->1:void`, `Func<Club, bool>` is `->1:value`, as is the `Expression` of one.
// port: src/extractors/plugins/csharp/arg-kinds.ts#csharpOverloadTypeKey@16cb8854798c
pub(crate) fn overload_type_key(written: &str) -> Cow<'_, str> {
    if written.starts_with("->") {
        return Cow::Borrowed(written);
    }
    let mut plain: String = written.chars().filter(|c| !is_space(*c)).collect();
    if plain.ends_with('?') {
        plain.pop();
    }
    let base = plain.split_once('<').map_or(plain.as_str(), |(base, _)| base);
    let base = base.rsplit_once('.').map_or(base, |(_, base)| base);
    let arguments = type_arguments(&plain);
    Cow::Owned(match (base, &arguments[..]) {
        ("Expression", [function]) => overload_type_key(function).into_owned(),
        ("Action", _) => format!("->{}:void", arguments.len()),
        ("Func", [_, ..]) => format!("->{}:value", arguments.len() - 1),
        ("Predicate", [_]) => "->1:value".to_string(),
        _ => {
            let name = without_arrays(base);
            format!("{}{}", value_key(name).unwrap_or(name), &base[name.len()..])
        }
    })
}

/// `null` fills a value only where the type is written so that it may be null (`int?`).
// port: src/extractors/plugins/csharp/arg-kinds.ts#csharpRefusesArgument@7acf2c3e0381
pub(crate) fn refuses_argument(kind: &str, written: &str) -> Option<bool> {
    if kind != "null" {
        return None;
    }
    if trim_end(written).ends_with('?') {
        return Some(false);
    }
    let is_value = matches!(&*overload_type_key(written), "int" | "long" | "short" | "byte" | "float" | "double" | "char" | "boolean" | "decimal");
    is_value.then_some(true)
}

/// What an operator of a collection hands the function that it is given: `IEnumerable<Club>` a `Club`. Nothing for a dictionary,
/// whose pair is no argument of its own.
// port: src/extractors/plugins/csharp/element-types.ts#csharpHandedArguments@ee61ddad1e3c
pub(crate) fn handed_arguments(written: &str) -> Option<Vec<Cow<'_, str>>> {
    let (name, arguments) = generic_parts(written)?;
    let is_collection = matches!(
        name,
        "[]" | "List"
            | "IList"
            | "IEnumerable"
            | "ICollection"
            | "IReadOnlyList"
            | "IReadOnlyCollection"
            | "HashSet"
            | "ISet"
            | "IReadOnlySet"
            | "Queue"
            | "Stack"
            | "Collection"
            | "ObservableCollection"
            | "IQueryable"
            | "IOrderedEnumerable"
            | "IOrderedQueryable"
            | "ImmutableList"
            | "ImmutableArray"
            | "ImmutableHashSet"
            | "SortedSet"
            | "LinkedList"
            | "IAsyncEnumerable"
            | "ReadOnlyCollection"
            | "ConcurrentBag"
            | "ConcurrentQueue"
            | "ConcurrentStack"
            | "Span"
            | "ReadOnlySpan"
            | "Memory"
            | "ReadOnlyMemory"
    );
    match arguments[..] {
        [element] if is_collection && !element.is_empty() => Some(vec![Cow::Borrowed(element)]),
        _ => None,
    }
}
