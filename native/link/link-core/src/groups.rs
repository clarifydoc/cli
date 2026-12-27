//! Lists: their rows by a text of each, and what they hold already.

use link_api::Text;

/// Adds what the list does not hold yet.
pub(crate) fn add_once<T: PartialEq>(list: &mut Vec<T>, one: T) {
    if !list.contains(&one) {
        list.push(one);
    }
}

/// The rows of a `Map<string, T[]>` of one file: by the number of the key, those of one key in the order they came.
pub(crate) struct Groups<T>(Box<[(Text, T)]>);

impl<T: Copy> Groups<T> {
    pub(crate) fn new(mut rows: Vec<(Text, T)>) -> Self {
        rows.sort_by_key(|(key, _)| key.index());
        Groups(rows.into())
    }

    pub(crate) fn of(&self, key: Text) -> impl DoubleEndedIterator<Item = T> + ExactSizeIterator + '_ {
        let from = self.0.partition_point(|(own, _)| own.index() < key.index());
        let to = from + self.0[from..].partition_point(|(own, _)| *own == key);
        self.0[from..to].iter().map(|(_, value)| *value)
    }

    /// Every key with its rows, by the number of the key.
    pub(crate) fn by_key(&self) -> impl Iterator<Item = (Text, Vec<T>)> + '_ {
        self.0.chunk_by(|(a, _), (b, _)| a == b).map(|rows| (rows[0].0, rows.iter().map(|(_, value)| *value).collect()))
    }
}
