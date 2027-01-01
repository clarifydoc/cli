//! The elements of a tuple by its type.

use js_regex::js_regex;
use model::trim;
use model::type_text::after_word;

use crate::records::Text;

/// The types of `[Club, Player]`, `readonly [Club, Player]` and `[club: Club, player: Player]`. Nothing for a list of tuples,
/// for one with a rest or with an element that may be missing, and for an empty one.
///
// port: src/extractors/plugins/javascript/tuple-elements.ts#tupleElementsText@b28e72bc8bf8
pub fn tuple_elements_text<'t>(of: &str) -> Option<Vec<Text<'t>>> {
    let text = trim(of);
    let text = after_word(text, "readonly").unwrap_or(text);
    if !text.starts_with('[') || !text.ends_with(']') {
        return None;
    }
    let (mut parts, mut depth, mut start) = (Vec::new(), 0, 1);
    let bytes = text.as_bytes();
    for (at, byte) in bytes.iter().enumerate() {
        match byte {
            b'>' if at > 0 && bytes[at - 1] == b'=' => {}
            b'[' | b'(' | b'<' | b'{' => depth += 1,
            b']' | b')' | b'>' | b'}' => {
                depth -= 1;
                if depth == 0 && at < text.len() - 1 {
                    return None;
                }
            }
            b',' if depth == 1 => {
                parts.push(&text[start..at]);
                start = at + 1;
            }
            _ => {}
        }
    }
    parts.push(&text[start..text.len() - 1]);
    parts.into_iter().map(|part| Some(element(trim(part))?.to_string().into())).collect()
}

/// The type of one element without its label. Nothing for a rest, for one that may be missing, and where there is none.
fn element(part: &str) -> Option<&str> {
    let label = js_regex!(r"^[A-Za-z_$][\w$]*(\??)\s*:\s*").exec(part, 0);
    let written = label.as_ref().map_or(part, |label| &part[label.end()..]);
    let is_optional = label.is_some_and(|label| label.get(1).is_some_and(|mark| !mark.is_empty()));
    (!is_optional && !written.is_empty() && !written.starts_with('?') && !written.starts_with("...") && !written.ends_with('?')).then_some(written)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tuple_states_its_elements() {
        let elements = |of| tuple_elements_text(of).unwrap_or_default();
        assert_eq!(elements("[Club, Map<string, Player>]"), ["Club", "Map<string, Player>"]);
        assert_eq!(elements(" readonly [club: Club, on : (at: Match) => [Club, Player]] "), ["Club", "(at: Match) => [Club, Player]"]);
        for written in ["Club", "[]", "Club[]", "[Club, Player][]", "[Club, ...Player[]]", "[Club, Player?]", "[Club, player?: Player]", "[Club, ]", "["] {
            assert_eq!(tuple_elements_text(written), None, "{written}");
        }
    }
}
