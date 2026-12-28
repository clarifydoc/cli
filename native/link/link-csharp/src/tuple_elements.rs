use link_api::TupleElements;
use link_shared::written::{generic_parts, is_name, is_word, matching_paren, split_type_args, trim_end};
use model::{is_space, trim};
use std::borrow::Cow;

/// The types in `(Club, Player)`, in one whose elements have names, and in a `ValueTuple` or `Tuple`. A class with a
/// `Deconstruct` of its own is none of these, and neither is a tuple that may be null.
// port: src/extractors/plugins/csharp/tuple-elements.ts#csharpTupleElements@a73fbcca26a1
pub(crate) fn tuple_elements(written: &str) -> Option<TupleElements<'_>> {
    let text = trim(written);
    let parts: Vec<&str> = if text.starts_with('(') && text.ends_with(')') {
        // The bracket that opens is the one that closes at the end: not `(A, B).Foo(C)`.
        matching_paren(text, 0).filter(|close| *close == text.len() - 1)?;
        split_type_args(&text[1..text.len() - 1]).into_iter().map(without_name).collect()
    } else {
        generic_parts(text).filter(|(name, _)| matches!(*name, "ValueTuple" | "Tuple"))?.1
    };
    (parts.len() >= 2 && !parts.contains(&"")).then(|| TupleElements::InOrder(parts.into_iter().map(Cow::Borrowed).collect()))
}

/// `Club club` is `Club`; a type alone stays, also where white space is inside it (`Dictionary<string, Club>`).
// port: src/extractors/plugins/csharp/tuple-elements.ts#stripElementName@b55b0adc4447
fn without_name(element: &str) -> &str {
    let element = trim(element);
    let Some((before, _)) = element.rsplit_once(is_space).filter(|(_, name)| is_name(name)) else { return element };
    let before = trim_end(before);
    let ends_with_word = |word| before.strip_suffix(word).is_some_and(|rest| !rest.ends_with(is_word));
    if before.is_empty() || before.ends_with([',', '<', '(', '[']) || ["ref", "in", "out", "params"].into_iter().any(ends_with_word) {
        return element;
    }
    before
}
