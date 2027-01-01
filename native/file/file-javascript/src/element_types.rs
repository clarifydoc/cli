//! The elements of a collection by its type, for what a loop or a callback binds of it.

use model::type_text::after_word;
use model::{is_space, only, split_top_level, trim, Split};

use crate::di::names_receiver_type;
use crate::records::Text;

/// What a collection holds.
#[derive(Debug, Clone, PartialEq)]
pub struct CollectionElement<'t> {
    pub element: Text<'t>,
    /// A loop over it gives pairs of a key and one of these.
    pub map: bool,
}

/// The element of `Club[]`, `Array<Club>`, `Set<Club>` and of `Map<string, Club>`. Nothing for another type, and for an
/// element that no call of a member lands on (`string[]`).
///
// port: src/extractors/plugins/javascript/element-types.ts#collectionElement@c806949da6f8
pub fn collection_element<'t>(of: Option<&str>) -> Option<CollectionElement<'t>> {
    let written = only(of?.split('|').map(trim).filter(|member| !matches!(*member, "" | "null" | "undefined")))?;
    let written = after_word(written, "readonly").unwrap_or(written);
    let (element, map) = if let Some(element) = written.strip_suffix("[]") {
        let within = element.strip_prefix('(').and_then(|rest| rest.strip_suffix(')')).filter(|within| !within.contains(['(', ')']));
        (within.unwrap_or(element), false)
    } else {
        let (collection, rest) = written.split_once('<')?;
        let inner = trim(rest.strip_suffix('>')?);
        if inner.is_empty() || inner.contains(model::LINE_ENDS) {
            return None;
        }
        match collection.trim_end_matches(is_space) {
            "Array" | "ReadonlyArray" | "Set" | "ReadonlySet" | "Iterable" | "IterableIterator" | "Iterator" | "Collection" | "Queue" | "Stack" => {
                (inner, false)
            }
            "Map" | "ReadonlyMap" | "WeakMap" => (map_value(inner)?, true),
            _ => return None,
        }
    };
    let element = trim(element);
    let element = after_word(element, "readonly").unwrap_or(element);
    (!element.is_empty() && names_receiver_type(element)).then(|| CollectionElement { element: element.to_string().into(), map })
}

/// The second of the two arguments of a map.
///
// port: src/extractors/plugins/javascript/request-schema.ts#splitTsTypeList@8ae6c23b4a06
fn map_value(arguments: &str) -> Option<&str> {
    let how = Split { separator: ',', brackets: "<>()[]{}", quotes: "'\"`", trim: true, drop_blank: true, ..Split::default() };
    match split_top_level(arguments, how)[..] {
        [_, value] => Some(value),
        _ => None,
    }
}

/// Methods of a list that hand the element to their callback as its first parameter. A set and a map have `forEach` alone.
///
// port: src/extractors/plugins/javascript/element-types.ts#ELEMENT_CALLBACKS@acf2fc821108
pub fn hands_element(method: &str) -> bool {
    matches!(method, "forEach" | "map" | "filter" | "find" | "findLast" | "findIndex" | "findLastIndex" | "some" | "every" | "flatMap" | "sort" | "toSorted")
}

/// Methods of a list that give one with the same elements.
///
// port: src/extractors/plugins/javascript/element-types.ts#KEEPS_ELEMENTS@dc836d1aeb0f
pub fn keeps_elements(method: &str) -> bool {
    matches!(method, "filter" | "slice" | "sort" | "toSorted" | "reverse" | "toReversed" | "concat" | "splice")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_collection_states_its_element() {
        let element = |written| collection_element(Some(written)).map(|found| (found.element.into_owned(), found.map));
        let known = |name: &str, map| Some((name.to_string(), map));
        for written in ["Club[]", " readonly Club[] | null", "( Club )[]", "Array <\n Club >", "Iterable<readonly Club>", "undefined | Set<Club>"] {
            assert_eq!(element(written), known("Club", false), "{written}");
        }
        assert_eq!(element("Map<string, Squad<Club, Player>>"), known("Squad<Club, Player>", true));
        for written in ["", "Club", "string[]", "Club[] | Player[]", "Club[][]", "Map<string>", "Array<>", "Array<{\n}>", "List<Club>", "(() => Club)[]"] {
            assert_eq!(element(written), None, "{written}");
        }
    }

    #[test]
    fn methods_hand_elements_on() {
        assert!(hands_element("forEach") && !hands_element("reduce") && keeps_elements("slice") && !keeps_elements("map"));
    }
}
