//! A set of names that is made once and then only asked.

use link_api::{Text, Texts};
use std::ops::Deref;

/// Sorted by the number of the text, so a question is a binary search. The order says nothing of the source.
pub struct NameSet(Box<[Text]>);

impl NameSet {
    pub fn contains(&self, name: Text) -> bool {
        self.place(name).is_some()
    }

    /// The same for a part of a text. Making a set keeps the texts of its names, so the set comes before the look for the text.
    pub(crate) fn has_text(&self, texts: &Texts, text: &str) -> bool {
        texts.find(text).is_some_and(|name| self.contains(name))
    }

    pub(crate) fn place(&self, name: Text) -> Option<usize> {
        self.0.binary_search_by_key(&name.index(), |held| held.index()).ok()
    }
}

impl FromIterator<Text> for NameSet {
    fn from_iter<I: IntoIterator<Item = Text>>(names: I) -> Self {
        let mut names: Vec<Text> = names.into_iter().collect();
        names.sort_unstable_by_key(|name| name.index());
        names.dedup();
        Self(names.into())
    }
}

impl Deref for NameSet {
    type Target = [Text];
    fn deref(&self) -> &[Text] {
        &self.0
    }
}
