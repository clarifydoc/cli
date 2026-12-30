//! What a literal makes: `Club{Name: "x"}` is written as no call, and makes its type as `new Club()` does elsewhere.

use std::borrow::Cow;
use std::cell::OnceCell;

use js_regex::{column, js_regex};
use model::{is_word_byte, trim_end};

use crate::{Call, Forms, Function};

/// How a language writes a literal that makes a type (`StructLiteralRules`).
#[derive(Debug, Clone, Copy)]
pub struct LiteralRules {
    /// Stands between the names of a path to a type.
    pub separator: &'static str,
    /// A type has a capital letter.
    pub is_capital: bool,
    /// The words that a value stands behind.
    pub lead_words: &'static [&'static str],
    pub not_types: &'static [&'static str],
}

/// The lines of a file as literals are read of them, each without comments and strings from the first use on. A place in one
/// is a place of the line.
pub struct Made<'f, 't> {
    forms: &'f Forms<'t>,
    line_comment: &'static str,
    rules: LiteralRules,
    lines: Vec<OnceCell<Cow<'t, str>>>,
}

impl<'f, 't> Made<'f, 't> {
    pub fn new(forms: &'f Forms<'t>, line_comment: &'static str, rules: LiteralRules) -> Self {
        Made { forms, line_comment, rules, lines: vec![OnceCell::new(); forms.count()] }
    }

    fn line(&self, row: usize) -> &str {
        self.lines[row].get_or_init(|| blanked(self.forms.raw[row].text, self.line_comment))
    }

    /// Adds a call for each literal of a function's body. What stands before its first brace names types and makes none.
    ///
    // port: src/extractors/plugins/shared/struct-literals.ts#withStructLiteralCalls@759e7f59da51
    pub fn add_calls(&self, function: &mut Function<'t>) {
        let end = (function.end_line as usize).min(self.forms.count());
        let mut is_open = false;
        for row in function.line as usize - 1..end {
            let raw = self.forms.raw[row].text;
            if !raw.contains('{') {
                continue;
            }
            let line = self.line(row);
            for (brace, _) in line.match_indices('{') {
                if !std::mem::replace(&mut is_open, true) {
                    continue;
                }
                let Some(at) = self.made_at(line, brace).filter(|_| !self.is_pattern(row, brace, end)) else { continue };
                let mut call = Call::new(&raw[at..at + trim_end(&line[at..brace]).len()], row as u32 + 1, column(raw, at) as u32);
                call.facts_mut().constructs = true;
                function.calls.push(call);
            }
        }
    }

    /// Where the path of the type begins that is made before a brace.
    fn made_at(&self, line: &str, brace: usize) -> Option<usize> {
        let rules = &self.rules;
        let text = trim_end(&line[..brace]);
        let mut at = text.len();
        loop {
            let from = text[..at].bytes().rposition(|byte| !is_word_byte(byte)).map_or(0, |last| last + 1);
            let first = text.as_bytes()[from..at].first()?;
            if first.is_ascii_digit() || rules.is_capital && at == text.len() && !first.is_ascii_uppercase() {
                return None;
            }
            at = from;
            match text[..at].strip_suffix(rules.separator) {
                Some(before) if before.bytes().next_back().is_some_and(is_word_byte) => at = before.len(),
                _ => break,
            }
        }
        let (before, name) = text.split_at(at);
        let leaf = name.rsplit(rules.separator).next().unwrap_or_default();
        // The member of a value or of a result is no path to a type.
        if rules.not_types.contains(&leaf) || rules.not_types.contains(&name) || before.ends_with(['.']) || before.ends_with("::") {
            return None;
        }
        // `a && b {` is a condition, and `*c = d` no type.
        if trim_end(before).ends_with("&&") {
            return None;
        }
        let before = before.strip_suffix('&').unwrap_or(before);
        let trimmed = trim_end(before);
        // `[]Club{…}` makes a list, and no club.
        if trim_end(before.strip_suffix('*').unwrap_or(before)).ends_with(']') {
            return None;
        }
        if trimmed.strip_suffix('*').is_some_and(|before| !trim_end(before).ends_with(['=', '(', ',', ':'])) {
            return None;
        }
        is_value_next(trimmed, rules).then_some(at)
    }

    /// Whether what stands behind the group of a brace says that it is a pattern and no value: an arm, or something that is
    /// taken apart.
    ///
    // port: src/extractors/plugins/shared/struct-literals.ts#isPattern@b30c60e17dbb
    fn is_pattern(&self, row: usize, brace: usize, end: usize) -> bool {
        let mut depth = 0;
        for at in row..end.min(row + 40) {
            let line = self.line(at);
            for (place, byte) in line.bytes().enumerate().skip(if at == row { brace } else { 0 }) {
                depth += i32::from(byte == b'{') - i32::from(byte == b'}');
                if byte == b'}' && depth == 0 {
                    return js_regex!(r"^\s*(?:=>|\||\)*\s*=(?!=))").test(&line[place + 1..]);
                }
            }
        }
        false
    }
}

/// Whether a value can stand behind a text: `x :=`, `f(`, `return`. The brace of a block stands behind another one.
///
// port: src/extractors/plugins/shared/struct-literals.ts#inExpressionPosition@7948dd79836f
fn is_value_next(before: &str, rules: &LiteralRules) -> bool {
    let bytes = before.as_bytes();
    let Some(last) = bytes.last() else { return true };
    if *last == b'=' {
        return !bytes.len().checked_sub(2).is_some_and(|at| b"=!<>".contains(&bytes[at]));
    }
    if b"(,:{&[".contains(last) {
        return true;
    }
    rules.lead_words.iter().any(|word| {
        before
            .strip_suffix(word)
            .is_some_and(|rest| !word.as_bytes()[0].is_ascii_alphabetic() || !rest.bytes().next_back().is_some_and(|byte| is_word_byte(byte) || byte == b'.'))
    })
}

/// A line without its comment and what its strings hold, with the same places. A character that a quote does not close is
/// none: Rust writes a lifetime so.
///
// port: src/extractors/plugins/shared/struct-literals.ts#blank@efa1b7968318
fn blanked<'l>(line: &'l str, line_comment: &str) -> Cow<'l, str> {
    if !line.contains(['\'', '"', '`']) && !line.contains(line_comment) {
        return Cow::Borrowed(line);
    }
    let mut out = String::with_capacity(line.len());
    let mut at = 0;
    while let Some(ch) = line[at..].chars().next() {
        let rest = &line[at..];
        if rest.starts_with(line_comment) {
            out.extend(std::iter::repeat_n(' ', rest.len()));
            break;
        }
        let length = match ch {
            // A character of two UTF-16 units is none to the TypeScript.
            '\'' if rest.as_bytes().get(1).is_some_and(|byte| *byte < 0xf0) => js_regex!(r"^'(?:\\.[^']*|[^'\\])'").exec(rest, 0).map(|found| found.end()),
            '"' | '`' => {
                let end = rest[1..].find(ch);
                out.push(ch);
                out.extend(std::iter::repeat_n(' ', end.unwrap_or(rest.len() - 1)));
                if end.is_some() {
                    out.push(ch);
                }
                at += end.map_or(rest.len(), |end| end + 2);
                continue;
            }
            _ => None,
        };
        match length {
            Some(length) => {
                out.extend(std::iter::repeat_n(' ', length));
                at += length;
            }
            None => {
                out.push(ch);
                at += ch.len_utf8();
            }
        }
    }
    Cow::Owned(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Blankings, Lexicon};

    const RULES: LiteralRules = LiteralRules { separator: ".", is_capital: false, lead_words: &["return", "case"], not_types: &["struct", "map"] };

    fn made(source: &str, rules: LiteralRules) -> Vec<(String, u32, u32)> {
        let lexicon = Lexicon { line_comment: "//", block_comment: ("/*", "*/"), nests: false, strings: &[], raw_string: None };
        let all = Blankings::new(source.split('\n'), &lexicon, |_| ());
        let forms = all.forms();
        let mut function = Function::new("kick", 1, forms.count() as u32);
        Made::new(&forms, lexicon.line_comment, rules).add_calls(&mut function);
        function.calls.iter().inspect(|call| assert!(call.facts().constructs)).map(|call| (call.name.to_string(), call.line, call.column)).collect()
    }

    fn names(line: &str, rules: LiteralRules) -> Vec<String> {
        made(&["kick() {\n", line, "\n}"].concat(), rules).into_iter().map(|(name, ..)| name).collect()
    }

    #[test]
    fn a_literal_makes_its_type() {
        assert_eq!(
            made("func Kick() Club { x := &league.Club {}\n\té(\"é\", Match{}) // Car{}\n}", RULES),
            [("league.Club".into(), 1, 25), ("Match".into(), 2, 8)]
        );
        for value in ["return Club{}", "f(&Club{})", "[]any{Club{}}", "case Club{}:", "f(a, m.Club{\n})", "x['{']: Club{}"] {
            assert_eq!(names(value, RULES).last().unwrap().rsplit('.').next(), Some("Club"), "{value}");
        }
    }

    #[test]
    fn what_else_has_a_brace_makes_none() {
        for line in [
            "if club {",
            "if a && club {",
            "if a == club {",
            "x := []Club{a}",
            "x := []*Club{a}",
            "x := map[string]Club{}",
            "a * club{}",
            "x = *Club{}",
            "x := struct{}",
            "f().Club{}",
            "a..Club{}",
            "x := 1club{}",
            "x := \"Club{}\"",
            "x := `Club{}",
            "// Club{}",
            "Club{a} = b",
            "return_ Club{}",
            "x.return Club{}",
        ] {
            assert_eq!(names(line, RULES), Vec::<String>::new(), "{line}");
        }
    }

    #[test]
    fn a_language_has_its_own_rules() {
        let rules = LiteralRules { separator: "::", is_capital: true, lead_words: &["=>"], ..RULES };
        assert_eq!(names("a => league::Club { b }, Car::new { }, x = club {}", rules), ["league::Club"]);
        assert_eq!(names("<A>::Club {}, &'a { Club { b } => c }", rules), Vec::<String>::new());
    }
}
