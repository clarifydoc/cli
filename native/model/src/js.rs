//! What JavaScript does with text and numbers where Rust's own functions do something else.

use std::borrow::Cow;
use std::cmp::Ordering;
use std::ops::Range;

/// A text that need not be there, as a template literal writes it: a key made from the first item of an empty list spells
/// `undefined`.
pub fn spelled(text: Option<&str>) -> &str {
    text.unwrap_or("undefined")
}

/// What ends a line in JavaScript: `.` of a pattern takes none of them.
pub const LINE_ENDS: [char; 4] = ['\n', '\r', '\u{2028}', '\u{2029}'];

/// What `\s` of JavaScript takes: unlike Rust's white space U+FEFF is part of it and U+0085 is not.
pub fn is_space(c: char) -> bool {
    c == '\u{feff}' || (c != '\u{85}' && c.is_whitespace())
}

/// A text without its white space.
pub fn without_space(text: &str) -> Cow<'_, str> {
    if text.contains(is_space) {
        text.chars().filter(|c| !is_space(*c)).collect::<String>().into()
    } else {
        text.into()
    }
}

/// `String.prototype.trim`.
pub fn trim(text: &str) -> &str {
    text.trim_matches(is_space)
}

/// `String.prototype.trimStart`.
pub fn trim_start(text: &str) -> &str {
    text.trim_start_matches(is_space)
}

/// `String.prototype.trimEnd`.
pub fn trim_end(text: &str) -> &str {
    text.trim_end_matches(is_space)
}

/// `\w`.
pub fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// Whether a name can begin with it: `[A-Za-z_]`.
pub fn begins_name(c: char) -> bool {
    c.is_ascii_alphabetic() || c == '_'
}

/// `/^[A-Za-z_]\w*$/`.
pub fn is_name(text: &str) -> bool {
    text.starts_with(begins_name) && text.chars().all(is_word)
}

/// The same as `is_word` for a byte of a text: those of a character past ASCII are none.
pub fn is_word_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

/// The beginning of a text, of so many UTF-16 units at most: `slice(0, count)`. A character of two units that would be cut in the
/// middle is not in it.
// port: src/core/cut-text.ts#insideCharacter@37b4b4050a53
pub fn first_units(text: &str, count: usize) -> &str {
    if text.len() <= count {
        return text;
    }
    let mut room = count;
    let end = text.char_indices().find(|(_, c)| {
        let left = room.checked_sub(c.len_utf16());
        room = left.unwrap_or(0);
        left.is_none()
    });
    end.map_or(text, |(end, _)| &text[..end])
}

/// The same of its end: `slice(-count)`.
pub fn last_units(text: &str, count: usize) -> &str {
    let mut room = count;
    let kept = text.chars().rev().take_while(|c| {
        let left = room.checked_sub(c.len_utf16());
        room = left.unwrap_or(0);
        left.is_some()
    });
    &text[text.len() - kept.map(char::len_utf8).sum::<usize>()..]
}

/// The first `max` characters of a text, without the first half of a character that needs two, and without a joiner that is left
/// hanging behind the first part of a joined emoji.
// port: src/core/cut-text.ts#cutText@1f9a9535f005
pub fn cut_text(text: &str, max: usize) -> &str {
    let cut = first_units(text, max);
    match cut.strip_suffix('\u{200d}') {
        Some(less) if cut.len() < text.len() => less,
        _ => cut,
    }
}

/// A part of a text, which is borrowed where the text is.
pub fn cut<'t>(text: &Cow<'t, str>, part: Range<usize>) -> Cow<'t, str> {
    match text {
        Cow::Borrowed(text) => Cow::Borrowed(&text[part]),
        Cow::Owned(text) => Cow::Owned(text[part].to_string()),
    }
}

/// The order `<` and `sort()` give two strings: by UTF-16 unit. Rust compares by character, which differs where one past
/// U+FFFF (two units, from U+D800 on) meets one from U+E000 on.
// port: src/core/ordinal.ts#byOrdinal@e7f178d4f1de
pub fn compare(a: &str, b: &str) -> Ordering {
    match a.bytes().zip(b.bytes()).position(|(x, y)| x != y) {
        None => a.len().cmp(&b.len()),
        Some(at) => {
            // The bytes order characters by number. Two units are written for one that begins with 0xf0 or more, and
            // they come before the characters from U+E000 on, which begin with 0xee or 0xef.
            match (a.as_bytes()[at], b.as_bytes()[at]) {
                (0xf0.., 0xee | 0xef) => Ordering::Less,
                (0xee | 0xef, 0xf0..) => Ordering::Greater,
                (x, y) => x.cmp(&y),
            }
        }
    }
}

/// The number a key spells that an object lists before its other keys: `0` to `4294967294`, written as JavaScript would.
pub fn array_index(key: &str) -> Option<u32> {
    let bytes = key.as_bytes();
    if bytes.is_empty() || bytes.len() > 10 || !bytes.iter().all(u8::is_ascii_digit) || (bytes[0] == b'0' && bytes.len() > 1) {
        return None;
    }
    key.parse().ok().filter(|&index| index != u32::MAX)
}

/// A finite number as JavaScript writes it: the shortest digits that give it back, with an exponent below 1e-6 and from
/// 1e21 on. A zero has no sign.
pub fn number(value: f64) -> String {
    debug_assert!(value.is_finite());
    if value == 0.0 {
        return "0".to_string();
    }
    let sign = if value < 0.0 { "-" } else { "" };
    // `d.ddde-7`: the fewest digits, and the power of ten of the first. Where two texts of that length are equally near,
    // JavaScript takes the even one, as rounding to that many digits does; beside a power of two, that rounding can give
    // the next number, and is not taken.
    let shortest = format!("{:e}", value.abs());
    let digits = shortest.bytes().take_while(|byte| *byte != b'e').filter(u8::is_ascii_digit).count();
    let rounded = format!("{:.*e}", digits - 1, value.abs());
    let written = if rounded.parse() == Ok(value.abs()) { rounded } else { shortest };
    let (digits, exponent) = written.split_once('e').expect("an exponent is always written");
    let digits = digits.replace('.', "");
    let exponent: i32 = exponent.parse().expect("the exponent is a number");
    let count = digits.len() as i32;
    let body = match exponent {
        -6..=-1 => format!("0.{}{digits}", "0".repeat((-exponent - 1) as usize)),
        0..=20 if exponent + 1 >= count => format!("{digits}{}", "0".repeat((exponent + 1 - count) as usize)),
        0..=20 => format!("{}.{}", &digits[..exponent as usize + 1], &digits[exponent as usize + 1..]),
        _ => {
            let (first, rest) = digits.split_at(1);
            let point = if rest.is_empty() { "" } else { "." };
            format!("{first}{point}{rest}e{}{}", if exponent < 0 { '-' } else { '+' }, exponent.abs())
        }
    };
    format!("{sign}{body}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_part_of_a_text_is_counted_as_javascript_counts() {
        assert_eq!([0, 1, 2, 3, 4, 5, 9].map(|count| first_units("aé\u{1f3c6}b", count)), ["", "a", "aé", "aé", "aé\u{1f3c6}", "aé\u{1f3c6}b", "aé\u{1f3c6}b"]);
        assert_eq!([0, 1, 2, 3, 4, 9].map(|count| last_units("aé\u{1f3c6}b", count)), ["", "b", "b", "\u{1f3c6}b", "é\u{1f3c6}b", "aé\u{1f3c6}b"]);
    }

    #[test]
    fn trim_removes_what_javascript_calls_white_space() {
        let spaces = "\t\n\u{b}\u{c}\r \u{a0}\u{1680}\u{2000}\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}";
        assert_eq!(trim(&format!("{spaces}Club A{spaces}")), "Club A");
        // Next line, a zero-width space and a word joiner are none.
        for kept in ["\u{85}Club\u{85}", "\u{200b}Club", "Club\u{2060}", "\u{180e}Club"] {
            assert_eq!(trim(kept), kept);
        }
        assert_eq!(trim(spaces), "");
        assert_eq!((without_space(&format!("Club{spaces}<{spaces}A>")), without_space("a\u{85}b")), ("Club<A>".into(), "a\u{85}b".into()));
        assert_eq!((trim_start("\u{feff} a b\u{a0}"), trim_end("\u{feff} a b\u{a0}")), ("a b\u{a0}", "\u{feff} a b"));
    }

    #[test]
    fn a_word_is_of_ascii_letters() {
        for c in ('\0'..'\u{250}').chain(['\u{212a}', '\u{ff21}']) {
            assert_eq!(is_word(c), matches!(c, 'a'..='z' | 'A'..='Z' | '0'..='9' | '_'), "{c:?}");
            assert_eq!(is_word(c), c.to_string().bytes().all(is_word_byte), "{c:?}");
            assert_eq!(begins_name(c), is_word(c) && !c.is_ascii_digit(), "{c:?}");
        }
    }

    #[test]
    fn a_text_is_cut_by_the_characters_that_javascript_counts() {
        assert_eq!(cut_text("Ärger", 5), "Ärger");
        assert_eq!(cut_text("Ärger", 4), "Ärge");
        assert_eq!(cut_text("club", 0), "");
    }

    #[test]
    fn no_half_of_a_character_and_no_joiner_is_left() {
        assert_eq!(cut_text("go\u{1f3c1}", 3), "go");
        assert_eq!(cut_text("go\u{1f3c1}!", 4), "go\u{1f3c1}");
        assert_eq!(cut_text("\u{1f468}\u{200d}\u{1f527}", 3), "\u{1f468}", "the joiner of a mechanic");
        assert_eq!(cut_text("\u{1f468}\u{200d}\u{1f527}", 4), "\u{1f468}", "and with half of what it joins");
        assert_eq!(cut_text("a\u{200d}\u{200d}b", 3), "a\u{200d}", "one joiner alone");
    }

    #[test]
    fn a_key_from_an_empty_list_spells_undefined() {
        let key = |goals: &[&str]| format!("{}|3", spelled(goals.first().copied()));
        assert_eq!((key(&["header", "volley"]), key(&[])), ("header|3".to_string(), "undefined|3".to_string()));
    }

    #[test]
    fn strings_compare_by_utf_16_unit() {
        let units = |s: &str| s.encode_utf16().collect::<Vec<u16>>();
        let parts = ["", "a", "b", "é", "ß", "\u{7ff}", "\u{800}", "\u{d7ff}", "\u{e000}", "\u{fb01}", "\u{ffff}", "\u{10000}", "😀", "😁", "\u{10ffff}"];
        for a in parts {
            for b in parts {
                for (x, y) in [(a.to_string(), b.to_string()), (format!("x{a}z"), format!("x{b}")), (format!("{a}😀"), format!("{a}{b}"))] {
                    assert_eq!(compare(&x, &y), units(&x).cmp(&units(&y)), "{x:?} against {y:?}");
                }
            }
        }
        assert_eq!(compare("😀", "\u{fb01}"), Ordering::Less);
        assert_eq!("😀".cmp("\u{fb01}"), Ordering::Greater);
    }

    #[test]
    fn a_key_is_a_whole_number_only_as_javascript_writes_it() {
        assert_eq!(array_index("0"), Some(0));
        assert_eq!(array_index("4294967294"), Some(u32::MAX - 1));
        for key in ["", "00", "01", "-1", "+1", "1.0", "1e3", " 1", "4294967295", "42949672940", "١"] {
            assert_eq!(array_index(key), None, "{key}");
        }
    }

    #[test]
    fn numbers_are_written_as_javascript_writes_them() {
        // What `String(x)` gives in Node.
        for (value, text) in [
            (0.0, "0"),
            (-0.0, "0"),
            (1.0, "1"),
            (-1.5, "-1.5"),
            (0.1 + 0.2, "0.30000000000000004"),
            (100.0, "100"),
            (123456.789, "123456.789"),
            (1.0 / 3.0, "0.3333333333333333"),
            (0.000001, "0.000001"),
            (0.00000123, "0.00000123"),
            (0.0000001, "1e-7"),
            (0.000000123, "1.23e-7"),
            (1e20, "100000000000000000000"),
            (123456789012345680000.0, "123456789012345680000"),
            (1e21, "1e+21"),
            (1.5e300, "1.5e+300"),
            (5e-324, "5e-324"),
            (f64::MAX, "1.7976931348623157e+308"),
            (9007199254740993.0, "9007199254740992"),
            (48.0067, "48.0067"),
            // Halfway between two texts.
            (1224318199616205.0 / 8.0, "153039774952025.62"),
            (52103527253905.0 / 32.0, "1628235226684.5312"),
            (4503599627370495.5, "4503599627370495.5"),
            // The nearest text of 16 digits is that of the next number down.
            (2f64.powi(-44), "5.684341886080802e-14"),
        ] {
            assert_eq!(number(value), text);
            assert_eq!(text.parse::<f64>().unwrap(), value);
        }
    }
}
