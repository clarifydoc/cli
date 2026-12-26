use crate::NumberMap;
use model::FileId;
use std::any::Any;
use std::cell::{OnceCell, RefCell};
use std::convert::Infallible;
use std::hash::Hash;
use std::rc::Rc;

/// What the languages keep during a run: one value for each type, built when it is first asked for. The type is private
/// to the language, so nobody else can ask for it. It is dropped with the run. All of the run reads the same value, so
/// `build` asks for no `package_root`, which one of the two forms of [`ImportCx`](crate::ImportCx) does not know.
#[derive(Default)]
pub struct Memo(RefCell<Vec<Rc<dyn Any>>>);

impl Memo {
    /// The value of the type `T`; `build` may ask for values of other types.
    pub fn of<T: 'static>(&self, build: impl FnOnce() -> T) -> Rc<T> {
        let known = self.0.borrow().iter().find_map(|value| Rc::clone(value).downcast::<T>().ok());
        known.unwrap_or_else(|| {
            let value = Rc::new(build());
            self.0.borrow_mut().push(value.clone());
            value
        })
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

    pub fn get_or(&self, key: K, make: impl FnOnce() -> V) -> V {
        let Ok(value) = self.get_or_try(key, || Ok::<V, Infallible>(make()));
        value
    }
}

/// A value for each file of a run, made when it is first asked for.
pub struct PerFile<T>(Box<[OnceCell<T>]>);

impl<T> PerFile<T> {
    pub fn new(files: usize) -> Self {
        PerFile((0..files).map(|_| OnceCell::new()).collect())
    }

    pub fn of(&self, file: FileId, make: impl FnOnce() -> T) -> &T {
        self.0[file.index()].get_or_init(make)
    }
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
    }
}
