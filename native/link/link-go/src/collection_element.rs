use link_api::ElementUse;
use link_shared::collection_element_text;
use link_shared::written::{is_name, trim_start};
use model::{is_space, trim};
use std::borrow::Cow;

/// Where the bracket at `open` is closed. In a string nothing counts, and a backslash passes over what follows it.
// port: src/extractors/plugins/go/syntax.ts#matchingClose@5dad10000339
fn matching_close(text: &str, open: usize) -> Option<usize> {
    let (mut depth, mut quote) = (0i32, None);
    let mut bytes = text.bytes().enumerate().skip(open);
    while let Some((at, byte)) = bytes.next() {
        match (quote, byte) {
            (Some(quote), b'\\') if quote != b'`' => {
                bytes.next();
            }
            (Some(open), _) => quote = Some(open).filter(|open| *open != byte),
            (None, b'"' | b'`' | b'\'') => quote = Some(byte),
            (None, b'(' | b'[' | b'{') => depth += 1,
            (None, b')' | b']' | b'}') => {
                depth -= 1;
                if depth == 0 {
                    return Some(at);
                }
            }
            _ => {}
        }
    }
    None
}

/// What a channel hands on: `chan Club`, `<-chan Club`, `chan<- Club`.
fn of_channel(t: &str) -> Option<&str> {
    let rest = t.strip_prefix("<-").map_or(t, trim_start).strip_prefix("chan")?;
    let after = trim_start(rest);
    (rest.starts_with(is_space) || rest.starts_with("<-")).then(|| after.strip_prefix("<-").unwrap_or(after))
}

/// The type of `v` in `for _, v := range x`: the element of a slice or an array, the value of a map, what a channel hands
/// on. A pointer is its class. A value received is asked about too (`<-x`), and that a channel alone has.
// port: src/extractors/plugins/go/collection-element.ts#goCollectionElement@f894ba7a9768
pub(crate) fn collection_element<'t>(written: &'t str, used: Option<ElementUse>) -> Option<Cow<'t, str>> {
    let received = used == Some(ElementUse::Received);
    let t = trim(written);
    let t = t.strip_prefix('*').unwrap_or(t);
    if let Some(element) = if received { None } else { collection_element_text(t) } {
        return Some(element);
    }
    let rest = if t.starts_with("map[") && !received { t.get(matching_close(t, 3)? + 1..) } else { of_channel(t) };
    let element = trim(rest?).trim_start_matches('*');
    let (package, name) = element.split_once('.').map_or((None, element), |(package, name)| (Some(package), name));
    (package.is_none_or(is_name) && is_name(name)).then_some(Cow::Borrowed(element))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_string_in_the_key_of_a_map_closes_nothing() {
        let close = |text| matching_close(text, 0);
        assert_eq!(close("[a[b](c){d}]e"), Some(11));
        assert_eq!(close(r#"["]"]"#), Some(4));
        assert_eq!(close(r#"["\"]"]"#), Some(6));
        assert_eq!(close(r"[`\`]"), Some(4));
        assert_eq!(close("['"), None);
        assert_eq!(close("["), None);
    }
}
