//! The parts of an input that are whole numbers, four bytes each, the lowest first (`handNumbers` in
//! `src/core/native-module.ts`). A path and a text are numbers there: their places in the lists that have them.

use crate::Done;
use std::fmt::Debug;

/// The numbers of a piece of such a part.
pub(crate) fn numbers_in(piece: &[u8]) -> impl Iterator<Item = i32> + '_ {
    piece.as_chunks().0.iter().map(|bytes| i32::from_le_bytes(*bytes))
}

/// The numbers of a part, read one after the other.
pub(crate) struct Numbers<'a> {
    part: String,
    left: std::slice::Iter<'a, i32>,
}

impl<'a> Numbers<'a> {
    pub fn of(part: impl Debug, numbers: &'a [i32]) -> Self {
        Numbers { part: format!("{part:?}"), left: numbers.iter() }
    }

    /// All of them, as records.
    pub fn rows<T>(mut self, mut row: impl FnMut(&mut Self) -> Done<T>) -> Done<Vec<T>> {
        let mut rows = Vec::new();
        while !self.left.as_slice().is_empty() {
            rows.push(row(&mut self)?);
        }
        Ok(rows)
    }

    /// How many items there are, and those.
    pub fn list<T>(&mut self, item: impl Fn(&mut Self) -> Done<T>) -> Done<Vec<T>> {
        (0..self.next()?).map(|_| item(self)).collect()
    }

    pub fn next(&mut self) -> Done<u32> {
        let number = self.left.next().ok_or_else(|| format!("{} ends within a record", self.part))?;
        u32::try_from(*number).map_err(|_| format!("{} holds {number}", self.part))
    }

    /// A place in a list of so many.
    pub fn below(&mut self, count: usize) -> Done<u32> {
        let number = self.next()?;
        ((number as usize) < count).then_some(number).ok_or_else(|| format!("{} holds {number}, and there are {count}", self.part))
    }
}
