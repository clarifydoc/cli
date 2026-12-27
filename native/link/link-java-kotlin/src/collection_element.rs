use link_api::ElementUse;
use link_shared::collection_element_text;
use link_shared::written::{after_word, is_dotted_name, is_name, trim_start, type_arguments};
use model::trim;
use std::borrow::Cow;

/// Types of one value or of a stream whose argument is what a lambda on them is handed. The collections are the shared
/// reader's.
const WRAPPERS: [&str; 6] = ["Mono", "Flux", "CompletableFuture", "CompletionStage", "Optional", "Stream"];
const KOTLIN_WRAPPERS: [&str; 2] = ["Deferred", "Flow"];

/// The argument without its bound: `? extends Club`, `out Club`.
fn unbounded(argument: &str) -> &str {
    let wildcard = argument.strip_prefix('?').map(trim_start).and_then(|rest| after_word(rest, "extends").or_else(|| after_word(rest, "super")));
    wildcard.or_else(|| after_word(argument, "out")).unwrap_or(argument)
}

/// The element of a declared wrapper or collection. Nothing for a generic class of the project (`Box<Club>`), and nothing
/// for `Mono<List<Club>>`, whose element is a collection that no member call lands on.
// port: src/extractors/plugins/java-kotlin/wrapper-elements.ts#jvmElementText@0d49a508d7ba
fn element_of<'t>(written: &'t str, is_wrapper: impl Fn(&str) -> bool) -> Option<Cow<'t, str>> {
    if let Some(element) = collection_element_text(written) {
        return Some(element);
    }
    let t = trim(written);
    let (path, inner) = type_arguments(t.strip_suffix('?').map_or(t, trim))?;
    if !path.split('.').all(is_name) || !is_wrapper(path.rsplit('.').next()?) {
        return None;
    }
    Some(unbounded(trim(inner))).filter(|argument| is_dotted_name(argument)).map(Cow::Borrowed)
}

pub(crate) fn of_java<'t>(written: &'t str, _: Option<ElementUse>) -> Option<Cow<'t, str>> {
    element_of(written, |name| WRAPPERS.contains(&name))
}

pub(crate) fn of_kotlin<'t>(written: &'t str, _: Option<ElementUse>) -> Option<Cow<'t, str>> {
    element_of(written, |name| WRAPPERS.contains(&name) || KOTLIN_WRAPPERS.contains(&name))
}
