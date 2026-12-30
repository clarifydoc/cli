//! JSON text, read as strictly as `JSON.parse` reads it and as the types say: what they do not state is an error that
//! names the record and the field.

use crate::values::Value;
use crate::write::Writer;
use std::borrow::Cow;
use std::fmt;

/// Lists and objects in one another. JSON has no limit, the stack has: this many of the widest record that holds its own
/// type take 0.4 of the 1 MB of a WebAssembly module, and what an analysis writes is some 30 deep.
const DEPTH: u32 = 200;

/// Why a text could not be read.
#[derive(Debug)]
pub struct Problem {
    /// The record and field it is in, once a record is left with it.
    place: Option<String>,
    what: String,
    /// The byte of the text it was found at.
    at: usize,
}

impl fmt::Display for Problem {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        if let Some(place) = &self.place {
            write!(f, "{place}: ")?;
        }
        write!(f, "{} (at byte {})", self.what, self.at)
    }
}

impl Problem {
    /// Names the record and its field, unless a record within has.
    #[doc(hidden)]
    pub fn within(self, record: &str, field: Option<&str>) -> Problem {
        let place = self.place.or_else(|| Some(field.map_or_else(|| record.to_string(), |field| format!("{record}.{field}"))));
        Problem { place, ..self }
    }
}

pub type Read<T> = Result<T, Problem>;

/// What a JSON value is, by the character it begins with.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Text,
    Number,
    Boolean,
    Object,
    List,
    Null,
}

pub struct Reader<'a> {
    text: &'a str,
    at: usize,
    /// A list or an object was just opened: its first item has no comma before it.
    opened: bool,
    depth: u32,
    /// The text is of a recorded run (`recording.rs`): it holds the `memory` fields too, and every required field.
    #[doc(hidden)]
    pub recorded: bool,
    /// The text is none that the engine wrote ([`foreign`](Self::foreign)).
    foreign: bool,
}

impl<'a> Reader<'a> {
    pub fn new(text: &'a str) -> Self {
        Reader { text, at: 0, opened: false, depth: 0, recorded: false, foreign: false }
    }

    /// A reader of a text that the engine did not write: an escape for half a character stands for U+FFFD, and whoever goes
    /// into the lists and objects says how deep.
    // port: src/core/cut-text.ts#parseJson@d4dcce06f163
    pub fn foreign(text: &'a str) -> Self {
        Reader { foreign: true, ..Reader::new(text) }
    }

    pub fn problem(&self, what: impl Into<String>) -> Problem {
        Problem { place: None, what: what.into(), at: self.at }
    }

    /// The value that comes next, for a second look at it: this reader stays where it is.
    pub fn ahead(&self) -> Reader<'a> {
        Reader { ..*self }
    }

    /// The value that comes next is none of those its type lists.
    pub fn unlisted(self) -> Problem {
        let mut shown = Writer::default();
        match self.ahead().copy(&mut shown) {
            Ok(()) => self.problem(format!("{:.80}, which its type does not list", shown.finish())),
            Err(problem) => problem,
        }
    }

    /// The next character that is no space, 0 at the end.
    fn next(&mut self) -> u8 {
        let bytes = self.text.as_bytes();
        while let Some(b' ' | b'\n' | b'\r' | b'\t') = bytes.get(self.at) {
            self.at += 1;
        }
        bytes.get(self.at).copied().unwrap_or(0)
    }

    pub fn kind(&mut self) -> Read<Kind> {
        Ok(match self.next() {
            b'"' => Kind::Text,
            b'-' | b'0'..=b'9' => Kind::Number,
            b't' | b'f' => Kind::Boolean,
            b'{' => Kind::Object,
            b'[' => Kind::List,
            b'n' => Kind::Null,
            _ => return Err(self.problem("no JSON value")),
        })
    }

    /// The value must be a `wanted`.
    fn want(&mut self, wanted: Kind) -> Read<()> {
        match self.kind()? {
            kind if kind == wanted => Ok(()),
            kind => Err(self.problem(format!("{kind:?} where the types say {wanted:?}"))),
        }
    }

    /// Nothing but spaces may follow.
    pub fn end(&mut self) -> Read<()> {
        self.next();
        if self.at == self.text.len() {
            Ok(())
        } else {
            Err(self.problem("something after the value"))
        }
    }

    /// Goes into a list or an object: the items are read while [`more`](Self::more) says there is one.
    pub fn open(&mut self, kind: Kind) -> Read<()> {
        self.want(kind)?;
        if self.depth == DEPTH && !self.foreign {
            return Err(self.problem(format!("more than {DEPTH} lists and objects in one another")));
        }
        self.at += 1;
        self.depth += 1;
        self.opened = true;
        Ok(())
    }

    /// Whether another item follows; the list or object is left when none does.
    pub fn more(&mut self, kind: Kind) -> Read<bool> {
        let first = std::mem::take(&mut self.opened);
        let next = self.next();
        if next == if kind == Kind::List { b']' } else { b'}' } {
            self.at += 1;
            self.depth -= 1;
            return Ok(false);
        }
        if !first {
            if next != b',' {
                return Err(self.problem("no comma and no end after an item"));
            }
            self.at += 1;
        }
        Ok(true)
    }

    /// The key of the next item of an object and its colon.
    pub fn key(&mut self) -> Read<Cow<'a, str>> {
        self.want(Kind::Text)?;
        let key = self.text()?;
        if self.next() != b':' {
            return Err(self.problem("no colon after a key"));
        }
        self.at += 1;
        Ok(key)
    }

    /// Reads a record: `field` reads the value of the field it is given, or says that the types do not state it.
    pub fn record(&mut self, name: &str, field: &mut dyn FnMut(&mut Self, &str) -> Read<bool>) -> Read<()> {
        self.open(Kind::Object).map_err(|p| p.within(name, None))?;
        while self.more(Kind::Object).map_err(|p| p.within(name, None))? {
            let key = self.key().map_err(|p| p.within(name, None))?;
            match field(self, &key) {
                Ok(true) => {}
                Ok(false) => return Err(self.problem("a field the types do not state").within(name, Some(&key))),
                Err(problem) => return Err(problem.within(name, Some(&key))),
            }
        }
        Ok(())
    }

    /// A field that always holds this text.
    pub fn only(&mut self, text: &str) -> Read<()> {
        let at = self.ahead();
        if self.text()? == text {
            Ok(())
        } else {
            Err(at.unlisted())
        }
    }

    /// What a required field holds that is not there: nothing, where its type has a value that says so. A recording holds
    /// them all, so what is not there is unknown and not nothing.
    pub fn absent<S, T: Value<S>>(&self, record: &str, field: &str) -> Read<T> {
        let nothing = if self.recorded { None } else { T::missing() };
        nothing.ok_or_else(|| self.not_there(record, field))
    }

    /// A required field is not there, and nothing can stand for it.
    pub fn not_there(&self, record: &str, field: &str) -> Problem {
        self.problem("a required field that is not there").within(record, Some(field))
    }

    /// Of the object that comes next, the value of the field `name` when that is a text. Nothing is consumed.
    pub fn ahead_text(&self, name: &str) -> Read<Option<Cow<'a, str>>> {
        let mut ahead = self.ahead();
        if ahead.find(&[name])?.is_none() || ahead.kind()? != Kind::Text {
            return Ok(None);
        }
        ahead.text().map(Some)
    }

    /// Of the object that comes next, which of these fields it has, by place in `names`. Nothing is consumed.
    pub fn ahead_field(&self, names: &[&str]) -> Read<Option<usize>> {
        self.ahead().find(names)
    }

    /// Goes to the value of the first field that is one of `names`.
    fn find(&mut self, names: &[&str]) -> Read<Option<usize>> {
        self.open(Kind::Object)?;
        while self.more(Kind::Object)? {
            let key = self.key()?;
            if let Some(found) = names.iter().position(|name| *name == key) {
                return Ok(Some(found));
            }
            self.copy(&mut Writer::default())?;
        }
        Ok(None)
    }

    /// Writes the next value to `to` as it is, without its spaces.
    pub fn copy(&mut self, to: &mut Writer) -> Read<()> {
        match self.kind()? {
            Kind::Text => to.text(&self.text()?),
            Kind::Number => to.fraction(self.fraction()?),
            Kind::Boolean => to.boolean(self.boolean()?),
            Kind::Null => {
                self.null()?;
                to.null();
            }
            kind @ (Kind::List | Kind::Object) => {
                self.open(kind)?;
                to.open(kind);
                while self.more(kind)? {
                    if kind == Kind::Object {
                        to.key(&self.key()?);
                    } else {
                        to.item();
                    }
                    self.copy(to)?;
                }
                to.close(kind);
            }
        }
        Ok(())
    }

    fn word(&mut self, word: &str) -> Read<()> {
        if !self.text[self.at..].starts_with(word) {
            return Err(self.problem("no JSON value"));
        }
        self.at += word.len();
        Ok(())
    }

    pub fn null(&mut self) -> Read<()> {
        self.want(Kind::Null)?;
        self.word("null")
    }

    pub fn boolean(&mut self) -> Read<bool> {
        self.want(Kind::Boolean)?;
        let value = self.next() == b't';
        self.word(if value { "true" } else { "false" })?;
        Ok(value)
    }

    /// A number as it is written: digits, then a fraction and an exponent or none.
    fn digits(&mut self) -> Read<&'a str> {
        self.want(Kind::Number)?;
        let bytes = self.text.as_bytes();
        let start = self.at;
        let run = |mut at: usize| {
            while bytes.get(at).is_some_and(u8::is_ascii_digit) {
                at += 1;
            }
            at
        };
        let whole = start + usize::from(bytes[start] == b'-');
        let mut end = run(whole);
        let mut good = end > whole && (bytes[whole] != b'0' || end == whole + 1);
        if bytes.get(end) == Some(&b'.') {
            let from = end + 1;
            end = run(from);
            good &= end > from;
        }
        if let Some(b'e' | b'E') = bytes.get(end) {
            let from = end + 1 + usize::from(matches!(bytes.get(end + 1), Some(b'+' | b'-')));
            end = run(from);
            good &= end > from;
        }
        if !good {
            return Err(self.problem("a number JSON does not have"));
        }
        self.at = end;
        Ok(&self.text[start..end])
    }

    /// A number, which is infinite where it is past the largest.
    pub fn any_number(&mut self) -> Read<f64> {
        self.digits()?.parse().map_err(|_| self.problem("a number JSON does not have"))
    }

    pub fn fraction(&mut self) -> Read<f64> {
        let start = self.at;
        let value = self.any_number()?;
        if value.is_finite() {
            Ok(value)
        } else {
            self.at = start;
            Err(self.problem("a number past the largest"))
        }
    }

    /// A whole number from `least` to `most`, however it is written (`3`, `3.0`, `3e0`).
    pub fn whole(&mut self, least: i64, most: i64) -> Read<i64> {
        let start = self.at;
        let written = self.digits()?;
        let value = written.parse::<i64>().ok().or_else(|| written.parse::<f64>().ok().filter(|v| v.fract() == 0.0 && v.abs() < 1e15).map(|v| v as i64));
        match value {
            Some(value) if (least..=most).contains(&value) => Ok(value),
            _ => {
                self.at = start;
                Err(self.problem(format!("{written} where the types say a whole number from {least} to {most}")))
            }
        }
    }

    pub fn text(&mut self) -> Read<Cow<'a, str>> {
        self.want(Kind::Text)?;
        let bytes = self.text.as_bytes();
        self.at += 1;
        let mut whole = String::new();
        let mut from = self.at;
        loop {
            match bytes.get(self.at) {
                Some(b'"') => {
                    let last = &self.text[from..self.at];
                    self.at += 1;
                    return Ok(if whole.is_empty() { Cow::Borrowed(last) } else { Cow::Owned(whole + last) });
                }
                Some(b'\\') => {
                    whole.push_str(&self.text[from..self.at]);
                    whole.push(self.escape()?);
                    from = self.at;
                }
                Some(0..=0x1f) => return Err(self.problem("a control character in a text")),
                Some(_) => self.at += 1,
                None => return Err(self.problem("a text with no end")),
            }
        }
    }

    /// The character of the escape at the reader's place.
    fn escape(&mut self) -> Read<char> {
        let c = match self.text.as_bytes().get(self.at + 1) {
            Some(c @ (b'"' | b'\\' | b'/')) => *c as char,
            Some(b'b') => '\u{8}',
            Some(b'f') => '\u{c}',
            Some(b'n') => '\n',
            Some(b'r') => '\r',
            Some(b't') => '\t',
            Some(b'u') => {
                let unit = self.unit(self.at)?;
                let pair = match unit {
                    0xd800..=0xdbff => self.unit(self.at + 6).ok().filter(|low| (0xdc00..=0xdfff).contains(low)),
                    _ => None,
                };
                let code = pair.map_or(unit, |low| 0x10000 + ((unit - 0xd800) << 10) + (low - 0xdc00));
                let whole = char::from_u32(code).or(self.foreign.then_some(char::REPLACEMENT_CHARACTER));
                let c = whole.ok_or_else(|| self.problem(format!("half a character (\\u{unit:04x}), which no text can hold")))?;
                self.at += if pair.is_some() { 12 } else { 6 };
                return Ok(c);
            }
            _ => return Err(self.problem("an escape JSON does not have")),
        };
        self.at += 2;
        Ok(c)
    }

    /// The UTF-16 unit of the `\uXXXX` at a place.
    fn unit(&self, at: usize) -> Read<u32> {
        let digits = self.text.as_bytes().get(at..at + 6).filter(|b| b.starts_with(b"\\u") && b[2..].iter().all(u8::is_ascii_hexdigit));
        let digits = digits.ok_or_else(|| self.problem("an escape JSON does not have"))?;
        Ok(digits[2..].iter().fold(0, |unit, digit| unit * 16 + (*digit as char).to_digit(16).unwrap_or(0)))
    }
}
