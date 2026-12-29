//! How a type as written folds to the key that the kind of an argument is compared with, what a value of a type can be applied
//! to, and what the operators of the library hand their functions.

use crate::value_chains::{applied_type, is_one_letter, Applied};
use link_shared::written::after_last;
use link_shared::{split_top_level, Split, Tail};
use model::trim;
use std::borrow::Cow;

/// The key of `Club => Boot`, `(Club, Boot) => Unit` and `() => Kit`: how many they take and whether they return something.
// port: src/extractors/plugins/scala/arg-kinds.ts#functionKey@cd429248ec76
fn function_key(written: &str) -> Option<String> {
    let mut depth = 0;
    let arrow = written.bytes().zip(written.bytes().skip(1)).position(|pair| {
        match pair {
            (b'[' | b'(', _) => depth += 1,
            (b']' | b')', _) => depth -= 1,
            (b'=', b'>') => return depth == 0,
            _ => {}
        }
        false
    })?;
    if arrow == 0 {
        return None;
    }
    let head = trim(&written[..arrow]);
    let head = trim(head.strip_prefix('(').and_then(|head| head.strip_suffix(')')).unwrap_or(head));
    let count = if head.is_empty() { 0 } else { split_top_level(head, Split { brackets: "()[]", quotes: "", tail: Tail::Keep, ..Split::default() }).len() };
    let result = if trim(&written[arrow + 2..]) == "Unit" { "void" } else { "value" };
    Some(format!("->{count}:{result}"))
}

/// The last name of a type without its arguments.
fn simple_name(written: &str) -> &str {
    after_last(trim(written.split_once('[').map_or(written, |(head, _)| head)), ".")
}

/// `scala.Int` is `int`, `Either[Throwable, _]` is `Either` and `Club => Boot` is `->1:value`. One that is evaluated by name
/// (`=> Club`) and a repeated one (`Club*`) have the key of what they hold. `Unit` has that of the top type: a value of any type
/// is dropped where one is expected.
// port: src/extractors/plugins/scala/arg-kinds.ts#scalaOverloadTypeKey@fcdd77732359
pub(crate) fn overload_type_key(written: &str) -> Cow<'_, str> {
    if written.starts_with("->") {
        return Cow::Borrowed(written);
    }
    let written = trim(written);
    if let Some(by_name) = written.strip_prefix("=>") {
        return overload_type_key(by_name);
    }
    if let Some(function) = function_key(written) {
        return Cow::Owned(function);
    }
    let name = simple_name(written.strip_suffix('*').unwrap_or(written));
    Cow::Borrowed(match name {
        "Int" => "int",
        "Long" => "long",
        "Short" => "short",
        "Byte" => "byte",
        "Float" => "float",
        "Double" => "double",
        "Char" => "char",
        "Boolean" => "boolean",
        "String" => "string",
        "Any" | "AnyRef" | "AnyVal" | "Object" | "Unit" => "object",
        _ => name,
    })
}

/// Whether no list of arguments can follow a value of the type: a number, an `Option`, a tuple. A `String` takes one, `"late"(0)`.
// port: src/extractors/plugins/scala/arg-kinds.ts#scalaResultNeverApplied@0bff39395b21
pub(crate) fn never_applied(written: &str) -> bool {
    let written = trim(written);
    if function_key(written).is_some() {
        return false;
    }
    let has_no_apply = matches!(
        simple_name(written),
        "Unit"
            | "Nothing"
            | "Null"
            | "Int"
            | "Long"
            | "Short"
            | "Byte"
            | "Float"
            | "Double"
            | "Char"
            | "Boolean"
            | "BigInt"
            | "BigDecimal"
            | "Option"
            | "Some"
            | "None"
            | "Either"
            | "Left"
            | "Right"
            | "Try"
            | "Success"
            | "Failure"
            | "Future"
            | "Iterator"
    );
    written.starts_with('(') || has_no_apply
}

/// The one list that a value of the library takes: a string and a sequence take the number of a place.
// port: src/extractors/plugins/scala/arg-kinds.ts#scalaResultTakes@00f35b6d85a5
pub(crate) fn result_takes(written: &str) -> Option<&'static [&'static str]> {
    let written = trim(written);
    let is_indexed = matches!(
        simple_name(written),
        "String"
            | "Seq"
            | "IndexedSeq"
            | "LinearSeq"
            | "List"
            | "Vector"
            | "Array"
            | "ArraySeq"
            | "ArrayBuffer"
            | "ListBuffer"
            | "LazyList"
            | "Stream"
            | "Range"
    );
    (is_indexed && function_key(written).is_none()).then_some(&["Int"])
}

/// What the operators of a type of the library hand the function that they are given: the last argument (`Either[Error, Club]`:
/// `Club`). Nothing for a map, which hands on a pair.
// port: src/extractors/plugins/scala/arg-kinds.ts#scalaHandedArguments@a276e43fbaab
pub(crate) fn handed_arguments(written: &str) -> Option<Vec<Cow<'_, str>>> {
    let Applied { name, arguments, .. } = applied_type(written)?;
    let holds_elements = matches!(
        name,
        "Option"
            | "Some"
            | "List"
            | "Vector"
            | "Seq"
            | "IndexedSeq"
            | "LazyList"
            | "Set"
            | "Array"
            | "Iterator"
            | "Iterable"
            | "NonEmptyList"
            | "Chain"
            | "Either"
            | "Try"
            | "Future"
            | "IO"
            | "Task"
            | "ConnectionIO"
            | "Stream"
            | "OptionT"
            | "EitherT"
    );
    let element = arguments.last().filter(|_| holds_elements || is_one_letter(name))?;
    Some(vec![Cow::Borrowed(*element)])
}
