//! What the text of a call says by itself, and the calls through a map or a record of functions.

mod declared;
mod maps;
mod modules;
mod records;
mod spelling;
mod types;

pub use declared::{declared_leaf_names, DeclaredLeaves};
pub use maps::{family_holds_maps, MapFamilies};
pub(crate) use spelling::{before, begins_at, behind, binds_name, dotted_leaf, ends_at, is_plain_name, names_twin, HAS_ANGLE, HAS_COLONS, NEW_WORD};

use crate::Cx;
use link_api::{PerFile, Text};
use link_shared::written::is_class_like;
use model::{FunctionInfo, Id};
pub(crate) use spelling::CLASS_HEAD;
use spelling::*;
use std::cell::{Cell, RefCell};

/// The function that a component's set-up code is.
pub(crate) const SETUP: &str = "<setup>";

/// What the text of a name says, made once for each different one (`split`, `slice`, `toLowerCase` and the patterns).
#[derive(Clone, Copy, Debug)]
pub(crate) struct NameShape {
    /// How many parts the dots make; an empty name has one.
    pub parts: u32,
    /// The parts, where the run had them as texts when the shape was made. One that is `None` stays so, also where the run
    /// keeps the text later. So they are compared with names of the facts and looked up in what `cx.tables` holds before the
    /// first call, never in a table that is built when it is asked.
    pub head: Option<Text>,
    pub tail: Option<Text>,
    /// What stands before the last dot; `None` too where that is nothing.
    pub owner: Option<Text>,
    /// A flag for each question that was asked about the text.
    pub(crate) is: u16,
}

#[derive(Default)]
pub(crate) struct Cache {
    /// By the number of a text: the place of its shape in `shapes` and one, or 0. It grows with the texts.
    shape_at: RefCell<Vec<Cell<u32>>>,
    shapes: RefCell<Vec<NameShape>>,
    /// `memos.recordHeld`, by file.
    record_held: PerFile<crate::name_set::NameSet>,
    /// By file: whether its language family has a map of functions.
    family_has_maps: PerFile<bool>,
}

impl<'r, 'm> Cx<'r, 'm> {
    pub(crate) fn shape(self, name: Text) -> NameShape {
        let cache = &self.caches.shape;
        let known = cache.shape_at.borrow().get(name.index()).map_or(0, Cell::get);
        if known != 0 {
            return cache.shapes.borrow()[known as usize - 1];
        }
        let shape = self.shape_of(name);
        let mut shapes = cache.shapes.borrow_mut();
        shapes.push(shape);
        let place = u32::try_from(shapes.len()).expect("fewer names than 2^32");
        let mut shape_at = cache.shape_at.borrow_mut();
        if shape_at.len() <= name.index() {
            let texts = self.run.model().strings.len().max(name.index() + 1);
            shape_at.resize(texts, Cell::new(0));
        }
        shape_at[name.index()].set(place);
        shape
    }

    fn shape_of(self, name: Text) -> NameShape {
        let (texts, text) = (&self.run.texts, self.run.texts.get(name));
        let mut shape = NameShape { parts: 1, head: Some(name), tail: Some(name), owner: None, is: call_forms(text) };
        let mut head = text;
        if let Some((first, last)) = text.find('.').zip(text.rfind('.')) {
            head = &text[..first];
            shape.parts += text.bytes().filter(|byte| *byte == b'.').count() as u32;
            shape.head = texts.find(head);
            shape.tail = texts.find(&text[last + 1..]);
            shape.owner = if last > 0 { texts.find(&text[..last]) } else { None };
        }
        let mut flag = |on: bool, flag: u16| {
            if on {
                shape.is |= flag
            }
        };
        flag(text.contains('<'), HAS_ANGLE);
        flag(spells_new(text), NEW_WORD);
        flag(is_class_like(head), CLASS_HEAD);
        flag(head.contains("::"), HAS_COLONS);
        flag(dotted_leaf(text).is_some_and(|leaf| !self.tables.declared_leaves.has(self.run, leaf)), NOTHING_DECLARED);
        shape
    }

    /// [`Cx::dotted_parts`] of a name whose shape is there: that has the parts of a short name.
    pub(crate) fn parts_by_shape(self, name: Text, shape: NameShape) -> Vec<Text> {
        match (shape.parts, shape.head.zip(shape.tail)) {
            (1, _) => vec![name],
            (2, Some((head, tail))) => vec![head, tail],
            _ => self.dotted_parts(name),
        }
    }

    /// Whether a parameter of the function is the name or takes it out of what it is given (`{ park: go }`).
    pub(crate) fn param_binds(self, function: Id<FunctionInfo>, name: Text) -> bool {
        let text = self.run.texts.get(name);
        function.of(self.run.model()).params.of(self.run.model()).iter().any(|param| {
            let pattern = self.run.text(param.name);
            param.name == name || (pattern.starts_with(['{', '[']) && binds_name(pattern, text))
        })
    }
}

#[cfg(test)]
mod tests;
