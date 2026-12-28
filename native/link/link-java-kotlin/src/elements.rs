use link_api::{TupleElements, ValueHop};
use link_shared::written::{generic_parts, is_dotted_name};
use std::borrow::Cow;

fn is_list(name: &str) -> bool {
    matches!(name, "List" | "ArrayList" | "LinkedList" | "Vector" | "CopyOnWriteArrayList" | "MutableList" | "Deque" | "ArrayDeque" | "Array")
}

fn is_map(name: &str) -> bool {
    matches!(name, "Map" | "HashMap" | "TreeMap" | "LinkedHashMap" | "SortedMap" | "NavigableMap" | "ConcurrentMap" | "ConcurrentHashMap" | "MutableMap")
}

/// What `x.get(i)` and `x[i]` give on a declared list or map: the element, or the value and never the key. Only where that is
/// one plain name.
// port: src/extractors/plugins/java-kotlin/wrapper-elements.ts#jvmIndexedElement@40d34883c9e0
pub(crate) fn indexed_element(written: &str) -> Option<&str> {
    let (name, arguments) = generic_parts(written)?;
    let held = match arguments[..] {
        [element] if is_list(name) => element,
        [_, value] if is_map(name) => value,
        _ => return None,
    };
    is_dotted_name(held).then_some(held)
}

/// `first()` and `last()` give an element of a list only: those of a map are entries.
// port: src/extractors/plugins/java-kotlin/wrapper-elements.ts#kotlinIndexedElement@200923bd43b8
pub(crate) fn kotlin_indexed_element<'t>(written: &'t str, hop: ValueHop) -> Option<&'t str> {
    if matches!(hop.name, "first" | "last") && !generic_parts(written).is_some_and(|(name, _)| is_list(name)) {
        return None;
    }
    indexed_element(written)
}

/// The types in a `Pair<Club, Player>` and a `Triple`, each a named one. A class of the project by one of these names is told
/// from them only by the number of its arguments.
// port: src/extractors/plugins/java-kotlin/wrapper-elements.ts#kotlinTupleElements@777f48364cab
pub(crate) fn kotlin_tuple_elements(written: &str) -> Option<TupleElements<'_>> {
    let (name, arguments) = generic_parts(written)?;
    let named = |argument: &&str| {
        let argument = argument.strip_suffix('?').unwrap_or(argument);
        is_dotted_name(argument.split_once('<').filter(|(_, rest)| rest.ends_with('>')).map_or(argument, |(name, _)| name))
    };
    let fits = matches!((name, arguments.len()), ("Pair", 2) | ("Triple", 3)) && arguments.iter().all(named);
    fits.then(|| TupleElements::InOrder(arguments.into_iter().map(Cow::Borrowed).collect()))
}

/// Types of a library, beside the maps, whose operators hand the function that they are given what the one argument says.
fn hands_its_argument(name: &str) -> bool {
    let is_collection = matches!(
        name,
        "[]" | "List"
            | "ArrayList"
            | "LinkedList"
            | "Collection"
            | "Set"
            | "HashSet"
            | "LinkedHashSet"
            | "TreeSet"
            | "SortedSet"
            | "NavigableSet"
            | "Iterable"
            | "Iterator"
            | "ListIterator"
            | "Deque"
            | "ArrayDeque"
            | "Queue"
            | "Stack"
            | "Vector"
            | "Stream"
            | "Flux"
            | "CopyOnWriteArrayList"
            | "PriorityQueue"
            | "BlockingQueue"
    );
    is_collection || matches!(name, "Optional" | "Mono" | "CompletableFuture" | "CompletionStage" | "Page" | "Slice")
}

/// `Page<Club>` hands on a `Club`, and `Map<String, Club>` its key and its value.
// port: src/extractors/plugins/java-kotlin/element-types.ts#javaHandedArguments@d3926da0a460
pub(crate) fn java_handed_arguments(written: &str) -> Option<Vec<Cow<'_, str>>> {
    let (name, arguments) = generic_parts(written)?;
    let hands = match arguments.len() {
        2 => is_map(name),
        1 => hands_its_argument(name),
        _ => false,
    };
    hands.then(|| arguments.into_iter().map(Cow::Borrowed).collect())
}
