use crate::{Text, Texts};
use lookup::LookupMap;
use model::Ordered;
use std::hash::{BuildHasherDefault, Hash, Hasher};

/// A map by numbers of the run (files, texts, records), and by pairs of them. They are dense and the run gives them out
/// itself, so nobody can choose ones that collide. Texts keep the hasher of [`LookupMap`].
pub type NumberMap<K, V> = LookupMap<K, V, BuildHasherDefault<NumberHasher>>;

/// A [`NumberMap`] that lists its rows in the order their keys came.
pub type NumberTable<K, V> = Ordered<K, V, BuildHasherDefault<NumberHasher>>;

/// A set by numbers of the run, which like a [`NumberMap`] only answers for a key.
pub struct NumberSet<T>(NumberMap<T, ()>);

impl<T> Default for NumberSet<T> {
    fn default() -> Self {
        NumberSet(NumberMap::default())
    }
}

impl<T: Eq + Hash> NumberSet<T> {
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn contains(&self, value: &T) -> bool {
        self.0.contains_key(value)
    }

    /// Whether the value is new to the set.
    pub fn insert(&mut self, value: T) -> bool {
        self.0.insert(value, ()).is_none()
    }
}

impl<T: Eq + Hash> FromIterator<T> for NumberSet<T> {
    fn from_iter<I: IntoIterator<Item = T>>(values: I) -> Self {
        let mut set = NumberSet::default();
        values.into_iter().for_each(|value| {
            set.insert(value);
        });
        set
    }
}

/// A set of texts with a bit for each number up to the highest one in it: for a question that is asked often and mostly denied.
#[derive(Default)]
pub struct TextBits(Vec<u64>);

impl TextBits {
    pub fn contains(&self, text: Text) -> bool {
        self.0.get(text.index() / 64).is_some_and(|bits| bits >> (text.index() % 64) & 1 == 1)
    }

    /// Whether the text is new to the set.
    pub fn insert(&mut self, text: Text) -> bool {
        let (word, bit) = (text.index() / 64, 1 << (text.index() % 64));
        if self.0.len() <= word {
            self.0.resize(word + 1, 0);
        }
        let is_new = self.0[word] & bit == 0;
        self.0[word] |= bit;
        is_new
    }
}

/// The row of a name that is only a part of a text. Making a table keeps the texts of its keys, so the table comes before the
/// look for the text: asked the other way round, a name of the table could be no text yet.
pub trait ByText<V> {
    fn get_text(&self, texts: &Texts, text: &str) -> Option<&V>;
}

impl<V> ByText<V> for NumberMap<Text, V> {
    fn get_text(&self, texts: &Texts, text: &str) -> Option<&V> {
        self.get(&texts.find(text)?)
    }
}

impl<V> ByText<V> for NumberTable<Text, V> {
    fn get_text(&self, texts: &Texts, text: &str) -> Option<&V> {
        self.get(texts.find(text)?)
    }
}

#[derive(Default)]
pub struct NumberHasher(u64);

impl Hasher for NumberHasher {
    fn write(&mut self, bytes: &[u8]) {
        bytes.iter().for_each(|byte| self.write_u32(u32::from(*byte)));
    }

    fn write_u32(&mut self, number: u32) {
        self.0 = (self.0.rotate_left(5) ^ u64::from(number)).wrapping_mul(0x517c_c1b7_2722_0a95);
    }

    fn finish(&self) -> u64 {
        self.0.rotate_left(26)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_has_a_bit_of_its_own() {
        let texts = [0, 1, 63, 64, 200].map(Text::from_index);
        let mut bits = TextBits::default();
        assert!(texts.iter().all(|text| !bits.contains(*text)));
        assert_eq!([texts[2], texts[4], texts[2]].map(|text| bits.insert(text)), [true, true, false]);
        assert_eq!(texts.map(|text| bits.contains(text)), [false, false, true, false, true]);
    }
}
