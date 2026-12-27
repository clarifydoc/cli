use link_api::ElementUse;
use link_shared::written::{after_word, is_name, is_word, split_type_args, trim_start, type_arguments};
use model::trim;
use std::borrow::Cow;

/// The type behind its references, with their lifetimes and `mut` (`&'a mut &Club`).
fn dereferenced(written: &str) -> &str {
    let mut t = trim(written);
    while let Some(rest) = t.strip_prefix('&') {
        t = trim_start(rest);
        let named = t.strip_prefix('\'').and_then(|rest| after_word(rest, &rest[..rest.find(|c| !is_word(c)).filter(|end| *end > 0)?]));
        t = named.unwrap_or(t);
        t = after_word(t, "mut").unwrap_or(t);
    }
    trim(t)
}

/// The type where it is the path of one class (`league::Club`).
// port: src/extractors/plugins/rust/collection-element.ts#classOf@912678c263ba
fn class_of(written: &str) -> Option<&str> {
    let t = dereferenced(written);
    (t.split("::").all(is_name) && t.rsplit("::").next()?.starts_with(|first: char| first.is_ascii_uppercase())).then_some(t)
}

fn element_of(written: &str, dereferences: bool) -> Option<&str> {
    let t = dereferenced(written);
    if let Some(rest) = t.strip_prefix('[') {
        let inner = rest.strip_suffix(']')?;
        return class_of(inner.rsplit_once(';').map_or(inner, |(element, _)| element));
    }
    let (path, inner) = type_arguments(t)?;
    if !path.split("::").all(is_name) {
        return None;
    }
    let args = split_type_args(inner);
    let first = *args.first()?;
    let name = path.rsplit("::").next()?;
    match name {
        "Box" | "Rc" | "Arc" | "Mutex" | "RwLock" | "RefCell" if dereferences => element_of(first, true).filter(|_| args.len() == 1),
        "HashMap" | "BTreeMap" | "IndexMap" if dereferences => class_of(args.get(1)?),
        "Box" | "Rc" | "Arc" => element_of(first, false).filter(|_| args.len() == 1 && first.starts_with('[')),
        "Vec" | "VecDeque" | "HashSet" | "BTreeSet" | "BinaryHeap" | "LinkedList" => class_of(first),
        _ => None,
    }
}

/// The type of `v` in `for v in &x`: the element of `Vec<Club>`, `&[Club]`, `[Club; 11]` or `Box<[Club]>`. An index
/// (`x[i]`) gives the value of a map too, and reaches through `Arc<…>` or `Mutex<…>` to the collection it holds.
// port: src/extractors/plugins/rust/collection-element.ts#rustCollectionElement@e4812e0f8c40
pub(crate) fn collection_element<'t>(written: &'t str, used: Option<ElementUse>) -> Option<Cow<'t, str>> {
    element_of(written, used == Some(ElementUse::Dereferenced)).map(Cow::Borrowed)
}
