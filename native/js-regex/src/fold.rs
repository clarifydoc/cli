//! The `i` flag without `u`, as JavaScript folds. `regress` takes `ſ` for an `s` and `ı` for an `i` here, in a class
//! and in `\w` too, where JavaScript never folds a character outside ASCII to one inside; and it folds a few letters
//! whose capital is two characters. So such a pattern is given to it without the flag, each letter written out in all
//! its cases: `/bay\d/i` becomes `[bB][aA][yY]\d`.

use std::collections::BTreeSet;
use std::sync::LazyLock;

/// The pattern that finds without the `i` flag what `source` finds with it. None for a form this does not rewrite: half
/// a surrogate pair, an octal escape, and flags inside the pattern.
///
/// A group's own text is compared by `regress` (`\1` keeps the flag for itself), so there the difference stays.
pub fn without_case(source: &str, groups: usize) -> Option<String> {
    let mut rewriting = Rewriting { chars: source.chars().collect(), at: 0, groups, written: String::with_capacity(source.len() * 3) };
    while let Some(c) = rewriting.next() {
        rewriting.part(c)?;
    }
    Some(rewriting.written)
}

struct Rewriting {
    chars: Vec<char>,
    at: usize,
    groups: usize,
    written: String,
}

/// What an escape stands for.
enum Escape {
    One(char),
    /// Anything else, in the pattern's own letters.
    Other(String),
}

impl Rewriting {
    fn peek(&self, ahead: usize) -> Option<char> {
        self.chars.get(self.at + ahead).copied()
    }

    fn next(&mut self) -> Option<char> {
        let c = self.peek(0)?;
        self.at += 1;
        Some(c)
    }

    fn part(&mut self, c: char) -> Option<()> {
        match c {
            '[' => return self.class(),
            '(' if self.peek(0) == Some('?') => return self.group_sign(),
            '\\' => match self.escape(false)? {
                Escape::One(c) => self.letter(c),
                Escape::Other(text) => self.written.push_str(&text),
            },
            _ if c.is_ascii() && !c.is_ascii_alphabetic() => self.written.push(c),
            _ => self.letter(c),
        }
        Some(())
    }

    /// `(?:`, `(?=` and the like, and a name, whose letters stay as they are.
    fn group_sign(&mut self) -> Option<()> {
        self.written.push('(');
        let named = self.peek(1) == Some('<') && !matches!(self.peek(2), Some('=' | '!'));
        if named {
            return self.copy_through('>');
        }
        let sign = self.next()?;
        self.written.push(sign);
        // `(?i:`
        (!self.peek(0)?.is_ascii_alphabetic()).then_some(())
    }

    fn copy_through(&mut self, last: char) -> Option<()> {
        loop {
            let c = self.next()?;
            self.written.push(c);
            if c == last {
                return Some(());
            }
        }
    }

    /// A character that stands for itself, in all its cases.
    fn letter(&mut self, c: char) {
        let others = others(c);
        if others.is_empty() {
            push(&mut self.written, c);
            return;
        }
        self.written.push('[');
        push(&mut self.written, c);
        others.into_iter().for_each(|c| push(&mut self.written, c));
        self.written.push(']');
    }

    fn escape(&mut self, in_class: bool) -> Option<Escape> {
        let c = self.next()?;
        let same = |c: char| Escape::Other(format!("\\{c}"));
        Some(match c {
            'd' | 'D' | 'w' | 'W' | 's' | 'S' => same(c),
            'b' | 'B' if !in_class => same(c),
            // A range can begin with one of these, or end.
            'b' => Escape::One('\u{8}'),
            't' => Escape::One('\t'),
            'n' => Escape::One('\n'),
            'v' => Escape::One('\u{b}'),
            'f' => Escape::One('\u{c}'),
            'r' => Escape::One('\r'),
            '0' if !self.peek(0).is_some_and(|c| c.is_ascii_digit()) => Escape::One('\0'),
            'x' => Escape::One(self.hex(2)?),
            'u' => Escape::One(self.hex(4)?),
            '1'..='9' if !in_class => {
                let mut number = String::from(c);
                while let Some(digit) = self.peek(0).filter(char::is_ascii_digit) {
                    number.push(digit);
                    self.at += 1;
                }
                (number.parse::<usize>().ok()? <= self.groups).then(|| Escape::Other(format!("(?i:\\{number})")))?
            }
            'k' if !in_class && self.peek(0) == Some('<') => {
                let name: String = self.chars[self.at..].iter().take_while(|&&c| c != '>').collect();
                self.at += name.chars().count() + 1;
                Escape::Other(format!("(?i:\\k{name}>)"))
            }
            _ if c.is_ascii_alphanumeric() => return None,
            _ => Escape::One(c),
        })
    }

    fn hex(&mut self, digits: usize) -> Option<char> {
        let text: String = self.chars.get(self.at..self.at + digits)?.iter().collect();
        self.at += digits;
        // Half a pair is no character.
        text.bytes().all(|b| b.is_ascii_hexdigit()).then(|| char::from_u32(u32::from_str_radix(&text, 16).ok()?))?
    }

    fn class(&mut self) -> Option<()> {
        self.written.push('[');
        if self.peek(0) == Some('^') {
            self.at += 1;
            self.written.push('^');
        }
        let mut added = BTreeSet::new();
        loop {
            let from = match self.next()? {
                ']' => break,
                '\\' => self.escape(true)?,
                c => Escape::One(c),
            };
            let is_range = self.peek(0) == Some('-') && self.peek(1).is_some_and(|c| c != ']');
            match from {
                Escape::One(from) if is_range => {
                    self.at += 1;
                    let to = match self.next()? {
                        '\\' => self.escape(true)?,
                        c => Escape::One(c),
                    };
                    let Escape::One(to) = to else { return None };
                    push(&mut self.written, from);
                    self.written.push('-');
                    push(&mut self.written, to);
                    others_of_range(from, to, &mut added);
                }
                Escape::One(c) => {
                    push(&mut self.written, c);
                    added.extend(others(c));
                }
                Escape::Other(text) => {
                    self.written.push_str(&text);
                    if self.peek(0) == Some('-') {
                        self.at += 1;
                        self.written.push_str("\\-");
                    }
                }
            }
        }
        added.into_iter().for_each(|c| push(&mut self.written, c));
        self.written.push(']');
        Some(())
    }
}

/// Writes a character that stands for itself, in a class or outside one.
fn push(written: &mut String, c: char) {
    if c.is_ascii() && !c.is_ascii_alphanumeric() {
        written.push_str(&format!("\\x{:02x}", c as u32));
    } else {
        written.push(c);
    }
}

/// JavaScript's Canonicalize without `u`: the capital, when it is one character and does not leave or enter ASCII.
fn canonical(c: char) -> char {
    if c.is_ascii() {
        return c.to_ascii_uppercase();
    }
    let mut capital = c.to_uppercase();
    match (capital.next(), capital.next()) {
        // A character past U+FFFF is two to JavaScript here, and neither has cases.
        (Some(capital), None) if !capital.is_ascii() && c.len_utf16() == 1 && capital.len_utf16() == 1 => capital,
        _ => c,
    }
}

/// The characters outside ASCII that have another capital, by it.
static SMALL: LazyLock<Vec<(char, char)>> = LazyLock::new(|| {
    let mut small: Vec<_> = ('\u{80}'..='\u{ffff}').map(|c| (canonical(c), c)).filter(|(capital, c)| capital != c).collect();
    small.sort_unstable();
    small
});

/// The other characters `c` is equal to.
fn others(c: char) -> Vec<char> {
    if c.is_ascii_alphabetic() {
        return vec![(c as u8 ^ 0x20) as char];
    }
    if c.is_ascii() || c.len_utf16() > 1 {
        return Vec::new();
    }
    let capital = canonical(c);
    let from = SMALL.partition_point(|&(own, _)| own < capital);
    let small = SMALL[from..].iter().take_while(|&&(own, _)| own == capital).map(|&(_, c)| c);
    std::iter::once(capital).chain(small).filter(|&other| other != c).collect()
}

fn others_of_range(from: char, to: char, added: &mut BTreeSet<char>) {
    added.extend((from.min('\u{80}')..=to.min('\u{7f}')).flat_map(others));
    if !to.is_ascii() {
        for &(capital, small) in SMALL.iter() {
            // With three of a kind the range may hold one that is neither the capital nor this one.
            if (from..=to).contains(&capital) || (from..=to).contains(&small) {
                added.extend(others(small));
                added.insert(small);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rewritten(source: &str, groups: usize) -> String {
        without_case(source, groups).expect("a form it rewrites")
    }

    #[test]
    fn writes_each_letter_in_both_cases() {
        assert_eq!(rewritten(r"bay\d+", 0), r"[bB][aA][yY]\d+");
        assert_eq!(rewritten(r"(?<slot>car)\x41(?:_)", 1), r"(?<slot>[cC][aA][rR])[Aa](?:_)");
        assert_eq!(rewritten(r"[^a-cX\w-]", 0), r"[^a-cX\w\-ABCx]");
        assert_eq!(rewritten(r"\n[\t-\r\b]\b", 0), r"\x0a[\x09-\x0d\x08]\b");
        assert_eq!(rewritten(r"(['x])\1", 1), r"([\x27xX])(?i:\1)");
        assert_eq!(rewritten(r"(?<q>x)\k<q>", 1), r"(?<q>[xX])(?i:\k<q>)");
    }

    #[test]
    fn folds_no_character_into_ascii_or_out_of_it() {
        assert_eq!(canonical('ı'), 'ı');
        assert_eq!(canonical('ſ'), 'ſ');
        assert_eq!(canonical('é'), 'É');
        assert_eq!(others('σ'), ['Σ', 'ς']);
        assert_eq!(others('s'), ['S']);
        assert_eq!(others('ß'), []);
    }

    #[test]
    fn leaves_a_form_it_does_not_know() {
        for source in [r"\101", r"(?i:goal)", r"[\1]", r"\cJ", r"\ud83d"] {
            assert_eq!(without_case(source, 0), None, "{source}");
        }
    }
}
