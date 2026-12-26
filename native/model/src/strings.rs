//! Every string of a run once, in one buffer, and the number that names it.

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

    pub(crate) fn number(self) -> u32 {
        self.0.get()
    }

    /// The string of a number that `number` gave.
    pub(crate) fn from_number(number: u32) -> Str {
        Str(NonZeroU32::new(number).expect("a string has a number"))
    }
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
    /// Numbers of strings by hash, 0 where there is none; as many as a power of two.
    slots: Vec<u32>,
    hasher: RandomState,
}

impl Default for Strings {
    fn default() -> Self {
        let mut strings = Strings { text: String::new(), ends: vec![0], slots: vec![0; 64], hasher: RandomState::new() };
        assert_eq!(strings.intern(""), Str::EMPTY);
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
        self.slot(text).ok()
    }

    /// The string of a text; the same one for the same text.
    ///
    /// Panics when all texts together pass 4 GiB, which is all the memory a WebAssembly module has.
    pub fn intern(&mut self, text: &str) -> Str {
        let slot = match self.slot(text) {
            Ok(known) => return known,
            Err(slot) => slot,
        };
        let number = u32::try_from(self.ends.len()).expect("fewer strings than 2^32");
        self.text.push_str(text);
        self.ends.push(u32::try_from(self.text.len()).expect("the texts of a run stay under 4 GiB"));
        self.slots[slot] = number;
        // One slot in four stays free, so that a search ends.
        if self.ends.len() * 4 > self.slots.len() * 3 {
            self.grow();
        }
        Str::from_number(number)
    }

    /// The string of a text, or the slot it belongs into.
    fn slot(&self, text: &str) -> Result<Str, usize> {
        let last = self.slots.len() - 1;
        let mut slot = self.hasher.hash_one(text) as usize & last;
        while self.slots[slot] != 0 {
            let known = Str::from_number(self.slots[slot]);
            if self.get(known) == text {
                return Ok(known);
            }
            slot = (slot + 1) & last;
        }
        Err(slot)
    }

    fn grow(&mut self) {
        self.slots = vec![0; self.slots.len() * 2];
        for number in 1..self.ends.len() as u32 {
            if let Err(slot) = self.slot(self.get(Str::from_number(number))) {
                self.slots[slot] = number;
            }
        }
    }

    /// The bytes they take, without the room kept for more.
    pub fn bytes(&self) -> usize {
        self.text.len() + (self.ends.len() + self.slots.len()) * size_of::<u32>()
    }

    /// Gives back the memory kept for growing.
    pub fn shrink(&mut self) {
        self.text.shrink_to_fit();
        self.ends.shrink_to_fit();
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
        assert_eq!(strings.len(), 3);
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
        assert_eq!(strings.len(), 5001);
    }

    #[test]
    fn a_string_and_none_take_four_bytes() {
        assert_eq!(size_of::<Option<Str>>(), 4);
    }
}
