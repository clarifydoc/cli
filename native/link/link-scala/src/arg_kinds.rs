//! How a type as written folds to the key that the kind of an argument is compared with, what a value of a type can be applied
//! to, and what the members of the library's wrappers give.

use link_shared::written::is_word;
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
    let head = trim(written.split_once('[').map_or(written, |(head, _)| head));
    head.rsplit_once('.').map_or(head, |(_, name)| name)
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

/// A type with its arguments: `cats.data.OptionT[F, Club]`.
struct Applied<'t> {
    head: &'t str,
    /// The last name of the head.
    name: &'t str,
    arguments: Vec<&'t str>,
}

// port: src/extractors/plugins/scala/value-chains.ts#appliedType@f04da5464d32
fn applied_type(written: &str) -> Option<Applied<'_>> {
    let (head, rest) = trim(written).split_once('[').filter(|(head, _)| !head.is_empty())?;
    let head = trim(head);
    let arguments = split_top_level(rest.strip_suffix(']')?, Split { brackets: "()[]", quotes: "", trim: true, ..Split::default() });
    Some(Applied { head, name: head.rsplit_once('.').map_or(head, |(_, name)| name), arguments })
}

/// `F`: an effect that is passed in.
fn is_one_letter(name: &str) -> bool {
    name.len() == 1 && name.as_bytes()[0].is_ascii_uppercase()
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

/// Members from which every wrapper gives itself back, over another element.
fn maps(member: &str) -> bool {
    matches!(member, "map" | "as" | "void" | "collect" | "filter" | "filterNot")
}

/// Those that give it back only where the wrapper takes nothing but itself: an `Option` flat-mapped over a list is a list.
fn chains(member: &str) -> bool {
    matches!(member, "flatMap" | "flatTap" | "handleErrorWith" | "recoverWith")
}

/// Those of a sequence and of a stream.
fn slices(member: &str) -> bool {
    matches!(member, "take" | "drop" | "takeWhile" | "dropWhile")
}

/// Whether the member gives back some wrapper, a stream among them.
// port: src/extractors/plugins/scala/value-chains.ts#keepsWrapper@6cda9d770bfd
fn keeps_wrapper(member: &str) -> bool {
    maps(member) || chains(member) || slices(member) || matches!(member, "evalMap" | "evalTap" | "evalFilter" | "through")
}

/// What a compiled stream gives in its effect.
fn runs_compiled(member: &str) -> bool {
    matches!(member, "toList" | "toVector" | "to" | "drain" | "last" | "lastOrError" | "count" | "foldMonoid" | "onlyOrError" | "string")
}

/// What a member of a wrapper of the library returns: `ConnectionIO[Club]` mapped is `ConnectionIO[_]`, and the `value` of an
/// `OptionT[ConnectionIO, Club]` is one too. Only wrappers whose members are known to keep them: a `Map` may be mapped to pairs or
/// not. A `traverse` gives what its lambda returns (`handed`), mapped, whatever it runs over.
// port: src/extractors/plugins/scala/value-chains.ts#scalaLibraryMemberResult@b3f4c2ed734f
pub(crate) fn library_member_result<'t>(written: &'t str, member: &str, handed: Option<&'t str>) -> Option<Cow<'t, str>> {
    if let Some(handed) = handed.filter(|handed| !handed.is_empty()) {
        return if member == "traverse" { library_member_result(handed, "map", None) } else { None };
    }
    let Applied { head, name, arguments } = applied_type(written)?;
    // JavaScript writes this word for an argument that is not there (`OptionT[]`).
    let first = arguments.first().copied().unwrap_or("undefined");
    let names_effect = first != "Pure" && first.starts_with(|c: char| c.is_ascii_alphabetic()) && first.chars().all(|c| is_word(c) || c == '.');
    let in_first = || names_effect.then(|| format!("{first}[_]"));
    let kept = || Some(format!("{head}[_]"));
    let kept_over_first = || Some(format!("{head}[{first}, _]"));
    let gives = match name {
        "OptionT" | "EitherT" => match member {
            "value" | "getOrElse" | "getOrElseF" | "isDefined" | "isEmpty" => in_first(),
            _ if maps(member) || chains(member) => kept_over_first(),
            _ => None,
        },
        "Option" if maps(member) => kept(),
        "Option" => None,
        // A stream over an effect: what it is compiled to runs in that effect.
        "Stream" if arguments.len() == 2 => match member {
            "compile" => Some(format!("CompileOps[{first}, _]")),
            _ if keeps_wrapper(member) => kept_over_first(),
            _ => None,
        },
        "CompileOps" if runs_compiled(member) => in_first(),
        "CompileOps" => None,
        "List" | "Vector" | "Seq" | "IndexedSeq" | "LazyList" | "Stream" | "Array" | "Iterator" if maps(member) || chains(member) || slices(member) => kept(),
        "List" | "Vector" | "Seq" | "IndexedSeq" | "LazyList" | "Stream" | "Array" | "Iterator" => None,
        _ => {
            let is_effect = matches!(name, "IO" | "Task" | "ConnectionIO") || is_one_letter(head);
            let is_wrapper = matches!(name, "Either" | "Set" | "NonEmptyList" | "Nel" | "Chain" | "Future" | "Try");
            if is_effect && member == "attempt" && arguments.len() == 1 {
                Some(format!("{head}[Either[Throwable, {first}]]"))
            } else if (is_effect || is_wrapper) && (maps(member) || chains(member)) {
                kept()
            } else {
                None
            }
        }
    };
    gives.map(Cow::Owned)
}
