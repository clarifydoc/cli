//! What a member of a wrapper of the library gives back.

use link_shared::written::{after_last, is_word};
use link_shared::{split_top_level, Split};
use model::trim;
use std::borrow::Cow;

/// A type with its arguments: `cats.data.OptionT[F, Club]`.
pub(crate) struct Applied<'t> {
    head: &'t str,
    /// The last name of the head.
    pub(crate) name: &'t str,
    pub(crate) arguments: Vec<&'t str>,
}

// port: src/extractors/plugins/scala/value-chains.ts#appliedType@f04da5464d32
pub(crate) fn applied_type(written: &str) -> Option<Applied<'_>> {
    let (head, rest) = trim(written).split_once('[').filter(|(head, _)| !head.is_empty())?;
    let head = trim(head);
    let arguments = split_top_level(rest.strip_suffix(']')?, Split { brackets: "()[]", quotes: "", trim: true, ..Split::default() });
    Some(Applied { head, name: after_last(head, "."), arguments })
}

/// `F`: an effect that is passed in.
pub(crate) fn is_one_letter(name: &str) -> bool {
    name.len() == 1 && name.as_bytes()[0].is_ascii_uppercase()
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
