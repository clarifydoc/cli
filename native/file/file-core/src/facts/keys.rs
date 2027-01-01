//! How the keys of a record are written: in which order, and those that are there only where there is something to say.

use std::borrow::Cow;

use model::Writer;

/// The keys that a record has at another place than most, each with the one whose usual place it stands behind: the
/// TypeScript makes some records in more than one way, and its keys stand in the order in which it made them. One behind nothing
/// (`""`) stands first.
pub type Order = Vec<(&'static str, &'static str)>;

/// A key, and what writes it where the record has something to say there.
pub type Key<R> = (&'static str, fn(&R, &str, &mut Writer));

/// Writes the keys of a record in the order of `keys`, but for those that `order` names.
pub fn write_keys<R>(record: &R, keys: &[Key<R>], order: &Order, out: &mut Writer) {
    let of = |name: &str| keys.iter().find(|(key, _)| *key == name).expect("an order names keys of its record");
    let behind = |place: &str, out: &mut Writer| {
        for (moved, _) in order.iter().filter(|(_, behind)| *behind == place) {
            of(moved).1(record, moved, out);
        }
    };
    behind("", out);
    for (key, write) in keys {
        if !order.iter().any(|(moved, _)| moved == key) {
            write(record, key, out);
        }
        behind(key, out);
    }
    debug_assert!(order.iter().all(|(_, behind)| behind.is_empty() || of(behind).0 == *behind));
}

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

pub fn maybe_texts(out: &mut Writer, values: &[Option<Cow<str>>]) {
    out.list(values, |out, value| out.text_or_null(value.as_deref()));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_stands_behind_the_one_that_its_order_says() {
        let written = |order: Order, second: bool| {
            let keys: [Key<bool>; 4] = [
                ("goals", |_, key, out| out.key(key).whole(1)),
                ("away", |second, key, out| flag(out, key, *second)),
                ("home", |_, key, out| out.key(key).whole(2)),
                ("cup", |_, key, out| out.key(key).whole(3)),
            ];
            let json = Writer::text_of(|out| out.object(|out| write_keys(&second, &keys, &order, out)));
            json.split('"').skip(1).step_by(2).collect::<Vec<_>>().join(" ")
        };
        assert_eq!(written(vec![], true), "goals away home cup");
        // One that is not written has its place too, and two at a place stand as they are listed.
        assert_eq!(written(vec![("cup", "away"), ("goals", "away")], false), "cup goals home");
        assert_eq!(written(vec![("home", "cup"), ("goals", "home")], true), "away goals cup home");
        assert_eq!(written(vec![("cup", "")], true), "cup goals away home");
    }
}
