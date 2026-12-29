use crate::{NumberMap, Run};
use model::FileId;
use std::any::Any;
use std::cell::{OnceCell, RefCell};
use std::convert::Infallible;
use std::hash::Hash;
use std::rc::Rc;

/// What the languages keep during a run: one value for each type, built when it is first asked for. The type is private
/// to the language, so nobody else can ask for it. It is dropped with the run. All of the run reads the same value, so
/// `build` asks for no `package_root`, which one of the two forms of [`ImportCx`](crate::ImportCx) does not know.
///
/// The files that the dispatch resolvers of the same languages see have one of their own, beside that of the run.
#[derive(Default)]
pub struct Memo(RefCell<Vec<Rc<dyn Any>>>);

impl Memo {
    /// The value of the type `T`; `build` may ask for values of other types.
    pub fn of<T: 'static>(&self, build: impl FnOnce() -> T) -> Rc<T> {
        let Ok(value) = self.of_or_try(|| Ok::<T, Infallible>(build()));
        value
    }

    /// The same where making it may fail. An error is not kept.
    pub fn of_or_try<T: 'static, E>(&self, build: impl FnOnce() -> Result<T, E>) -> Result<Rc<T>, E> {
        let known = self.0.borrow().iter().find_map(|value| Rc::clone(value).downcast::<T>().ok());
        if let Some(known) = known {
            return Ok(known);
        }
        let value = Rc::new(build()?);
        self.0.borrow_mut().push(value.clone());
        Ok(value)
    }
}

/// Answers by a key, each made when it is first asked for. Nothing is borrowed while one is made, so making it may ask the
/// same table for others. An error is not kept: the next question makes the answer again.
pub struct Cached<K, V>(RefCell<NumberMap<K, V>>);

impl<K, V> Default for Cached<K, V> {
    fn default() -> Self {
        Cached(RefCell::default())
    }
}

impl<K: Eq + Hash, V: Clone> Cached<K, V> {
    pub fn get_or_try<E>(&self, key: K, make: impl FnOnce() -> Result<V, E>) -> Result<V, E> {
        if let Some(known) = self.0.borrow().get(&key) {
            return Ok(known.clone());
        }
        let made = make()?;
        self.0.borrow_mut().insert(key, made.clone());
        Ok(made)
    }

    /// What is kept, for a question that does not keep every answer it makes. `keep` is then said where the TypeScript
    /// says `memo.set`.
    pub fn known(&self, key: &K) -> Option<V> {
        self.0.borrow().get(key).cloned()
    }

    pub fn keep(&self, key: K, value: V) {
        self.0.borrow_mut().insert(key, value);
    }

    pub fn get_or(&self, key: K, make: impl FnOnce() -> V) -> V {
        let Ok(value) = self.get_or_try(key, || Ok::<V, Infallible>(make()));
        value
    }
}

/// A value for each file of a run, made when it is first asked for. The first question makes the room for all of them.
pub struct PerFile<T>(OnceCell<Box<[OnceCell<T>]>>);

impl<T> Default for PerFile<T> {
    fn default() -> Self {
        PerFile(OnceCell::new())
    }
}

impl<T> PerFile<T> {
    pub fn of(&self, run: &Run, file: FileId, make: impl FnOnce() -> T) -> &T {
        self.cell(run, file).get_or_init(make)
    }

    /// The same where making it may fail. An error is not kept.
    pub fn of_or_try<E>(&self, run: &Run, file: FileId, make: impl FnOnce() -> Result<T, E>) -> Result<&T, E> {
        once_or_try(self.cell(run, file), make)
    }

    fn cell(&self, run: &Run, file: FileId) -> &OnceCell<T> {
        &self.0.get_or_init(|| run.files().iter().map(|_| OnceCell::new()).collect())[file.index()]
    }
}

/// The value of the cell, made when it is first asked for. An error is not kept. Nothing is borrowed while the value is
/// made; where making it asks for itself, the inner answer stays.
pub fn once_or_try<T, E>(cell: &OnceCell<T>, make: impl FnOnce() -> Result<T, E>) -> Result<&T, E> {
    if let Some(known) = cell.get() {
        return Ok(known);
    }
    let made = make()?;
    Ok(cell.get_or_init(|| made))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_answer_is_made_once_and_may_ask_for_others() {
        let goals: Cached<u32, u32> = Cached::default();
        let total = goals.get_or(2, || 1 + goals.get_or(1, || 1));
        assert_eq!((total, goals.get_or(2, || unreachable!()), goals.get_or(1, || unreachable!())), (2, 2, 1));
        assert_eq!(goals.get_or_try(3, || Err("rain")), Err("rain"));
        assert_eq!(goals.get_or_try(3, || Ok::<u32, &str>(3)), Ok(3));
        goals.keep(4, 5);
        assert_eq!([goals.known(&4), goals.known(&5)], [Some(5), None]);
    }

    #[test]
    fn there_is_one_value_of_a_type() {
        let memo = Memo::default();
        assert_eq!(memo.of_or_try(|| Err::<u32, _>("rain")), Err("rain"));
        assert_eq!((*memo.of(|| 1u32 + u32::from(*memo.of(|| 1u8))), *memo.of(|| 9u32), *memo.of(|| 9u8)), (2, 2, 1));
    }

    #[test]
    fn a_value_that_could_not_be_made_is_asked_for_again() {
        let score = OnceCell::new();
        assert_eq!(once_or_try(&score, || Err("rain")), Err("rain"));
        assert_eq!(once_or_try(&score, || Ok::<u32, &str>(3)), Ok(&3));
        assert_eq!(once_or_try(&score, || Err("rain")), Ok(&3));
    }
}
