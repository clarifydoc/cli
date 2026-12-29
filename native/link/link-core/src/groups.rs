//! Lists: their rows by a text of each, what they hold already, and which of them a test keeps.

use crate::Res;
use link_api::{Text, Texts};

/// Adds what the list does not hold yet.
pub(crate) fn add_once<T: PartialEq>(list: &mut Vec<T>, one: T) {
    if !list.contains(&one) {
        list.push(one);
    }
}

/// Adds a row in the place of the one with its key, else behind the others: what `Map.set` does. The first of a key stands
/// where the key came first, and says what came last. Where the first is to stay, look for the key and push.
pub(crate) fn keep_last<T, K: PartialEq>(list: &mut Vec<T>, one: T, key: impl Fn(&T) -> K) {
    let wanted = key(&one);
    match list.iter_mut().find(|known| key(known) == wanted) {
        Some(known) => *known = one,
        None => list.push(one),
    }
}

/// Whether it holds of all of them: `all`, whose test may stop. It asks no further than the first of which it does not.
pub(crate) fn all_of<T>(items: impl IntoIterator<Item = T>, says: impl Fn(T) -> Res<bool>) -> Res<bool> {
    for item in items {
        if !says(item)? {
            return Ok(false);
        }
    }
    Ok(true)
}

/// Those of which it holds, in their order: `filter`, whose test may stop.
pub(crate) fn kept<T>(items: impl IntoIterator<Item = T>, says: impl Fn(&T) -> Res<bool>) -> Res<Vec<T>> {
    let mut kept = Vec::new();
    for item in items {
        if says(&item)? {
            kept.push(item);
        }
    }
    Ok(kept)
}

/// The rows of a `Map<string, T[]>` of one file: by the number of the key, those of one key in the order they came.
pub(crate) struct Groups<T>(Box<[(Text, T)]>);

impl<T: Copy> Groups<T> {
    pub(crate) fn new(mut rows: Vec<(Text, T)>) -> Self {
        rows.sort_by_key(|(key, _)| key.index());
        Groups(rows.into())
    }

    pub(crate) fn of(&self, key: Text) -> impl DoubleEndedIterator<Item = T> + ExactSizeIterator + Clone + '_ {
        let from = self.0.partition_point(|(own, _)| own.index() < key.index());
        let to = from + self.0[from..].partition_point(|(own, _)| *own == key);
        self.0[from..to].iter().map(|(_, value)| *value)
    }

    /// The same for a part of a text. Making the groups keeps the texts of their keys, so they come before the look for the text.
    pub(crate) fn of_text<'g>(&'g self, texts: &Texts, text: &str) -> impl Iterator<Item = T> + Clone + 'g {
        texts.find(text).into_iter().flat_map(|key| self.of(key))
    }

    /// Every key with its rows, by the number of the key.
    pub(crate) fn by_key(&self) -> impl Iterator<Item = (Text, Vec<T>)> + '_ {
        self.0.chunk_by(|(a, _), (b, _)| a == b).map(|rows| (rows[0].0, rows.iter().map(|(_, value)| *value).collect()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_later_row_takes_the_place_of_the_one_with_its_key() {
        let mut shirts: Vec<(&str, u32)> = Vec::new();
        for row in [("Club", 7), ("Player", 9), ("Club", 10)] {
            keep_last(&mut shirts, row, |(name, _)| *name);
        }
        assert_eq!(shirts, [("Club", 10), ("Player", 9)]);
    }
}
