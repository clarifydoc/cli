//! What a question changes for those that are asked inside it. It is put back when the guard is dropped, so also where the
//! question ends with a [`Stop`](crate::Stop) and `?` leaves in the middle. Nothing is borrowed while a guard is alive.

use std::cell::{Cell, RefCell};

/// A cell with another value for as long as this lives. Two of them are dropped in the opposite order of their making, as
/// local variables are.
#[must_use = "the old value is put back when this is dropped"]
pub(crate) struct Kept<'c, T: Copy> {
    cell: &'c Cell<T>,
    old: T,
}

/// Sets the cell, and puts the value of now back at the end of the scope: `try { … } finally { ctx.tailHead = before }`.
pub(crate) fn set<T: Copy>(cell: &Cell<T>, value: T) -> Kept<'_, T> {
    Kept { cell, old: cell.replace(value) }
}

/// The same where the TypeScript puts `undefined` there at the end, whatever was there before.
pub(crate) fn set_then_empty<T: Copy>(cell: &Cell<Option<T>>, value: T) -> Kept<'_, Option<T>> {
    cell.set(Some(value));
    Kept { cell, old: None }
}

impl<T: Copy> Drop for Kept<'_, T> {
    fn drop(&mut self) {
        self.cell.set(self.old);
    }
}

/// The questions that are open now. There are as many as are asked inside each other, so they are gone through one by one.
/// It is a field that others look into (`borrow().len()` is the depth); [`open`] alone puts something in.
pub type InFlight<K> = RefCell<Vec<K>>;

/// One open question. It is closed when this is dropped.
#[must_use = "the question is closed when this is dropped"]
pub(crate) struct Open<'c, K>(&'c InFlight<K>);

/// Opens the question. `None` where it is asked inside its own answer.
pub(crate) fn open<K: PartialEq>(questions: &InFlight<K>, key: K) -> Option<Open<'_, K>> {
    let mut held = questions.borrow_mut();
    if held.contains(&key) {
        return None;
    }
    held.push(key);
    Some(Open(questions))
}

impl<K> Drop for Open<'_, K> {
    fn drop(&mut self) {
        self.0.borrow_mut().pop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::stop;
    use crate::{Res, Stop};

    #[test]
    fn a_stop_puts_every_value_back() {
        let (line, kit) = (Cell::new(1), Cell::new(Some("home")));
        let inner = || -> Res<()> {
            let _line = set(&line, 3);
            let _kit = set_then_empty(&kit, "away");
            assert_eq!((line.get(), kit.get()), (3, Some("away")));
            stop(7)
        };
        let outer = || -> Res<()> {
            let _line = set(&line, 2);
            assert_eq!(inner(), Err(Stop::Outside(("symbol-linker", 7))));
            assert_eq!((line.get(), kit.get()), (2, None));
            inner()
        };
        assert!(outer().is_err());
        assert_eq!((line.get(), kit.get()), (1, None));
    }

    #[test]
    fn a_question_inside_itself_is_seen_and_a_stop_closes_it() {
        let questions = InFlight::default();
        fn ask(questions: &InFlight<u32>, number: u32, last: u32) -> Res<Option<usize>> {
            let Some(_open) = open(questions, number) else { return Ok(None) };
            if number == last {
                return stop(7);
            }
            if number == 9 {
                return Ok(Some(questions.borrow().len()));
            }
            ask(questions, if number == 5 { 1 } else { number + 1 }, last)
        }
        assert_eq!(ask(&questions, 7, 0), Ok(Some(3)));
        assert_eq!(ask(&questions, 1, 0), Ok(None));
        assert!(questions.borrow().is_empty());
        assert!(ask(&questions, 1, 4).is_err());
        assert!(questions.borrow().is_empty());
        assert_eq!(ask(&questions, 7, 0), Ok(Some(3)));
    }
}
