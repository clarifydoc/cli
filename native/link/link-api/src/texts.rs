use lookup::LookupMap;
use model::{Model, Str};
use std::cell::{OnceCell, RefCell};
use std::rc::Rc;

/// A text of a run by its number. Two are equal when their texts are.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Text(Held);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Held {
    Model(Str),
    /// The n-th text the run made, from 1.
    Made(u32),
}

/// The texts of a run. The model is borrowed for as long as the run lives, so nothing is interned in it: a text that no
/// fact holds (`Garage.park.next`, the name a path gives a function) is kept here, once, and dropped with the run. A hook
/// does not write here. It returns a `String` or a `Cow`, and the linker keeps what goes into a link; who writes the
/// output reads it back with `get`.
pub struct Texts<'m> {
    model: &'m Model,
    made: RefCell<LookupMap<Rc<str>, u32>>,
    /// Row n has room for 2^n texts and is made whole, so a text never moves and `get` can lend it.
    rows: [OnceCell<Row>; 32],
}

type Row = Box<[OnceCell<Rc<str>>]>;

impl<'m> Texts<'m> {
    pub(crate) fn new(model: &'m Model) -> Self {
        Texts { model, made: RefCell::default(), rows: [const { OnceCell::new() }; 32] }
    }

    pub fn keep(&self, text: &str) -> Text {
        if let Some(known) = self.model.strings.find(text) {
            return Text(Held::Model(known));
        }
        let mut made = self.made.borrow_mut();
        if let Some(known) = made.get(text) {
            return Text(Held::Made(*known));
        }
        let number = u32::try_from(made.len() + 1).expect("fewer texts than 2^32");
        let text: Rc<str> = text.into();
        self.place(number).get_or_init(|| Rc::clone(&text));
        made.insert(text, number);
        Text(Held::Made(number))
    }

    pub fn get(&self, text: Text) -> &str {
        match text.0 {
            Held::Model(string) => self.model.strings.get(string),
            Held::Made(number) => self.place(number).get().expect("a number is given with its text"),
        }
    }

    fn place(&self, number: u32) -> &OnceCell<Rc<str>> {
        let row = number.ilog2();
        let texts = self.rows[row as usize].get_or_init(|| (0..1usize << row).map(|_| OnceCell::new()).collect());
        &texts[(number - (1 << row)) as usize]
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
        assert_eq!(texts.keep("Garage"), Text(Held::Model(known)));
        let first = texts.keep("Garage.park");
        let lent = texts.get(first);
        let more: Vec<Text> = (0..1000).map(|n| texts.keep(&format!("Garage.bay{n}"))).collect();
        assert_eq!((lent, texts.keep("Garage.park")), ("Garage.park", first));
        assert!(more.iter().enumerate().all(|(n, text)| texts.get(*text) == format!("Garage.bay{n}")));
        assert_eq!(texts.get(texts.keep("")), "");
    }
}
