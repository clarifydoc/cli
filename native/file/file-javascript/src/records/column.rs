//! What a field of a record writes, and the macro that puts the fields of one together.

use std::borrow::Cow;
use std::fmt;
use std::rc::Rc;

use file_core::facts::CallsOf;
use lookup::LookupMap;
use model::{array_index, Writer};

use super::Text;

/// What stands in a field of a record.
pub trait Column {
    fn write(&self, out: &mut Writer);

    /// Whether there is something to say. A key that is not `always` there is left out otherwise.
    fn is_there(&self) -> bool {
        true
    }
}

/// Declares records. Each field has its key behind it, and `always` where that is there also with nothing in it: as `null`, as
/// `false`, as an empty list. The keys are written in this order. A record that is `ordered` has a field `order` for those that
/// stand elsewhere.
macro_rules! record {
    (
        $($(#[$about:meta])* pub struct $name:ident $(<$life:lifetime>)? $([$ordered:ident])? { $($(#[$note:meta])* $field:ident: $of:ty = $key:literal $($always:ident)?),* $(,)? })*) => {$(
        $crate::records::column::record!(@struct [$($ordered)?] $(#[$about])* $name [$(<$life>)?] $($(#[$note])* $field: $of,)*);

        impl $(<$life>)? file_core::Record for $name $(<$life>)? {
            fn write(&self, out: &mut model::Writer) {
                $crate::records::column::record!(@write [$($ordered)?] self out $name $(($field $key $($always)?))*);
            }
        }

        impl $(<$life>)? $crate::records::Column for $name $(<$life>)? {
            fn write(&self, out: &mut model::Writer) {
                file_core::write_record(out, self);
            }
        }

        #[cfg(test)]
        impl $(<$life>)? $crate::records::tests::Full for $name $(<$life>)? {
            fn full(depth: u32) -> Self {
                $crate::records::column::record!(@full [$($ordered)?] $name depth $($field)*)
            }
        }
    )*};
    (@struct [] $(#[$about:meta])* $name:ident [$($life:tt)*] $($(#[$note:meta])* $field:ident: $of:ty,)*) => {
        $(#[$about])*
        #[derive(Debug, Default, Clone, PartialEq)]
        pub struct $name $($life)* {
            $($(#[$note])* pub $field: $of,)*
        }
    };
    (@struct [ordered] $(#[$about:meta])* $name:ident [$($life:tt)*] $($(#[$note:meta])* $field:ident: $of:ty,)*) => {
        $(#[$about])*
        #[derive(Debug, Default, Clone, PartialEq)]
        pub struct $name $($life)* {
            $($(#[$note])* pub $field: $of,)*
            pub order: $crate::records::Order,
        }
    };
    (@full [] $name:ident $depth:ident $($field:ident)*) => {
        $name { $($field: $crate::records::tests::Full::full($depth + 1)),* }
    };
    (@full [ordered] $name:ident $depth:ident $($field:ident)*) => {
        $name { $($field: $crate::records::tests::Full::full($depth + 1),)* order: $crate::records::Order::default() }
    };
    (@write [] $of:ident $out:ident $name:ident $(($field:ident $key:literal $($always:ident)?))*) => {
        $($crate::records::column::record!(@key $of.$field, $key, $out $($always)?);)*
    };
    (@write [ordered] $of:ident $out:ident $name:ident $(($field:ident $key:literal $($always:ident)?))*) => {
        file_core::facts::keys::write_keys(
            $of,
            &[$(($key, |of: &$name, key: &str, out: &mut model::Writer| $crate::records::column::record!(@key of.$field, key, out $($always)?))),*],
            &$of.order,
            $out,
        )
    };
    (@key $value:expr, $key:expr, $out:ident always) => {
        $crate::records::Column::write(&$value, $out.key($key))
    };
    (@key $value:expr, $key:expr, $out:ident) => {
        if $crate::records::Column::is_there(&$value) {
            $crate::records::Column::write(&$value, $out.key($key))
        }
    };
}
pub(crate) use record;

impl Column for bool {
    fn write(&self, out: &mut Writer) {
        out.boolean(*self);
    }

    fn is_there(&self) -> bool {
        *self
    }
}

impl Column for u32 {
    fn write(&self, out: &mut Writer) {
        out.whole((*self).into());
    }
}

impl Column for i32 {
    fn write(&self, out: &mut Writer) {
        out.whole((*self).into());
    }
}

impl Column for f64 {
    fn write(&self, out: &mut Writer) {
        out.fraction(*self);
    }
}

impl Column for &str {
    fn write(&self, out: &mut Writer) {
        out.text(self);
    }
}

impl Column for String {
    fn write(&self, out: &mut Writer) {
        out.text(self);
    }
}

impl Column for Cow<'_, str> {
    fn write(&self, out: &mut Writer) {
        out.text(self);
    }
}

impl<C: Column> Column for Option<C> {
    fn write(&self, out: &mut Writer) {
        match self {
            Some(value) => value.write(out),
            None => out.null(),
        }
    }

    fn is_there(&self) -> bool {
        self.is_some()
    }
}

impl<C: Column> Column for Box<C> {
    fn write(&self, out: &mut Writer) {
        (**self).write(out);
    }
}

impl<C: Column> Column for Rc<C> {
    fn write(&self, out: &mut Writer) {
        (**self).write(out);
    }
}

impl<C: Column> Column for Vec<C> {
    fn write(&self, out: &mut Writer) {
        out.list(self, |out, item| item.write(out));
    }

    fn is_there(&self) -> bool {
        !self.is_empty()
    }
}

impl<C: Column> Column for CallsOf<C> {
    fn write(&self, out: &mut Writer) {
        self.list.write(out);
    }

    fn is_there(&self) -> bool {
        !self.list.is_empty()
    }
}

/// What is JSON already, or nothing.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Json(pub String);

impl Column for Json {
    fn write(&self, out: &mut Writer) {
        out.json(&self.0);
    }

    fn is_there(&self) -> bool {
        !self.0.is_empty()
    }
}

/// An object whose keys the file names. A key that is given again keeps its place and has the new value.
pub struct Keyed<'t, V> {
    rows: Vec<(Text<'t>, V)>,
    at: LookupMap<Text<'t>, u32>,
    /// Whether it is written with nothing in it, too.
    stands_empty: bool,
}

impl<V> Default for Keyed<'_, V> {
    fn default() -> Self {
        Keyed { rows: Vec::new(), at: LookupMap::new(), stands_empty: false }
    }
}

impl<V: Clone> Clone for Keyed<'_, V> {
    fn clone(&self) -> Self {
        Keyed { stands_empty: self.stands_empty, ..self.rows.iter().cloned().collect() }
    }
}

impl<V: PartialEq> PartialEq for Keyed<'_, V> {
    fn eq(&self, other: &Self) -> bool {
        self.rows == other.rows && self.stands_empty == other.stands_empty
    }
}

impl<V: fmt::Debug> fmt::Debug for Keyed<'_, V> {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.rows.fmt(out)
    }
}

impl<'t, V> Keyed<'t, V> {
    /// `object[key] = value`. An object takes nothing as its `__proto__`.
    pub fn set(&mut self, key: impl Into<Text<'t>>, value: V) {
        let key = key.into();
        if key != "__proto__" || self.at.contains_key(&key) {
            self.own(key, value);
        }
    }

    /// Gives the object a key of its own, whatever its name: `{ [key]: value }`, `Object.fromEntries`.
    pub fn own(&mut self, key: Text<'t>, value: V) {
        if let Some(&at) = self.at.get(&key) {
            self.rows[at as usize].1 = value;
        } else {
            self.at.insert(key.clone(), self.rows.len() as u32);
            self.rows.push((key, value));
        }
    }

    pub fn get(&self, key: &str) -> Option<&V> {
        self.at.get(key).map(|&at| &self.rows[at as usize].1)
    }

    /// Has the object written also where nothing is put into it.
    pub fn stand(&mut self) {
        self.stands_empty = true;
    }

    pub fn is_empty(&self) -> bool {
        self.rows.is_empty()
    }

    /// The rows as an object lists them: the keys that are whole numbers first, in the order of the numbers, then the others
    /// as they came.
    pub fn rows(&self) -> Vec<&(Text<'t>, V)> {
        let mut rows: Vec<_> = self.rows.iter().collect();
        if rows.iter().any(|(key, _)| array_index(key).is_some()) {
            rows.sort_by_key(|(key, _)| array_index(key).map_or((1, 0), |index| (0, index)));
        }
        rows
    }
}

/// As `Object.fromEntries` does it: each key is the object's own.
impl<'t, K: Into<Text<'t>>, V> FromIterator<(K, V)> for Keyed<'t, V> {
    fn from_iter<I: IntoIterator<Item = (K, V)>>(rows: I) -> Self {
        let mut all = Keyed::default();
        rows.into_iter().for_each(|(key, value)| all.own(key.into(), value));
        all
    }
}

impl<V: Column> Column for Keyed<'_, V> {
    fn write(&self, out: &mut Writer) {
        out.object(|out| self.rows().into_iter().for_each(|(key, value)| value.write(out.key(key))));
    }

    fn is_there(&self) -> bool {
        self.stands_empty || !self.is_empty()
    }
}
