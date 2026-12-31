//! The keys of a record that are there only where there is something to say.

use std::borrow::Cow;

use model::Writer;

/// Writes a key that is there only where it is true.
pub fn flag(out: &mut Writer, key: &str, value: bool) {
    if value {
        out.key(key).boolean(true);
    }
}

pub fn text(out: &mut Writer, key: &str, value: Option<&str>) {
    if let Some(value) = value {
        out.key(key).text(value);
    }
}

pub fn whole(out: &mut Writer, key: &str, value: Option<u32>) {
    if let Some(value) = value {
        out.key(key).whole(value.into());
    }
}

pub fn names<S: AsRef<str>>(out: &mut Writer, key: &str, values: &[S]) {
    out.some_list(key, values, |out, value| out.text(value.as_ref()));
}

pub fn text_list(out: &mut Writer, values: &[Cow<str>]) {
    out.list(values, |out, value| out.text(value));
}
