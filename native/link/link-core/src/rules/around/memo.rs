//! What the questions of these rules have found out. Each field belongs to the function that is named: it alone writes it.

use crate::catalogs::class_catalog::parts::Declaration;
use link_api::{Cached, NumberMap, PerFile, Text};
use model::Language;
use std::cell::OnceCell;
use std::rc::Rc;

/// The lines of the methods that are one property (`accessorTwins`).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct AccessorLines {
    pub get: Option<u32>,
    pub set: Option<u32>,
    pub set_object: Option<u32>,
    pub lines: Vec<u32>,
}

#[derive(Default)]
pub(crate) struct Cache {
    /// `hasClassNamespaces`.
    pub(super) class_namespace_languages: OnceCell<Box<[Language]>>,
    /// `accessorTwins`, by the symbol.
    pub(super) accessor_twins: PerFile<NumberMap<Text, AccessorLines>>,
    /// `declarationsOf`: those of the type of the name, one of a file. Of a library's type there is none, and it is asked for
    /// at everything that builds one.
    pub(super) declarations_of: Cached<Text, Rc<[Declaration]>>,
}
