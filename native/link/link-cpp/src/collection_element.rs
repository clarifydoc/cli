use js_regex::js_regex;
use link_api::ElementUse;
use link_shared::written::{is_name, split_type_args, type_arguments};
use model::{is_space, trim};
use std::borrow::Cow;

/// The containers that a loop walks through one element at a time, and whether more arguments may follow the element: the
/// allocator of `vector<Club, Pool>`, the size of `array<Club, 11>`. A map hands out pairs.
const CONTAINERS: [(&str, bool); 12] = [
    ("vector", true),
    ("list", true),
    ("deque", true),
    ("forward_list", true),
    ("set", true),
    ("multiset", true),
    ("unordered_set", true),
    ("unordered_multiset", true),
    ("array", true),
    ("span", false),
    ("initializer_list", false),
    ("valarray", false),
];

/// The types of the language and the standard library that are no class of a project. `u?int\d+_t` are beside them.
const VALUES: [&str; 13] = ["int", "long", "short", "char", "bool", "float", "double", "unsigned", "signed", "void", "size_t", "string", "wstring"];

/// The type without its qualifiers, `std::` and what refers to it at the end.
// port: src/extractors/plugins/cpp/collection-element.ts#strip@a69e2b5a60c6
fn strip(written: &str) -> String {
    let bare = js_regex!(r"\b(?:const|volatile|struct|class|typename)\b", "g").replace(written, " ");
    let bare = js_regex!(r"\bstd\s*::\s*", "g").replace(&*bare, "");
    trim(bare.trim_end_matches(|c| matches!(c, '&' | '*') || is_space(c))).to_string()
}

/// A generic type of the standard library: `/^([a-z_]+)\s*<([\s\S]+)>$/`.
fn library_generic(t: &str) -> Option<(&str, &str)> {
    type_arguments(t).filter(|(name, _)| !name.is_empty() && name.bytes().all(|b| b.is_ascii_lowercase() || b == b'_'))
}

fn is_value(name: &str) -> bool {
    let sized = || name.strip_prefix('u').unwrap_or(name).strip_prefix("int")?.strip_suffix("_t");
    VALUES.contains(&name) || sized().is_some_and(|bits| !bits.is_empty() && bits.bytes().all(|b| b.is_ascii_digit()))
}

/// The class that an element is, and whether a pointer holds it: a plain one or one of the library (`unique_ptr<Boot>`).
// port: src/extractors/plugins/cpp/collection-element.ts#classElement@c5886bf6ea86
fn class_element(written: &str) -> Option<(String, bool)> {
    let mut element = strip(written);
    let mut pointer = trim(&js_regex!(r"\b(?:const|volatile)\b", "g").replace(written, " ")).ends_with('*');
    if let Some((name, inner)) = library_generic(&element) {
        if !matches!(name, "shared_ptr" | "unique_ptr" | "weak_ptr") {
            return None;
        }
        element = strip(inner);
        pointer = true;
    }
    let path = element.strip_prefix("::").unwrap_or(&element);
    (path.split("::").all(is_name) && !is_value(&element)).then(|| (path.to_string(), pointer))
}

/// The element of a container and whether a pointer holds it, which tells `it->kick()` over `vector<Club>` from
/// `(*it)->kick()` over `vector<Club*>`.
// port: src/extractors/plugins/cpp/collection-element.ts#cppCollectionElementOf@6e59c738cad2
fn element_of(written: &str) -> Option<(String, bool)> {
    let text = strip(written);
    let (name, inner) = library_generic(&text)?;
    let (_, takes_more) = CONTAINERS.iter().find(|(container, _)| *container == name)?;
    match split_type_args(inner)[..] {
        [element] => class_element(element),
        [element, _, ..] if *takes_more => class_element(element),
        _ => None,
    }
}

/// The element of a declared container: `Player` of `std::vector<Player>`, `const std::array<Player, 11>&` and
/// `std::list<std::shared_ptr<Player>>`. An iterator is its element where that is a value (`it->kick()`), and only an
/// element that is a pointer has something behind it (`(*it)->kick()`).
// port: src/extractors/plugins/cpp/collection-element.ts#cppCollectionElement@7e4245992d7e
pub(crate) fn collection_element<'t>(written: &'t str, used: Option<ElementUse>) -> Option<Cow<'t, str>> {
    let (name, pointer) = element_of(written)?;
    used.is_none_or(|used| pointer == (used == ElementUse::Dereferenced)).then_some(Cow::Owned(name))
}
