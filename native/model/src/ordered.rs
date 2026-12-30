//! A map that lists its rows in the order they came, as a JavaScript `Map` does.

use crate::js;
use lookup::LookupMap;
use std::collections::hash_map::Entry;
use std::hash::{BuildHasher, Hash, RandomState};

/// Rows in the order their keys were first set, and where each key is.
pub struct Ordered<K, V, S = RandomState> {
    rows: Vec<(K, V)>,
    at: LookupMap<K, u32, S>,
}

impl<K, V, S: Default> Default for Ordered<K, V, S> {
    fn default() -> Self {
        Ordered { rows: Vec::new(), at: LookupMap::default() }
    }
}

impl<K: Copy + Eq + Hash, V: Clone, S: BuildHasher + Default> Clone for Ordered<K, V, S> {
    fn clone(&self) -> Self {
        let mut at = LookupMap::default();
        for (place, (key, _)) in self.rows.iter().enumerate() {
            at.insert(*key, place as u32);
        }
        Ordered { rows: self.rows.clone(), at }
    }
}

impl<K: Copy + Eq + Hash, V, S: BuildHasher> Ordered<K, V, S> {
    pub fn len(&self) -> usize {
        self.rows.len()
    }

    pub fn is_empty(&self) -> bool {
        self.rows.is_empty()
    }

    pub fn contains(&self, key: K) -> bool {
        self.at.contains_key(&key)
    }

    pub fn get(&self, key: K) -> Option<&V> {
        self.at.get(&key).map(|&at| &self.rows[at as usize].1)
    }

    pub fn get_mut(&mut self, key: K) -> Option<&mut V> {
        self.at.get(&key).map(|&at| &mut self.rows[at as usize].1)
    }

    /// `Map.set`: a key that is there keeps its place and takes the new value.
    pub fn set(&mut self, key: K, value: V) {
        match self.at.entry(key) {
            Entry::Occupied(at) => self.rows[*at.get() as usize].1 = value,
            Entry::Vacant(at) => {
                at.insert(place_after(&self.rows));
                self.rows.push((key, value));
            }
        }
    }

    /// The value of the key, which is `make()` from now on where there was none.
    pub fn get_or_set(&mut self, key: K, make: impl FnOnce() -> V) -> &mut V {
        let at = match self.at.entry(key) {
            Entry::Occupied(at) => *at.get(),
            Entry::Vacant(at) => {
                let place = place_after(&self.rows);
                self.rows.push((key, make()));
                *at.insert(place)
            }
        };
        &mut self.rows[at as usize].1
    }

    /// `Map.delete` of every row from `first` on whose key is `gone`.
    pub fn delete_from(&mut self, first: usize, gone: impl Fn(K) -> bool) {
        for (key, value) in self.rows.split_off(first) {
            self.at.remove(&key);
            if !gone(key) {
                self.set(key, value);
            }
        }
    }

    pub fn into_rows(self) -> Vec<(K, V)> {
        self.rows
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

impl<K: Copy + Eq + Hash, V, S: BuildHasher> Ordered<K, Vec<V>, S> {
    /// One more value behind a key.
    pub fn push(&mut self, key: K, value: V) {
        self.get_or_set(key, Vec::new).push(value);
    }
}

fn place_after<T>(rows: &[T]) -> u32 {
    u32::try_from(rows.len()).expect("a map has fewer rows than 2^32")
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
    fn a_missing_key_is_made_and_a_group_grows() {
        let mut cards = map(&[("yellow", 1)]);
        assert_eq!(*cards.get_or_set("yellow", || unreachable!("the key is there")), 1);
        *cards.get_or_set("red", || 2) += 5;
        assert_eq!(cards.rows(), [("yellow", 1), ("red", 7)]);
        assert!(cards.contains("red") && !cards.contains("green"));
        let mut shown: Ordered<&str, Vec<u32>> = Ordered::default();
        [("red", 9), ("yellow", 4), ("red", 7)].into_iter().for_each(|(card, shirt)| shown.push(card, shirt));
        assert_eq!(shown.rows(), [("red", vec![9, 7]), ("yellow", vec![4])]);
    }

    #[test]
    fn a_copy_finds_its_own_rows() {
        let cards = map(&[("yellow", 1), ("red", 2)]);
        let mut copy = cards.clone();
        copy.set("red", 3);
        copy.set("green", 4);
        assert_eq!(copy.rows(), [("yellow", 1), ("red", 3), ("green", 4)]);
        assert_eq!((cards.get("red"), cards.get("green")), (Some(&2), None));
    }

    #[test]
    fn a_key_that_is_deleted_leaves_the_others_in_their_order() {
        let mut cards = map(&[("yellow", 1), ("red", 2), ("green", 3), ("blue", 4)]);
        cards.delete_from(1, |key| key == "red" || key == "yellow");
        assert_eq!(cards.rows(), [("yellow", 1), ("green", 3), ("blue", 4)]);
        assert_eq!((cards.get("red"), cards.get("blue")), (None, Some(&4)));
        cards.set("red", 5);
        assert_eq!(cards.rows().last(), Some(&("red", 5)));
    }

    #[test]
    fn an_object_lists_whole_numbers_first() {
        let shirts = map(&[("keeper", 0), ("10", 1), ("9", 2), ("01", 3), ("4294967295", 4), ("4294967294", 5), ("bench", 6)]);
        let keys: Vec<&str> = shirts.into_object_rows(|key| key).into_iter().map(|(key, _)| key).collect();
        assert_eq!(keys, ["9", "10", "4294967294", "keeper", "01", "4294967295", "bench"]);
    }
}
