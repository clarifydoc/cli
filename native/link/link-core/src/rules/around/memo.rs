//! What the questions of these rules have found out. Each field belongs to the function that is named: it alone writes it.

use crate::catalogs::class_catalog::parts::Declaration;
use crate::groups::Groups;
use crate::SymbolDef;
use link_api::{Cached, NumberMap, PerFile, Run, Text};
use model::{FileId, FunctionInfo, Id, Language};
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

pub(crate) struct Cache {
    /// `hasClassNamespaces`.
    pub(super) class_namespace_languages: OnceCell<Box<[Language]>>,
    /// `accessorTwins`, by the symbol.
    pub(super) accessor_twins: PerFile<NumberMap<Text, AccessorLines>>,
    /// `methodOverloads`, by the symbol.
    pub(super) method_overloads: PerFile<Groups<Id<FunctionInfo>>>,
    /// `fileNamedAfter`, by the class and the file.
    pub(super) named_after: Cached<(Text, FileId), bool>,
    /// `getLanguageForFile`.
    pub(super) named_languages: PerFile<Option<Language>>,
    /// `overloadsTakingCount`, by the file that declares them, their name and the count: what those say together that take as
    /// many.
    pub(super) taking_count: Cached<(FileId, Text, u32), Option<SymbolDef>>,
    /// `declarationsOf`: those of the type of the name, one of a file. Of a library's type there is none, and it is asked for
    /// at everything that builds one.
    pub(super) declarations_of: Cached<Text, Rc<[Declaration]>>,
}

impl Cache {
    pub(crate) fn new(run: &Run) -> Self {
        let files = run.files().len();
        Cache {
            class_namespace_languages: OnceCell::default(),
            accessor_twins: PerFile::new(files),
            method_overloads: PerFile::new(files),
            named_after: Cached::default(),
            named_languages: PerFile::new(files),
            taking_count: Cached::default(),
            declarations_of: Cached::default(),
        }
    }
}
