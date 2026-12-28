//! What the questions of these rules have found out. Each field belongs to the function that is named: it alone writes it.

use super::holder::{Handed, PassedCall};
use crate::catalogs::class_catalog::parts::Declaration;
use crate::groups::Groups;
use crate::name_set::NameSet;
use crate::scopes::HandedReach;
use link_api::{Cached, NumberMap, NumberSet, PerFile, Text};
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

/// A module as its files state it: the language, the sub-project, and the package.
pub(super) type Module = (Language, Text, Text);

#[derive(Default)]
pub(crate) struct Cache {
    /// `hasClassNamespaces`.
    pub(super) class_namespace_languages: OnceCell<Box<[Language]>>,
    /// `accessorTwins`, by the symbol.
    pub(super) accessor_twins: PerFile<NumberMap<Text, AccessorLines>>,
    /// `declarationsOf`: those of the type of the name, one of a file. Of a library's type there is none, and it is asked for
    /// at everything that builds one.
    pub(super) declarations_of: Cached<Text, Rc<[Declaration]>>,
    /// `memos.handedOnBy`.
    pub(super) handed_on_by: Cached<Handed, Rc<HandedReach>>,
    /// `memos.passedCalls`.
    pub(super) passed_calls: PerFile<Groups<PassedCall>>,
    /// `ctx.renamingMacroNames`.
    pub(super) renaming_macros: OnceCell<NameSet>,
    /// `methodNamesOf`.
    pub(super) method_names: PerFile<NameSet>,
    /// `moduleImportedBeside`: what the files of a module import.
    pub(super) imported_modules: OnceCell<NumberSet<(Module, Text)>>,
}
