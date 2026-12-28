use crate::Rows;
use model::{Model, Slots, Str};
use std::cell::RefCell;
use std::num::NonZeroU32;

/// A text of a run by its number: those of the model first, under the number they have there, then the ones the run made.
/// Two are equal when their texts are.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Text(NonZeroU32);

impl Text {
    pub const EMPTY: Text = Text::from_index(Str::EMPTY.index());

    pub(crate) const fn from_index(index: usize) -> Self {
        Text(NonZeroU32::MIN.saturating_add(index as u32))
    }

    /// Its place in a table with a row for each text. A table made before a text has no row for it.
    pub const fn index(self) -> usize {
        self.0.get() as usize - 1
    }

    /// The text where it says something, as [`model::said`] gives one of the facts.
    pub fn said(self) -> Option<Text> {
        (self != Text::EMPTY).then_some(self)
    }
}

/// Whether the text is there and says something, as [`model::says`] answers for one of the facts.
pub fn is_said(text: Option<Text>) -> bool {
    text.and_then(Text::said).is_some()
}

impl From<Str> for Text {
    fn from(string: Str) -> Self {
        Text::from_index(string.index())
    }
}

impl PartialEq<Text> for Str {
    fn eq(&self, text: &Text) -> bool {
        Text::from(*self) == *text
    }
}

/// The texts of a run. The model is borrowed for as long as the run lives, so nothing is interned in it: a text that no
/// fact holds (`Garage.park.next`, the name a path gives a function) is kept here, once, and dropped with the run. A hook
/// does not write here. It returns a `String` or a `Cow`, and the linker keeps what goes into a link; who writes the
/// output reads it back with `get`.
pub struct Texts<'m> {
    model: &'m Model,
    /// The numbers of `rows`, from 1.
    made: RefCell<Slots>,
    rows: Rows<Box<str>>,
}

impl<'m> Texts<'m> {
    pub(crate) fn new(model: &'m Model) -> Self {
        Texts { model, made: RefCell::default(), rows: Rows::default() }
    }

    pub fn keep(&self, text: &str) -> Text {
        let hash = self.model.strings.hash(text);
        self.find_hashed(hash, text).unwrap_or_else(|| {
            let mut made = self.made.borrow_mut();
            let number = made.len().checked_add(1).expect("fewer texts than 2^32");
            self.rows.place(number).get_or_init(|| text.into());
            made.add(hash, number, |known| self.model.strings.hash(self.get(self.made_text(known))));
            self.made_text(number)
        })
    }

    /// The symbol of a member as the facts write it (`Garage.park`). It is kept: who only looks a member up in a table asks
    /// for a text that is already there.
    pub fn member(&self, owner: Text, name: impl Into<Text>) -> Text {
        self.keep(&[self.get(owner), ".", self.get(name.into())].concat())
    }

    /// A text that somebody has kept or a fact holds. No table can have another one, so `None` is an answer.
    pub fn find(&self, text: &str) -> Option<Text> {
        self.find_hashed(self.model.strings.hash(text), text)
    }

    fn find_hashed(&self, hash: u64, text: &str) -> Option<Text> {
        let known = self.model.strings.find_hashed(hash, text).map(Text::from);
        let is_meant = |number| self.get(self.made_text(number)) == text;
        known.or_else(|| self.made.borrow().find(hash, is_meant).map(|number| self.made_text(number)))
    }

    pub fn get(&self, text: Text) -> &str {
        match self.in_model(text) {
            Some(string) => self.model.strings.get(string),
            None => self.rows.place((text.index() - self.model.strings.len()) as u32 + 1).get().expect("a number is given with its text"),
        }
    }

    /// The text as the facts hold it.
    pub fn in_model(&self, text: Text) -> Option<Str> {
        self.model.strings.at(text.index())
    }

    fn made_text(&self, number: u32) -> Text {
        Text::from_index(self.model.strings.len() + number as usize - 1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_is_kept_once_and_stays_where_it_is() {
        let mut model = Model::default();
        let known = model.strings.intern("Garage");
        let texts = Texts::new(&model);
        assert_eq!(texts.keep("Garage"), Text::from(known));
        let first = texts.keep("Garage.park");
        let lent = texts.get(first);
        assert_eq!(texts.member(texts.keep("Garage"), texts.keep("park")), first);
        let more: Vec<Text> = (0..1000).map(|n| texts.keep(&format!("Garage.bay{n}"))).collect();
        assert_eq!((lent, texts.keep("Garage.park")), ("Garage.park", first));
        assert!(more.iter().enumerate().all(|(n, text)| texts.get(*text) == format!("Garage.bay{n}")));
        assert_eq!(texts.get(texts.keep("")), "");
    }
}
