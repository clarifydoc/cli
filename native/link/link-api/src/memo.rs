use std::any::Any;
use std::cell::RefCell;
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
