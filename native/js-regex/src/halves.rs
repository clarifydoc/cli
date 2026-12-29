//! Repetitions that are counted, over a text with characters past U+FFFF.
//!
//! JavaScript reads such a character as two halves where a pattern has no `u`, and a count counts halves: `[^']{4,}` is
//! found in `🏆🏆`. `regress` counts characters. So a pattern with such a repetition (`Tree::counts`) is run on a copy of
//! such a text in which every half is a character of its own, one of U+E000 to U+E7FF. Those belong to no class but the
//! ones that hold the halves too: `.`, `\S`, `\W`, `\D`, `[^…]`. A place is told in bytes of the text itself. A match
//! that begins or ends inside a character reaches over all of it.
//!
//! The copy is made anew for each `exec`; `match_all`, `replace` and `split` make it once.

use crate::tree::character_escape;
use std::ops::Range;

/// From half a pair to the character that stands for it.
const MOVED: u32 = 0xe000 - 0xd800;

/// The bytes of a character past U+FFFF, and of one that stands for its half.
const WHOLE: usize = 4;
const HALF: usize = 3;

pub struct Halved {
    pub text: String,
    /// Where the characters past U+FFFF begin in the text itself.
    pairs: Vec<usize>,
}

impl Halved {
    /// None for a text without such a character.
    pub fn new(text: &str) -> Option<Halved> {
        // In pieces, which is read many bytes at a time.
        if !text.as_bytes().chunks(256).any(|piece| piece.iter().fold(false, |any, &b| any | (b >= 0xf0))) {
            return None;
        }
        let mut halved = Halved { text: String::with_capacity(text.len() + text.len() / 2), pairs: Vec::new() };
        for (at, c) in text.char_indices() {
            if c > '\u{ffff}' {
                halved.pairs.push(at);
            }
            push(&mut halved.text, c);
        }
        Some(halved)
    }

    /// The place in the copy for `at`, where a character begins in the text.
    pub fn place(&self, at: usize) -> usize {
        at + self.pairs.partition_point(|&pair| pair < at) * (2 * HALF - WHOLE)
    }

    /// The range in the text for one in the copy.
    pub fn range(&self, range: Range<usize>) -> Range<usize> {
        let (from, to) = (self.around(range.start), self.around(range.end));
        if range.is_empty() {
            to.end..to.end
        } else {
            from.start..to.end
        }
    }

    /// The place in the text for `at` in the copy, or the character that `at` is inside of.
    fn around(&self, at: usize) -> Range<usize> {
        const MORE: usize = 2 * HALF - WHOLE;
        // The place of the pair number n in the copy is `pairs[n] + n * MORE`; those before `at`.
        let (mut before, mut end) = (0, self.pairs.len());
        while before < end {
            let middle = usize::midpoint(before, end);
            if self.pairs[middle] + middle * MORE < at {
                before = middle + 1;
            } else {
                end = middle;
            }
        }
        match before.checked_sub(1).map(|last| (self.pairs[last], self.pairs[last] + last * MORE)) {
            Some((pair, place)) if at < place + 2 * HALF => pair..pair + WHOLE,
            _ => at - before * MORE..at - before * MORE,
        }
    }
}

/// `c`, or its two halves.
fn push(out: &mut String, c: char) {
    if c > '\u{ffff}' {
        let mut units = [0; 2];
        out.extend(c.encode_utf16(&mut units).iter().filter_map(|&half| char::from_u32(u32::from(half) + MOVED)));
    } else {
        out.push(c);
    }
}

/// The pattern for such a copy: its own characters past U+FFFF in halves. None when it asks for half a pair, as `\ud83c`.
pub fn halved(source: &str) -> Option<String> {
    let chars: Vec<char> = source.chars().collect();
    let (mut out, mut at) = (String::with_capacity(source.len()), 0);
    while let Some(&c) = chars.get(at) {
        let from = at;
        at += 1;
        if c != '\\' {
            push(&mut out, c);
            continue;
        }
        match character_escape(&chars, &mut at, false) {
            Some(None) => return None,
            Some(Some(c)) if c > '\u{ffff}' => push(&mut out, c),
            _ => out.extend(&chars[from..at]),
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_place_in_the_copy_is_one_in_the_text() {
        let text = "é🏆🏆a";
        let halved = Halved::new(text).unwrap();
        assert_eq!(halved.text, "é\u{e03c}\u{e7c6}\u{e03c}\u{e7c6}a");
        for (at, place) in [(0, 0), (2, 2), (6, 8), (10, 14), (11, 15)] {
            assert_eq!(halved.place(at), place);
            assert_eq!(halved.range(place..place), at..at);
        }
        assert_eq!(halved.range(5..11), 2..10);
        assert_eq!(halved.range(5..5), 6..6);
        assert!(Halved::new("éa").is_none());
    }

    #[test]
    fn a_pattern_has_its_characters_in_halves() {
        assert_eq!(super::halved(r"\s🏆[^\n\]é]{2,}\🏆").unwrap(), "\\s\u{e03c}\u{e7c6}[^\\n\\]é]{2,}\u{e03c}\u{e7c6}");
        assert_eq!(super::halved(r"[^\ud83c]{2}"), None);
    }
}
