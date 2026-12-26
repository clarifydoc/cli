//! A map that lists its rows in the order they came, as a JavaScript `Map` does.

use crate::js;
use lookup::LookupMap;
use std::hash::Hash;

/// Rows in the order their keys were first set, and where each key is.
pub struct Ordered<K, V> {
    rows: Vec<(K, V)>,
    at: LookupMap<K, u32>,
}

impl<K, V> Default for Ordered<K, V> {
    fn default() -> Self {
        Ordered { rows: Vec::new(), at: LookupMap::new() }
    }
}

impl<K: Copy + Eq + Hash, V> Ordered<K, V> {
    pub fn len(&self) -> usize {
        self.rows.len()
    }

    pub fn is_empty(&self) -> bool {
        self.rows.is_empty()
    }

    pub fn get(&self, key: K) -> Option<&V> {
        self.at.get(&key).map(|&at| &self.rows[at as usize].1)
    }

    /// `Map.set`: a key that is there keeps its place and takes the new value.
    pub fn set(&mut self, key: K, value: V) {
        match self.at.get(&key) {
            Some(&at) => self.rows[at as usize].1 = value,
            None => {
                self.at.insert(key, u32::try_from(self.rows.len()).expect("a map has fewer rows than 2^32"));
                self.rows.push((key, value));
            }
        }
    }

    pub fn rows(&self) -> &[(K, V)] {
        &self.rows
    }

    /// The rows as an object of these keys lists them: the keys that are whole numbers first, in the order of the
    /// numbers, then the others as they came.
    pub fn into_object_rows<'a>(mut self, text_of: impl Fn(K) -> &'a str) -> Vec<(K, V)> {
        if self.rows.iter().any(|(key, _)| js::array_index(text_of(*key)).is_some()) {
            self.rows.sort_by_key(|(key, _)| js::array_index(text_of(*key)).map_or((1, 0), |index| (0, index)));
        }
        self.rows
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn map(rows: &[(&'static str, u32)]) -> Ordered<&'static str, u32> {
        let mut map = Ordered::default();
        rows.iter().for_each(|&(key, value)| map.set(key, value));
        map
    }

    #[test]
    fn a_key_set_again_keeps_its_first_place() {
        let cards = map(&[("yellow", 1), ("red", 2), ("yellow", 3)]);
        assert_eq!(cards.rows(), [("yellow", 3), ("red", 2)]);
        assert_eq!(cards.get("yellow"), Some(&3));
        assert_eq!(cards.get("green"), None);
        assert_eq!(cards.len(), 2);
    }

    #[test]
    fn an_object_lists_whole_numbers_first() {
        let shirts = map(&[("keeper", 0), ("10", 1), ("9", 2), ("01", 3), ("4294967295", 4), ("4294967294", 5), ("bench", 6)]);
        let keys: Vec<&str> = shirts.into_object_rows(|key| key).into_iter().map(|(key, _)| key).collect();
        assert_eq!(keys, ["9", "10", "4294967294", "keeper", "01", "4294967295", "bench"]);
    }
}
