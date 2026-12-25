//! The repetitions and choices that `regress` 0.12 is given in another form.
//!
//! One inside another: it counts the rounds of the inner one anew in each round of the outer, and does not put the
//! count back when it goes back into an earlier round. So after a choice in its body the inner one may run once too
//! often, and one that can be empty may never end: `(?:(?:car||bus)?)+?x` hangs.
//!
//! The common form, `(?:…)?`, needs no count and is written as a choice. The others are refused, so that such a
//! pattern fails in its first test and not on some later text.
//!
//! One of a single character that takes as few as it can, `X*?`: before it tries the first way it reads as far as the
//! most would go, so for each comment of a file `[\s\S]*?` reads to the end of the file. A choice, `(?:X|[])*?`, goes
//! forward a round at a time.

use crate::tree::{Item, Sequence, Wide};

/// A place in the pattern, how many of its characters are left out there and what is written instead.
type Edit = (usize, usize, String);

/// `source` with those `(?:…)?` written as `(?:(?:…)|)`, those `X*?` as `(?:X|[])*?`, and the arms of a `wide` choice in
/// groups of a hundred: `regress` goes one call deeper for each arm, and thousands are more than the stack of a
/// WebAssembly module holds. None when it has a form that is refused.
pub fn without_counts(source: &str, items: &Sequence, wide: &[Wide]) -> Option<String> {
    let chars: Vec<char> = source.chars().collect();
    let mut edits = Vec::new();
    if !find(items, false, &chars, &mut edits) {
        return None;
    }
    for Wide { from, signs, end } in wide {
        edits.push((*from, 0, "(?:".into()));
        edits.extend(signs.iter().map(|&sign| (sign, 1, ")|(?:".into())));
        edits.push((*end, 0, ")".into()));
    }
    if edits.is_empty() {
        return Some(source.into());
    }
    edits.sort_unstable();
    let (mut written, mut at) = (String::with_capacity(source.len() + edits.len() * 3), 0);
    for (place, dropped, text) in edits {
        written.extend(&chars[at..place]);
        written.push_str(&text);
        at = place + dropped;
    }
    written.extend(&chars[at..]);
    Some(written)
}

/// The edits for `items`, which stand inside a repetition or not. False for a form that is refused.
fn find(items: &Sequence, repeated: bool, chars: &[char], edits: &mut Vec<Edit>) -> bool {
    items.iter().all(|item| match item {
        Item::Arms(arms) => arms.iter().all(|arm| find(arm, repeated, chars, edits)),
        // What a look-around passed over is not gone back into.
        Item::Look { arms, .. } => arms.iter().all(|arm| find(arm, false, chars, edits)),
        Item::Loop { least, most, greedy, body, place } => {
            if !greedy && *most == usize::MAX && is_one_character(body) {
                let one: String = chars[place.from..place.sign].iter().collect();
                let first = if *least > 0 { format!("{one}{{{least}}}") } else { String::new() };
                edits.push((place.from, place.end - place.from, format!("{first}(?:{one}|[])*?")));
                return true;
            }
            if repeated && has_choice(body) && !is_one_character(body) {
                match (least, most) {
                    (0, 1) if !can_be_empty(body) => {
                        edits.push((place.from, 0, if *greedy { "(?:" } else { "(?:|" }.into()));
                        edits.push((place.sign, place.end - place.sign, if *greedy { "|)" } else { ")" }.into()));
                    }
                    // Any number of rounds, none of them empty: the count is not asked.
                    (0, &usize::MAX) if !can_be_empty(body) => {}
                    _ => return false,
                }
            }
            find(body, repeated || *most > 1, chars, edits)
        }
        _ => true,
    })
}

/// `regress` runs these without a count.
fn is_one_character(body: &Sequence) -> bool {
    matches!(body[..], [Item::One { .. }])
}

fn has_choice(items: &Sequence) -> bool {
    items.iter().any(|item| match item {
        Item::Arms(_) => true,
        Item::Loop { least, most, body, .. } => least != most || has_choice(body),
        _ => false,
    })
}

fn can_be_empty(items: &Sequence) -> bool {
    items.iter().all(|item| match item {
        Item::One { .. } => false,
        Item::Arms(arms) => arms.iter().any(can_be_empty),
        Item::Loop { least, body, .. } => *least == 0 || can_be_empty(body),
        _ => true,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tree::read;

    fn written(source: &str) -> Option<String> {
        let tree = read(source, "").expect("a pattern it reads");
        without_counts(source, &tree.items, &tree.wide)
    }

    #[test]
    fn writes_an_optional_part_inside_a_repetition_as_a_choice() {
        assert_eq!(written(r"(?:&\s*(?:mut\s+)?)+").unwrap(), r"(?:&\s*(?:(?:mut\s+)|))+");
        assert_eq!(written(r"(?:(?:car|bus)??,){2}").unwrap(), r"(?:(?:|(?:car|bus)),){2}");
        assert_eq!(written(r"(?:é(?:a|b(?:c|d)?){0,1})*").unwrap(), r"(?:é(?:(?:a|b(?:(?:c|d)|))|))*");
    }

    #[test]
    fn writes_a_repetition_that_takes_little_so_that_it_reads_no_further() {
        assert_eq!(written(r"/\*[\s\S]*?\*/|é+?;").unwrap(), r"/\*(?:[\s\S]|[])*?\*/|é{1}(?:é|[])*?;");
        assert_eq!(written(r"(?:(\w){2,}?,)+").unwrap(), r"(?:(\w){2,}?,)+");
        assert_eq!(written(r"(?:\w{2,}?,\w{2,4}?)+").unwrap(), r"(?:\w{2}(?:\w|[])*?,\w{2,4}?)+");
    }

    #[test]
    fn leaves_a_repetition_whose_count_is_safe() {
        for source in [r"(?:car|bus)?x", r"(?:x(?:car)?)+", r"(?:\w+(?:\s*,\s*\w+)*;)*", r"(?:(?:a|b)?)?", r"(?:(?=(?:a|b){2})\w)+"] {
            assert_eq!(written(source).unwrap(), source);
        }
    }

    #[test]
    fn refuses_a_repetition_that_may_never_end() {
        for source in [r"(?:(?:car||bus)?)+?x", r"(?:(?:a|b?)*,)+", r"(?:(?:a|ab){2,3},?)+"] {
            assert_eq!(written(source), None, "{source}");
        }
    }
}
