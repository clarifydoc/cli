//! The arguments of a call, on its line and on the lines below.

use js_regex::js_regex;
use model::{trim, trim_end};

use super::At;

/// The signs of a text outside of its quotes. In each kind of quotes a backslash passes over the sign behind it.
pub struct Unquoted<'x> {
    bytes: &'x [u8],
    at: usize,
}

pub fn unquoted(text: &str, from: usize) -> Unquoted<'_> {
    Unquoted { bytes: text.as_bytes(), at: from }
}

impl Iterator for Unquoted<'_> {
    type Item = (usize, u8);

    fn next(&mut self) -> Option<(usize, u8)> {
        loop {
            let at = self.at;
            let byte = *self.bytes.get(at)?;
            self.at += 1;
            if !matches!(byte, b'"' | b'`' | b'\'') {
                return Some((at, byte));
            }
            // An ASCII sign is never a part of another character, so a backslash may pass over one byte of it.
            while let Some(inner) = self.bytes.get(self.at) {
                self.at += 1;
                if *inner == b'\\' {
                    self.at += 1;
                } else if *inner == byte {
                    break;
                }
            }
        }
    }
}

/// What a call is given.
pub struct Arguments<'x> {
    /// Without the white space around them. One that is empty is none.
    pub list: Vec<&'x str>,
    /// Behind the call, or behind the text where that ends first.
    pub end: usize,
    /// The call ends in the text.
    pub closed: bool,
    /// Where the bracket of the call stands, if one was read.
    pub bracket: Option<usize>,
}

impl<'x> Arguments<'x> {
    pub fn first(&self) -> Option<&'x str> {
        self.list.first().copied()
    }

    /// The last one is a function that is written on the spot: its body is no list of arguments.
    fn open_function(&self) -> bool {
        self.list.last().is_some_and(|last| is_function(last))
    }
}

/// Whether an argument is a function that is written on the spot.
pub fn is_function(argument: &str) -> bool {
    js_regex!(r"^func\s*\(").test(argument)
}

/// The arguments of the call whose bracket stands at a place of a text.
///
// port: src/extractors/plugins/go/routes.ts#parseArgs@27cd1acc6aeb
pub fn arguments_at(text: &str, open: usize) -> Arguments<'_> {
    read(text, open, 0)
}

/// The arguments of a call whose bracket stands before the text.
pub fn arguments_in(text: &str) -> Arguments<'_> {
    read(text, 0, 1)
}

fn read(text: &str, from: usize, mut depth: i32) -> Arguments<'_> {
    let (mut list, mut start, mut bracket) = (Vec::new(), from, None);
    let mut take = |part| {
        let part = trim(part);
        if !part.is_empty() {
            list.push(part);
        }
    };
    let (mut end, mut closed) = (text.len(), false);
    for (at, byte) in unquoted(text, from) {
        match byte {
            b'(' | b'[' | b'{' => {
                depth += 1;
                if depth == 1 && byte == b'(' {
                    bracket = Some(at);
                    if at == from {
                        start = at + 1;
                    }
                }
            }
            b')' | b']' | b'}' => {
                depth -= 1;
                if depth == 0 {
                    (end, closed) = (at, true);
                    break;
                }
            }
            b',' if depth == 1 => {
                take(&text[start..at]);
                start = at + 1;
            }
            _ => {}
        }
    }
    take(&text[start..end]);
    Arguments { list, end: end + usize::from(closed), closed, bracket }
}

/// The arguments of the call whose bracket stands at a place of a line. A call that goes on is read on over the lines below,
/// but not into the body of a function.
pub fn call_arguments<'t>(at: At<'t, '_>, open: usize) -> Vec<&'t str> {
    let line = at.line();
    let first = arguments_at(line, open);
    if first.closed || first.open_function() {
        return first.list;
    }
    let mut call = trim_end(&line[open..]).to_owned();
    for row in at.below(12) {
        let next = trim(at.text.served.row(row));
        if next.starts_with(')') {
            // As it is written on one line: without the comma of the last argument.
            call.truncate(call.strip_suffix(',').unwrap_or(&call).len());
        } else if !call.ends_with('(') {
            call.push(' ');
        }
        call.push_str(next);
        let read = arguments_at(&call, 0);
        if read.closed || read.open_function() {
            return arguments_at(at.hold(call), 0).list;
        }
    }
    first.list
}

/// The arguments that stand behind another one, in the rest of its line and on the lines below up to the one at `limit`.
///
// port: src/extractors/plugins/go/routes.ts#trailingArgs@ecd8e2aa7488
pub fn arguments_behind<'t>(at: At<'t, '_>, rest: &'t str, limit: usize) -> Vec<&'t str> {
    let mut rows = at.below(limit);
    let read = arguments_in(rest);
    if read.closed || rows.is_empty() {
        return read.list;
    }
    let mut text = rest.to_owned();
    while !arguments_in(&text).closed {
        let Some(row) = rows.next() else { break };
        text.push(' ');
        text.push_str(trim(at.text.served.row(row)));
    }
    arguments_in(at.hold(text)).list
}

/// A line and the ones below that go on with a chain of calls: the line ends in a dot, or the next one begins with it.
pub fn chained<'t>(at: At<'t, '_>, limit: usize) -> &'t str {
    let goes_on = |text: &str, row| js_regex!(r"\.\s*$").test(text) || js_regex!(r"^\s*\.").test(at.text.served.row(row));
    let mut rows = at.below(limit).peekable();
    if !rows.peek().is_some_and(|row| goes_on(at.line(), *row)) {
        return at.line();
    }
    let mut text = at.line().to_owned();
    for row in rows {
        if !goes_on(&text, row) {
            break;
        }
        text.push(' ');
        text.push_str(trim(at.text.served.row(row)));
    }
    at.hold(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    #[test]
    fn a_call_has_its_arguments() {
        let read = |text, open| {
            let of = arguments_at(text, open);
            (of.list, of.end, of.closed)
        };
        assert_eq!(read("a(b, c(d, e), \"f,)\", ) g", 1), (vec!["b", "c(d, e)", "\"f,)\""], 22, true));
        assert_eq!(read("a(b, func() {", 1), (vec!["b", "func() {"], 13, false));
        assert_eq!(read(r"a('\'', `\`,`, b)", 1), (vec![r"'\''", r"`\`,`", "b"], 17, true));
        assert_eq!(read("a(\"é\\é\", b)", 1), (vec!["\"é\\é\"", "b"], 13, true));
        assert_eq!(arguments_in("b), c").list, ["b"]);
    }

    /// A bracket that the call does not begin with is no part of an argument.
    #[test]
    fn a_bracket_can_come_later() {
        let read = arguments_at("\"GET\" (, b)", 0);
        assert_eq!((read.list, read.bracket, read.closed), (vec!["\"GET\" (", "b"], Some(6), true));
    }

    #[test]
    fn a_call_goes_on_below() {
        with_text("r.Get(\n\t\"/a\",\n\tb,\n)\nr.Get(\"/a\", func() {\n b()\n})\nr.Get(\"/a\",\n", |text| {
            assert_eq!(call_arguments(At { text, row: 0 }, 5), ["\"/a\"", "b"]);
            assert_eq!(call_arguments(At { text, row: 4 }, 5), ["\"/a\"", "func() {"]);
            assert_eq!(call_arguments(At { text, row: 7 }, 5), ["\"/a\""]);
        });
    }

    #[test]
    fn a_chain_goes_on_below() {
        with_text("m.Combo(a)\n\t.Get(b).\n\tPost(c)\nd()", |text| {
            assert_eq!(chained(At { text, row: 0 }, 12), "m.Combo(a) .Get(b). Post(c)");
            assert_eq!(chained(At { text, row: 0 }, 2), "m.Combo(a) .Get(b).");
            assert_eq!(chained(At { text, row: 2 }, 12), "\tPost(c)");
        });
    }

    #[test]
    fn arguments_stand_behind_another_one() {
        with_text("}, a(b),\n\tc)\nd", |text| {
            assert_eq!(arguments_behind(At { text, row: 0 }, " a(b),", 12), ["a(b)", "c"]);
            assert_eq!(arguments_behind(At { text, row: 0 }, " a(b),", 1), ["a(b)"]);
            assert_eq!(arguments_behind(At { text, row: 2 }, "d", 12), ["d"]);
        });
    }
}
