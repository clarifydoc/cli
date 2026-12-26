//! What the text of a call says by itself, and the calls through a map or a record of functions.

mod declared;
mod maps;
mod modules;
mod records;
mod spelling;
mod types;

pub use declared::{declared_leaf_names, DeclaredLeaves};
pub use maps::{family_holds_maps, MapFamilies};
pub use records::Recorded;
pub(crate) use spelling::{binds_name, HAS_COLONS};

use crate::{Cx, Site};
use js_regex::JsRegex;
use link_api::{Run, Text};
use model::{FunctionInfo, FunctionInfoLocalTypes, Id, Language, Str};
use spelling::*;
use std::cell::{Cell, OnceCell, RefCell};
use std::rc::Rc;

/// What the text of a name says, made once for each different one (`split`, `slice`, `toLowerCase` and the patterns).
#[derive(Clone, Copy, Debug)]
pub struct NameShape {
    /// How many parts the dots make; an empty name has one.
    pub parts: u32,
    /// The parts, where the run has them as texts. No table can hold one that is `None`.
    pub head: Option<Text>,
    pub tail: Option<Text>,
    /// What stands before the last dot; `None` too where that is nothing.
    pub owner: Option<Text>,
    /// A flag for each question that was asked about the text.
    pub(crate) is: u16,
}

pub(crate) struct Cache {
    /// By the number of a text: the place of its shape in `shapes` and one, or 0. It grows with the texts.
    shape_at: RefCell<Vec<Cell<u32>>>,
    shapes: RefCell<Vec<NameShape>>,
    /// `memos.recordHeld`, by file.
    record_held: Box<[OnceCell<crate::name_set::NameSet>]>,
    /// By file: whether its language family has a map of functions. `None` for a file of no family.
    family_has_maps: Box<[OnceCell<Option<bool>>]>,
    /// `pathCallTypesNeedScope.typeSegment`, by language.
    type_segments: Box<[OnceCell<Option<Rc<JsRegex>>>]>,
}

impl Cache {
    pub(crate) fn new(run: &Run) -> Self {
        Cache {
            shape_at: RefCell::default(),
            shapes: RefCell::default(),
            record_held: run.files().iter().map(|_| OnceCell::new()).collect(),
            family_has_maps: run.files().iter().map(|_| OnceCell::new()).collect(),
            type_segments: Language::ALL.iter().map(|_| OnceCell::new()).collect(),
        }
    }
}

/// Whether a text of the facts is there and says something: `""` is false in JavaScript.
pub(crate) fn says(text: Option<Str>) -> bool {
    text.is_some_and(|text| text != Str::EMPTY)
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
        match dotted_leaf(text) {
            Ok(leaf) => flag(leaf.is_some_and(|leaf| !self.tables.declared_leaves.has(self.run, leaf)), NOTHING_DECLARED),
            Err(_) => flag(true, LEAF_STOPS),
        }
        shape
    }

    /// The locals of the caller that its line sees: what `findEnclosingCallable` gives in place of all of them.
    pub(crate) fn caller_locals(self, site: Site<'m>, caller: Id<FunctionInfo>) -> impl Iterator<Item = &'m FunctionInfoLocalTypes> {
        self.locals_visible_at(caller, site.line_in(site.symbol))
    }

    /// Whether a parameter of the function is the name or takes it out of what it is given (`{ park: go }`).
    pub(crate) fn param_binds(self, function: Id<FunctionInfo>, name: Text) -> bool {
        let text = self.run.texts.get(name);
        function.of(self.run.model()).params.of(self.run.model()).iter().any(|param| {
            let pattern = self.run.text(param.name);
            Text::from(param.name) == name || (pattern.starts_with(['{', '[']) && binds_name(pattern, text))
        })
    }
}

#[cfg(test)]
mod tests;
