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

    /// Begins the next item of an object.
    pub fn key(&mut self, key: &str) {
        self.item();
        self.text(key);
        self.out.push(':');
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
