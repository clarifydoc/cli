//! Hash maps and sets that only answer for a key. A hash map's order changes from run to run and output must not, so
//! these cannot be listed: no `iter`, no loop over them, no `extend` with them, no `Debug`. No other file of `native/`
//! names std's (`native/clippy.toml` refuses them); entries to list go in a `BTreeMap` or a sorted `Vec`.
//!
//! ```
//! let mut calls = lookup::LookupMap::new();
//! calls.insert("kickoff", 1);
//! assert_eq!(calls.get("kickoff"), Some(&1));
//! ```
//! ```compile_fail
//! let mut calls = lookup::LookupMap::new();
//! calls.insert("kickoff", 1);
//! for (name, line) in calls {}
//! ```
//! ```compile_fail
//! let mut calls = lookup::LookupMap::new();
//! calls.insert("kickoff", 1);
//! calls.iter();
//! ```
//! ```compile_fail
//! let mut calls = lookup::LookupMap::new();
//! calls.insert("kickoff", 1);
//! format!("{calls:?}");
//! ```

#![expect(clippy::disallowed_types, reason = "the types below hand out no order")]

use std::borrow::Borrow;
use std::collections::hash_map::{Entry, RandomState};
use std::collections::{HashMap, HashSet};
use std::hash::{BuildHasher, Hash};

/// A `HashMap` without an order.
pub struct LookupMap<K, V, S = RandomState>(HashMap<K, V, S>);

impl<K, V, S: Default> Default for LookupMap<K, V, S> {
    fn default() -> Self {
        LookupMap(HashMap::default())
    }
}

impl<K, V> LookupMap<K, V> {
    pub fn new() -> Self {
        Self::default()
    }
}

impl<K, V, S> LookupMap<K, V, S> {
    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

impl<K: Eq + Hash, V, S: BuildHasher> LookupMap<K, V, S> {
    pub fn get<Q: Eq + Hash + ?Sized>(&self, key: &Q) -> Option<&V>
    where
        K: Borrow<Q>,
    {
        self.0.get(key)
    }

    pub fn contains_key<Q: Eq + Hash + ?Sized>(&self, key: &Q) -> bool
    where
        K: Borrow<Q>,
    {
        self.0.contains_key(key)
    }

    pub fn insert(&mut self, key: K, value: V) -> Option<V> {
        self.0.insert(key, value)
    }

    pub fn remove<Q: Eq + Hash + ?Sized>(&mut self, key: &Q) -> Option<V>
    where
        K: Borrow<Q>,
    {
        self.0.remove(key)
    }

    pub fn entry(&mut self, key: K) -> Entry<'_, K, V> {
        self.0.entry(key)
    }

    pub fn clear(&mut self) {
        self.0.clear();
    }
}

/// A `HashSet` without an order.
pub struct LookupSet<T>(HashSet<T>);

impl<T> Default for LookupSet<T> {
    fn default() -> Self {
        LookupSet(HashSet::default())
    }
}

impl<T: Eq + Hash> LookupSet<T> {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn contains<Q: Eq + Hash + ?Sized>(&self, value: &Q) -> bool
    where
        T: Borrow<Q>,
    {
        self.0.contains(value)
    }

    pub fn insert(&mut self, value: T) -> bool {
        self.0.insert(value)
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// The value of a set that holds exactly one.
    pub fn into_only(self) -> Option<T> {
        if self.0.len() == 1 {
            self.0.into_iter().next()
        } else {
            None
        }
    }
}

impl<T: Eq + Hash> FromIterator<T> for LookupSet<T> {
    fn from_iter<I: IntoIterator<Item = T>>(values: I) -> Self {
        LookupSet(values.into_iter().collect())
    }
}
