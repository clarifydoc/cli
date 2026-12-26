//! The rows of a list by a text of each.

use link_api::Text;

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
}
