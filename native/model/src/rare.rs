//! The fields a record seldom has, packed behind it. A record of a wide type keeps four bytes for all of them.

use crate::arena::{Dict, Id, List, Set};
use crate::files::{FileId, FileRef};
use crate::strings::Str;
use crate::values::{Num, Opaque, True};
use crate::HasModel;
use std::num::NonZeroU32;

/// Where the rare fields of a record are; none when it has none.
#[derive(Clone, Copy, Debug)]
pub struct Rare(Option<NonZeroU32>);

impl Rare {
    /// A record with no rare field.
    pub(crate) const NONE: Rare = Rare(None);

    /// The place of a row in the store, once it is added there.
    pub fn of<S: HasModel>(row: RareRow, store: &mut S) -> Rare {
        store.model_mut().rare.add(row)
    }
}

/// A value in whole words of four bytes.
pub trait Slot: Sized {
    /// How many words it takes, always the same.
    const WORDS: usize;
    fn put(self, words: &mut Vec<u32>);
    /// The value that `put` wrote; `words` begins with it.
    fn take(words: &[u32]) -> Self;
}

/// The rare fields of all records. A row is the number of its fields and the number of each, a byte apiece, filled up to
/// whole words, and then their values in the same order.
#[derive(Default)]
pub struct RareFields(Vec<u32>);

/// One record's rare fields while they are collected.
#[derive(Default)]
pub struct RareRow {
    fields: Vec<u8>,
    words: Vec<u32>,
}

impl RareRow {
    pub fn set<T: Slot>(&mut self, field: usize, value: Option<T>) {
        if let Some(value) = value {
            self.fields.push(u8::try_from(field).expect("a record has at most 256 rare fields"));
            value.put(&mut self.words);
        }
    }
}

impl RareFields {
    pub fn add(&mut self, row: RareRow) -> Rare {
        if row.fields.is_empty() {
            return Rare(None);
        }
        let at = NonZeroU32::new(u32::try_from(self.0.len() + 1).expect("the rare fields take less than 16 GiB"));
        let mut head = vec![u8::try_from(row.fields.len()).expect("a record has at most 255 rare fields at once")];
        head.extend(row.fields);
        head.resize(head.len().next_multiple_of(4), 0);
        self.0.extend(head.as_chunks::<4>().0.iter().map(|bytes| u32::from_le_bytes(*bytes)));
        self.0.extend(row.words);
        Rare(at)
    }

    /// The value of a field; `sizes` holds the words each rare field of the record takes.
    pub fn get<T: Slot>(&self, row: Rare, field: usize, sizes: &[usize]) -> Option<T> {
        let row = &self.0[row.0?.get() as usize - 1..];
        let head = |n: usize| usize::from(row[n / 4].to_le_bytes()[n % 4]);
        let count = head(0);
        let mut at = count / 4 + 1;
        for n in 1..=count {
            if head(n) == field {
                return Some(T::take(&row[at..]));
            }
            at += sizes[head(n)];
        }
        None
    }

    pub fn shrink(&mut self) {
        self.0.shrink_to_fit();
    }

    pub fn bytes(&self) -> usize {
        self.0.len() * size_of::<u32>()
    }
}

/// The most words one of several values takes.
pub const fn widest(sizes: &[usize]) -> usize {
    let (mut most, mut n) = (0, 0);
    while n < sizes.len() {
        if sizes[n] > most {
            most = sizes[n];
        }
        n += 1;
    }
    most
}

macro_rules! one_word {
    ($([$($p:ident)?] $t:ty: |$value:ident| $put:expr, |$word:ident| $take:expr;)*) => {$(
        impl$(<$p>)? Slot for $t {
            const WORDS: usize = 1;
            fn put(self, words: &mut Vec<u32>) {
                let $value = self;
                words.push($put);
            }
            fn take(words: &[u32]) -> Self {
                let $word = words[0];
                $take
            }
        }
    )*};
}
one_word! {
    [] u32: |value| value, |word| word;
    [] i32: |value| value as u32, |word| word as i32;
    [] Num: |value| value.get(), |word| Num::new(word).expect("a number under the largest");
    [] bool: |value| value.into(), |word| word != 0;
    [] Str: |value| value.number(), |word| Str::from_number(word);
    [] Opaque: |value| value.0.number(), |word| Opaque(Str::from_number(word));
    [] FileId: |value| value.number(), |word| FileId::from_number(word);
    [T] Id<T>: |value| value.number(), |word| Id::from_number(word);
}

impl Slot for True {
    const WORDS: usize = 0;
    fn put(self, _: &mut Vec<u32>) {}
    fn take(_: &[u32]) -> Self {
        True
    }
}

impl Slot for f64 {
    const WORDS: usize = 2;
    fn put(self, words: &mut Vec<u32>) {
        let bits = self.to_bits();
        words.extend([bits as u32, (bits >> 32) as u32]);
    }
    fn take(words: &[u32]) -> Self {
        f64::from_bits(u64::from(words[0]) | u64::from(words[1]) << 32)
    }
}

impl<T> Slot for List<T> {
    const WORDS: usize = 2;
    fn put(self, words: &mut Vec<u32>) {
        words.extend(self.parts());
    }
    fn take(words: &[u32]) -> Self {
        List::from_parts([words[0], words[1]])
    }
}

impl<T> Slot for Set<T> {
    const WORDS: usize = 2;
    fn put(self, words: &mut Vec<u32>) {
        self.0.put(words);
    }
    fn take(words: &[u32]) -> Self {
        Set(List::take(words))
    }
}

impl<V, K> Slot for Dict<V, K> {
    const WORDS: usize = 2;
    fn put(self, words: &mut Vec<u32>) {
        self.0.put(words);
    }
    fn take(words: &[u32]) -> Self {
        Dict(List::take(words))
    }
}

/// Whether there is a value, and the value.
impl<T: Slot> Slot for Option<T> {
    const WORDS: usize = 1 + T::WORDS;
    fn put(self, words: &mut Vec<u32>) {
        let end = words.len() + Self::WORDS;
        words.push(self.is_some().into());
        if let Some(value) = self {
            value.put(words);
        }
        words.resize(end, 0);
    }
    fn take(words: &[u32]) -> Self {
        (words[0] != 0).then(|| T::take(&words[1..]))
    }
}

impl Slot for FileRef {
    const WORDS: usize = 2;
    fn put(self, words: &mut Vec<u32>) {
        words.extend(match self {
            FileRef::File(file) => [0, file.number()],
            FileRef::Path(path) => [1, path.number()],
        });
    }
    fn take(words: &[u32]) -> Self {
        match words[0] {
            0 => FileRef::File(FileId::from_number(words[1])),
            _ => FileRef::Path(Str::from_number(words[1])),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_row_gives_back_the_fields_it_was_given() {
        const SIZES: &[usize] = &[1, 0, 2, 2, 2, 1, 1];
        let mut all = RareFields::default();
        let mut row = RareRow::default();
        row.set(0, Some(7u32));
        row.set(1, Some(True));
        row.set(2, Some(0.1f64));
        row.set(3, Some(None::<Str>));
        row.set(4, Some(Some(Str::EMPTY)));
        row.set(5, None::<i32>);
        row.set(6, Some(-2i32));
        let first = all.add(row);
        let none = all.add(RareRow::default());
        let mut row = RareRow::default();
        row.set(6, Some(5i32));
        let last = all.add(row);

        assert_eq!(all.get(first, 0, SIZES), Some(7u32));
        assert_eq!(all.get(first, 1, SIZES), Some(True));
        assert_eq!(all.get(first, 2, SIZES), Some(0.1f64));
        assert_eq!(all.get(first, 3, SIZES), Some(None::<Str>));
        assert_eq!(all.get(first, 4, SIZES), Some(Some(Str::EMPTY)));
        assert_eq!(all.get(first, 5, SIZES), None::<i32>);
        assert_eq!(all.get(first, 6, SIZES), Some(-2i32));
        assert_eq!(all.get(none, 0, SIZES), None::<u32>);
        assert_eq!(all.get(last, 0, SIZES), None::<u32>);
        assert_eq!(all.get(last, 6, SIZES), Some(5i32));
        // Two header words and eight of values, then one of each.
        assert_eq!(all.bytes(), (2 + 8 + 1 + 1) * 4);
    }

    #[test]
    fn a_record_without_rare_fields_keeps_four_bytes_for_them() {
        assert_eq!(size_of::<Rare>(), 4);
    }
}
