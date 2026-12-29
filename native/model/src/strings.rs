//! Every string of a run once, in one buffer, and the number that names it.

use crate::resolver_ids::RESOLVER_IDS;
use std::hash::{BuildHasher, RandomState};
use std::num::NonZeroU32;

/// A string of a [`Strings`]. Two are equal when their texts are.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Str(NonZeroU32);

impl Str {
    /// Its place in a table that has a row for each string.
    pub const fn index(self) -> usize {
        self.0.get() as usize - 1
    }

    /// The empty text, which every [`Strings`] holds.
    pub const EMPTY: Str = Str(NonZeroU32::MIN);

    /// What follows `dispatch:` in the strategy of a link through a map of functions, and of one that a library runs: a rule
    /// states them of a run whose facts name neither.
    pub const OBJECT_MAP: Str = Str(NonZeroU32::MIN.saturating_add(1));
    pub const LIBRARY_OPTION: Str = Str(NonZeroU32::MIN.saturating_add(2));
    /// The same for what runs because a reactive cell is written.
    pub const REACTIVE_TRIGGER: Str = Str(NonZeroU32::MIN.saturating_add(3));
    /// The same for what a call hands to a parameter.
    pub const PARAM_ARG: Str = Str(NonZeroU32::MIN.saturating_add(4));
    /// The same for a call through a module that a generator writes.
    pub const FOREIGN_BINDING: Str = Str(NonZeroU32::MIN.saturating_add(5));
    const FIXED: [(Str, &'static str); 6] = [
        (Str::EMPTY, ""),
        (Str::OBJECT_MAP, "object-map"),
        (Str::LIBRARY_OPTION, "library-option"),
        (Str::REACTIVE_TRIGGER, "reactive-trigger"),
        (Str::PARAM_ARG, "param-arg"),
        (Str::FOREIGN_BINDING, "foreign-binding"),
    ];

    /// The same for the links of a dispatch resolver, by its id. An id that is not listed ends the build where it is a
    /// constant that asks.
    pub const fn of_resolver(id: &str) -> Str {
        let mut at = 0;
        while at < RESOLVER_IDS.len() {
            if same(RESOLVER_IDS[at].as_bytes(), id.as_bytes()) {
                return Str(NonZeroU32::MIN.saturating_add((Str::FIXED.len() + at) as u32));
            }
            at += 1;
        }
        panic!("RESOLVER_IDS has no such id")
    }

    pub(crate) fn number(self) -> u32 {
        self.0.get()
    }

    /// The string of a number that `number` gave.
    pub(crate) fn from_number(number: u32) -> Str {
        Str(NonZeroU32::new(number).expect("a string has a number"))
    }
}

/// `one == other`, which no constant can ask.
const fn same(one: &[u8], other: &[u8]) -> bool {
    let mut at = 0;
    while at < one.len() && at < other.len() && one[at] == other[at] {
        at += 1;
    }
    at == one.len() && at == other.len()
}

/// A text of the facts that says something: `""` is false in JavaScript, as an absent text is.
pub fn said(text: impl Into<Option<Str>>) -> Option<Str> {
    text.into().filter(|text| *text != Str::EMPTY)
}

/// Whether [`said`] gives a text (`!!text`).
pub fn says(text: impl Into<Option<Str>>) -> bool {
    said(text).is_some()
}

/// The strings: their texts one after the other, where each ends, and a hash table of their numbers.
pub struct Strings {
    text: String,
    /// `ends[n]` is where string `n` ends and the next one begins; the first item stands for no string.
    ends: Vec<u32>,
    slots: Slots,
    hasher: RandomState,
}

impl Default for Strings {
    fn default() -> Self {
        let mut strings = Strings { text: String::new(), ends: vec![0], slots: Slots::default(), hasher: RandomState::new() };
        for (string, text) in Str::FIXED {
            assert_eq!(strings.intern(text), string);
        }
        for id in RESOLVER_IDS {
            assert_eq!(strings.intern(id), Str::of_resolver(id));
        }
        strings
    }
}

impl Strings {
    /// The string at a place; none beyond the last.
    pub fn at(&self, index: usize) -> Option<Str> {
        (index < self.len()).then(|| Str::from_number(index as u32 + 1))
    }

    /// How many different strings there are.
    pub fn len(&self) -> usize {
        self.ends.len() - 1
    }

    pub fn is_empty(&self) -> bool {
        false
    }

    pub fn get(&self, string: Str) -> &str {
        let n = string.0.get() as usize;
        &self.text[self.ends[n - 1] as usize..self.ends[n] as usize]
    }

    /// The string of a text, if it was interned.
    pub fn find(&self, text: &str) -> Option<Str> {
        self.find_hashed(self.hash(text), text)
    }

    /// The hash that [`Strings::find_hashed`] takes. [`Slots`] of further texts can go by it too.
    pub fn hash(&self, text: &str) -> u64 {
        self.hasher.hash_one(text)
    }

    pub fn find_hashed(&self, hash: u64, text: &str) -> Option<Str> {
        self.slots.find(hash, |number| self.get(Str::from_number(number)) == text).map(Str::from_number)
    }

    /// The string of a text; the same one for the same text.
    ///
    /// Panics when all texts together pass 4 GiB, which is all the memory a WebAssembly module has.
    pub fn intern(&mut self, text: &str) -> Str {
        let hash = self.hash(text);
        if let Some(known) = self.find_hashed(hash, text) {
            return known;
        }
        let number = u32::try_from(self.ends.len()).expect("fewer strings than 2^32");
        self.text.push_str(text);
        self.ends.push(u32::try_from(self.text.len()).expect("the texts of a run stay under 4 GiB"));
        let mut slots = std::mem::take(&mut self.slots);
        slots.add(hash, number, |known| self.hash(self.get(Str::from_number(known))));
        self.slots = slots;
        Str::from_number(number)
    }

    /// The bytes they take, without the room kept for more.
    pub fn bytes(&self) -> usize {
        self.text.len() + (self.ends.len() + self.slots.numbers.len()) * size_of::<u32>()
    }

    /// Gives back the memory kept for growing.
    pub fn shrink(&mut self) {
        self.text.shrink_to_fit();
        self.ends.shrink_to_fit();
    }
}

/// Numbers of texts, 0 for none, each in the first free place from the one its hash gives. Who has the texts says which is
/// meant.
#[derive(Default)]
pub struct Slots {
    /// As many as a power of two, or none.
    numbers: Vec<u32>,
    held: u32,
}

impl Slots {
    pub fn len(&self) -> u32 {
        self.held
    }

    pub fn is_empty(&self) -> bool {
        self.held == 0
    }

    pub fn find(&self, hash: u64, is_meant: impl Fn(u32) -> bool) -> Option<u32> {
        self.places(hash).map(|at| self.numbers[at]).take_while(|number| *number != 0).find(|number| is_meant(*number))
    }

    /// Adds a number that is not there. `hash_of` is asked for those that are, when they need more room.
    pub fn add(&mut self, hash: u64, number: u32, hash_of: impl Fn(u32) -> u64) {
        // One place in four stays free, so that a search ends.
        if (self.held as usize + 1) * 4 > self.numbers.len() * 3 {
            let room = (self.numbers.len() * 2).max(64);
            let held = std::mem::replace(&mut self.numbers, vec![0; room]);
            held.into_iter().filter(|number| *number != 0).for_each(|number| self.put(hash_of(number), number));
        }
        self.put(hash, number);
        self.held += 1;
    }

    fn put(&mut self, hash: u64, number: u32) {
        let free = self.places(hash).find(|at| self.numbers[*at] == 0).expect("a free place");
        self.numbers[free] = number;
    }

    fn places(&self, hash: u64) -> impl Iterator<Item = usize> {
        let room = self.numbers.len();
        (0..room).map(move |step| (hash as usize).wrapping_add(step) & (room - 1))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_text_is_one_string() {
        let mut strings = Strings::default();
        let club = strings.intern("Club");
        assert_eq!(strings.intern("Club"), club);
        assert_ne!(strings.intern("club"), club);
        assert_eq!(strings.get(club), "Club");
        assert_eq!(strings.intern(""), Str::EMPTY);
        assert_eq!(strings.find("Club"), Some(club));
        assert_eq!(strings.find("Clu"), None);
        assert_eq!(strings.len(), 2 + Strings::default().len());
    }

    #[test]
    fn texts_stay_what_they_are_while_the_table_grows() {
        let mut strings = Strings::default();
        let all: Vec<(String, Str)> = (0..5000).map(|n| format!("player{n}é")).map(|text| (text.clone(), strings.intern(&text))).collect();
        strings.shrink();
        for (text, string) in &all {
            assert_eq!(strings.get(*string), text);
            assert_eq!(strings.find(text), Some(*string));
        }
        assert_eq!(strings.len(), 5000 + Strings::default().len());
    }

    #[test]
    fn a_string_and_none_take_four_bytes() {
        assert_eq!(size_of::<Option<Str>>(), 4);
    }
}
