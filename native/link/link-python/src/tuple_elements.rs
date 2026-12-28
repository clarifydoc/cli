use link_api::TupleElements;
use link_shared::{split_top_level, Split, Tail};
use model::{trim, LINE_ENDS};
use std::borrow::Cow;

/// The type that is there where one may be missing: `T` for `Optional[T]`, `T | None`, `Union[T, None]` and a quoted `"T"`.
/// Nothing for a union of several.
// port: src/extractors/plugins/python/tuple-elements.ts#presentType@cc8a8411a675
fn present_type(written: &str) -> Option<&str> {
    let mut written = written;
    loop {
        let text = trim(written);
        let text = trim(unquoted(text).unwrap_or(text));
        let wrapped = arguments_of(text).filter(|(name, _)| matches!(*name, "Optional" | "Union"));
        let separator = if wrapped.is_some() { ',' } else { '|' };
        let arms = split_top_level(wrapped.map_or(text, |(_, inner)| inner), Split { separator, ..LIST });
        let mut arms = arms.into_iter().filter(|arm| *arm != "None");
        let arm = arms.next().filter(|_| arms.next().is_none())?;
        if arm == text {
            return Some(text);
        }
        written = arm;
    }
}

const LIST: Split = Split { separator: ',', brackets: "()[]{}", quotes: "\"'`", escapes: "", trim: true, tail: Tail::Blank, drop_blank: true };

/// `typing.Union[Club, None]`: `Union`, `Club, None`.
fn arguments_of(text: &str) -> Option<(&str, &str)> {
    let (name, rest) = text.strip_prefix("typing.").unwrap_or(text).split_once('[')?;
    rest.strip_suffix(']').filter(|inner| !inner.is_empty()).map(|inner| (name, inner))
}

/// What stands between two quotes of a kind around a text.
fn unquoted(text: &str) -> Option<&str> {
    ['\'', '"'].into_iter().find_map(|quote| text.strip_prefix(quote)?.strip_suffix(quote))
}

/// The types in `tuple[Club, Car]`, or the one of `tuple[Club, ...]` and `list[Club]`. A value that may be missing is unpacked as
/// if it were there. Nothing for a tuple of unknown length (`tuple[Club, *Rest]`).
// port: src/extractors/plugins/python/tuple-elements.ts#pythonTupleElements@9d146f23e69f
pub(crate) fn tuple_elements(written: &str) -> Option<TupleElements<'_>> {
    let (name, inner) = arguments_of(present_type(written)?)?;
    let is_tuple = matches!(name, "tuple" | "Tuple");
    if !is_tuple && !matches!(name, "list" | "List" | "Sequence") {
        return None;
    }
    let bare = |part| unquoted(part).filter(|inner| !inner.contains(LINE_ENDS)).unwrap_or(part);
    let parts: Vec<&str> = split_top_level(inner, LIST).into_iter().map(bare).collect();
    match parts[..] {
        _ if parts.iter().any(|part| part.starts_with('*')) => None,
        [each] if !is_tuple => Some(TupleElements::Each(each)),
        [each, "..."] if is_tuple => Some(TupleElements::Each(each)),
        [] => None,
        _ => (is_tuple && !parts.contains(&"...")).then(|| TupleElements::InOrder(parts.into_iter().map(Cow::Borrowed).collect())),
    }
}
