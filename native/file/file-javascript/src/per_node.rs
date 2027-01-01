//! Answers that are kept for the nodes they were asked about.

use std::cell::RefCell;
use std::rc::Rc;

use file_tree::Node;
use lookup::LookupMap;

use crate::index::Index;

/// An answer for each node that was asked about.
pub struct PerNode<T>(RefCell<LookupMap<usize, Rc<T>>>);

impl<T> Default for PerNode<T> {
    fn default() -> Self {
        PerNode(RefCell::default())
    }
}

impl<T> PerNode<T> {
    /// The answer for a node, read when it is the first time.
    pub fn of(&self, node: Node<'_>, read: impl FnOnce() -> T) -> Rc<T> {
        if let Some(known) = self.0.borrow().get(&node.index()) {
            return known.clone();
        }
        let answer = Rc::new(read());
        self.0.borrow_mut().insert(node.index(), answer.clone());
        answer
    }
}

/// The answers of a file before the first question.
pub fn none_yet<T: Default>(_: &Index) -> T {
    T::default()
}
