//! Records as JSON text, spelled as `JSON.stringify` spells it.

use crate::js;
use crate::read::Kind;
use std::fmt::{Display, Write};

/// JSON text while it is written. `item` or `key` comes before each value of a list or an object.
#[derive(Default)]
pub struct Writer {
    out: String,
    /// An item was written in the list or object that is open: the next one needs a comma.
    after_item: bool,
    /// The text is of a recorded run (`recording.rs`): it gets the `memory` fields too.
    #[doc(hidden)]
    pub recorded: bool,
}

impl Writer {
    /// What `write` writes.
    pub fn text_of(write: impl FnOnce(&mut Writer)) -> String {
        let mut out = Writer::default();
        write(&mut out);
        out.finish()
    }

    pub fn finish(self) -> String {
        self.out
    }

    /// How many bytes are written so far.
    pub fn len(&self) -> usize {
        self.out.len()
    }

    pub fn is_empty(&self) -> bool {
        self.out.is_empty()
    }

    pub fn open(&mut self, kind: Kind) {
        self.out.push(if kind == Kind::List { '[' } else { '{' });
        self.after_item = false;
    }

    pub fn close(&mut self, kind: Kind) {
        self.out.push(if kind == Kind::List { ']' } else { '}' });
        self.after_item = true;
    }

    /// Begins the next item of a list.
    pub fn item(&mut self) {
        if std::mem::replace(&mut self.after_item, true) {
            self.out.push(',');
        }
    }

    /// Begins the next item of an object. Its value is written next: `w.key("line").whole(4)`.
    pub fn key(&mut self, key: &str) -> &mut Self {
        self.item();
        self.text(key);
        self.out.push(':');
        self
    }

    /// A list with what `item` writes for each.
    pub fn list<T>(&mut self, of: impl IntoIterator<Item = T>, mut item: impl FnMut(&mut Self, T)) {
        self.open(Kind::List);
        for one in of {
            self.item();
            item(self, one);
        }
        self.close(Kind::List);
    }

    /// The item of an object that is a list. An empty one is left out.
    pub fn some_list<T>(&mut self, key: &str, of: &[T], item: impl FnMut(&mut Self, &T)) {
        if !of.is_empty() {
            self.key(key).list(of, item);
        }
    }

    /// A list with nothing in it.
    pub fn empty_list(&mut self) {
        self.json("[]");
    }

    /// An object with the keys that `write` writes.
    pub fn object(&mut self, write: impl FnOnce(&mut Self)) {
        self.open(Kind::Object);
        write(self);
        self.close(Kind::Object);
    }

    pub fn text_or_null(&mut self, text: Option<&str>) {
        match text {
            Some(text) => self.text(text),
            None => self.null(),
        }
    }

    pub fn text(&mut self, text: &str) {
        self.out.push('"');
        let mut from = 0;
        for (at, byte) in text.bytes().enumerate() {
            if byte >= 0x20 && byte != b'"' && byte != b'\\' {
                continue;
            }
            self.out.push_str(&text[from..at]);
            from = at + 1;
            match byte {
                b'"' => self.out.push_str("\\\""),
                b'\\' => self.out.push_str("\\\\"),
                b'\n' => self.out.push_str("\\n"),
                b'\r' => self.out.push_str("\\r"),
                b'\t' => self.out.push_str("\\t"),
                0x8 => self.out.push_str("\\b"),
                0xc => self.out.push_str("\\f"),
                _ => self.shown(format_args!("\\u{byte:04x}")),
            }
        }
        self.out.push_str(&text[from..]);
        self.out.push('"');
    }

    pub fn whole(&mut self, value: i64) {
        self.shown(value);
    }

    pub fn fraction(&mut self, value: f64) {
        self.out.push_str(&js::number(value));
    }

    pub fn boolean(&mut self, value: bool) {
        self.shown(value);
    }

    pub fn null(&mut self) {
        self.out.push_str("null");
    }

    /// A value that is JSON already.
    pub fn json(&mut self, json: &str) {
        self.out.push_str(json);
    }

    fn shown(&mut self, value: impl Display) {
        write!(self.out, "{value}").expect("a String takes all text");
    }
}
