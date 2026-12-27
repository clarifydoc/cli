//! The element that a collection type states as it is written (`src/extractors/shared/collection-element.ts`). The
//! languages whose types look like these share it; a loop's variable, or what an iterator holds, is typed by it.

use crate::written::{after_word, is_dotted_name, trim_start};
use crate::{only, split_top_level, Split, Tail};
use js_regex::js_regex;
use link_api::ElementUse;
use model::{is_space, trim};
use std::borrow::Cow;

/// Types that hold a sequence of the one type written as their argument.
const SEQUENCES: [&str; 49] = [
    "Array",
    "ReadonlyArray",
    "Set",
    "ReadonlySet",
    "Iterable",
    "IterableIterator",
    "Iterator",
    "Collection",
    "Queue",
    "Stack",
    "list",
    "List",
    "set",
    "frozenset",
    "FrozenSet",
    "Sequence",
    "MutableSequence",
    "AbstractSet",
    "MutableSet",
    "Deque",
    "deque",
    "Generator",
    "tuple",
    "Tuple",
    "ArrayList",
    "LinkedList",
    "Vector",
    "HashSet",
    "TreeSet",
    "LinkedHashSet",
    "SortedSet",
    "NavigableSet",
    "Stream",
    "ArrayDeque",
    "IList",
    "ICollection",
    "IEnumerable",
    "IReadOnlyList",
    "IReadOnlyCollection",
    "IAsyncEnumerable",
    "ISet",
    "ImmutableList",
    "ImmutableArray",
    "ReadOnlyCollection",
    "ObservableCollection",
    "MutableList",
    "MutableCollection",
    "ReadOnlyList",
    "Seq",
];

/// `.` of a JavaScript pattern stops at these.
fn one_line(text: &str) -> bool {
    !text.contains(model::LINE_ENDS)
}

/// The arguments of a type where no bracket is open, each trimmed; the last one is there even where it is empty.
// port: src/extractors/shared/collection-element.ts#topLevelArgs@25ee84f46386
fn top_level_args(body: &str) -> Vec<&str> {
    split_top_level(body, Split { brackets: "<>[]()", quotes: "", trim: true, tail: Tail::Keep, ..Split::default() })
}

/// The one member of a union that is not a word for nothing (`Club[] | None`). Nothing where there are more: no element
/// is read from a union of two types.
fn only_member(written: &str) -> Option<&str> {
    only(written.split('|').map(trim).filter(|member| !matches!(*member, "" | "None" | "null" | "undefined")))
}

/// The element as the type states it, before it is known to be one plain name.
fn stated(t: &str) -> Option<&str> {
    // `[]Club`, `[11]Club`
    let behind = t.strip_prefix('[').and_then(|rest| rest.trim_start_matches(|c: char| c.is_ascii_digit()).strip_prefix(']')).map(trim_start);
    if let Some(element) = behind.filter(|element| !element.is_empty() && one_line(element)) {
        return Some(element);
    }
    if let Some(element) = t.strip_suffix("[]") {
        let within = element.strip_prefix('(').and_then(|rest| rest.strip_suffix(')')).filter(|within| one_line(within));
        return Some(within.unwrap_or(element));
    }
    let open = t.find(['<', '['])?;
    let inner = t[open + 1..].strip_suffix(['>', ']']).filter(|inner| !inner.is_empty())?;
    let name = t[..open].trim_end_matches(is_space);
    if !is_dotted_name(name) {
        return None;
    }
    let name = name.rsplit('.').next().unwrap_or(name);
    if !SEQUENCES.contains(&name) {
        return None;
    }
    match top_level_args(inner)[..] {
        [one] => Some(one),
        [one, "..."] if matches!(name, "tuple" | "Tuple") => Some(one),
        _ => None,
    }
}

/// The type without the words around it that name no other one: `typing.List[Club] | None` is a `List[Club]`.
fn element_of(written: &str) -> Option<&str> {
    let t = only_member(after_word(written, "readonly").unwrap_or(written))?;
    let t = t.strip_suffix('?').unwrap_or(t);
    let optional = t.strip_prefix("Optional[").and_then(|rest| rest.strip_suffix(']')).filter(|inner| !inner.is_empty() && one_line(inner));
    let element = trim(stated(optional.map_or(t, trim))?);
    let element = after_word(element, "readonly").unwrap_or(element);
    let quoted = ['\'', '"'].into_iter().find_map(|quote| element.strip_prefix(quote)?.strip_suffix(quote));
    let element = quoted.unwrap_or(element).trim_start_matches('*');
    let element = element.strip_suffix('?').unwrap_or(element);
    // Another collection, a function or a type written in place is no class: `string[][]`, `() => Club`.
    let named = !element.is_empty() && !element.ends_with(']') && !element.contains(|c| matches!(c, '|' | '&' | '(' | ')' | '{' | '}') || is_space(c));
    named.then_some(element)
}

/// The element of a declared collection: `Club` of `Club[]`, `list[Club]`, `IEnumerable<Club>`, `[]*Club` and
/// `List<Club>?`. Nothing for a map, whose loop hands out keys or entries, for a union, for a tuple of several types and
/// for an element that is not one name. Whether the project has a class of that name is for the linker to say.
// port: src/extractors/shared/collection-element.ts#collectionElementText@bdda7fe307fb
pub fn collection_element_text(written: &str) -> Option<Cow<'_, str>> {
    let written = trim(written);
    if !written.contains("typing.") && !written.contains("collections.") {
        return element_of(written).map(Cow::Borrowed);
    }
    let unqualified = js_regex!(r"\b(?:typing|collections(?:\.abc)?)\.", "g").replace(written, "");
    element_of(&unqualified).map(|element| Cow::Owned(element.to_string()))
}

/// The hook of a language whose types are written as [`collection_element_text`] knows them.
pub fn collection_element<'t>(written: &'t str, _: Option<ElementUse>) -> Option<Cow<'t, str>> {
    collection_element_text(written)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn each(cases: &[(&str, Option<&str>)]) {
        for (written, element) in cases {
            assert_eq!(collection_element_text(written).as_deref(), *element, "{written:?}");
        }
    }

    #[test]
    fn an_array_states_its_element() {
        each(&[
            ("Club[]", Some("Club")),
            ("readonly Club[]", Some("Club")),
            ("(Club)[]", Some("Club")),
            ("(readonly Club)[]", Some("Club")),
            ("(() => Club)[]", None),
            ("Club[][]", None),
            ("Box<Club>[]", Some("Box<Club>")),
            ("(\nClub)[]", None),
            ("[]*Club", Some("Club")),
            ("[11] league.Club", Some("league.Club")),
            ("[][]Club", Some("[]Club")),
            ("[]", None),
            ("[11]", None),
            ("[] Club\nBoot", None),
        ]);
    }

    #[test]
    fn a_listed_generic_states_its_one_argument() {
        each(&[
            ("List<Club>", Some("Club")),
            ("java.util.List <Club>?", Some("Club")),
            ("list['Club']", Some("Club")),
            ("list[\"Club?\"]", Some("Club")),
            ("list['Club\"]", Some("'Club\"")),
            ("Set<Club, Boot>", None),
            ("Set<Map<Boot, Club>>", None),
            ("Seq[Club]", Some("Club")),
            ("Squad<Club>", None),
            ("List<>", None),
            ("List", None),
            ("List<{ club: Club }>", None),
            ("tuple[Club, ...]", Some("Club")),
            ("tuple[Club]", Some("Club")),
            ("tuple[Club, Boot]", None),
            ("list[Club, ...]", None),
            (".List<Club>", None),
        ]);
    }

    #[test]
    fn a_type_that_may_be_absent_is_that_type() {
        each(&[
            ("Club[] | null", Some("Club")),
            ("None | list[Club]", Some("Club")),
            ("Club[] | Boot[]", None),
            ("Optional[List[Club]]", Some("Club")),
            ("Optional[]", Some("Optional")),
            ("null", None),
            ("", None),
        ]);
    }

    #[test]
    fn the_modules_of_python_go_wherever_they_stand() {
        each(&[
            ("typing.List[Club]", Some("Club")),
            ("collections.abc.Iterable[typing.Club]", Some("Club")),
            ("collections.deque[Club]", Some("Club")),
            ("typing.Optional[typing.List[Club]]", Some("Club")),
            ("retyping.List[Club]", Some("Club")),
            ("list[retyping.Club]", Some("retyping.Club")),
            ("list[typing_.Club]", Some("typing_.Club")),
        ]);
    }
}
