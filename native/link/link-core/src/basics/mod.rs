//! What the rules of more than one part ask, and what ends in no other rule: the caller and its names, the packages, the
//! members of a type, the steps of a receiver, which overloads a call fits, which file a name alone may reach. It is all
//! ported, so nothing here waits for a part.

pub(crate) mod arg_fit;
pub(crate) mod callers;
pub(crate) mod cut_text;
pub(crate) mod filled;
pub(crate) mod fit;
pub(crate) mod limits;
pub(crate) mod links;
pub(crate) mod names;
pub(crate) mod overloads;
pub(crate) mod packages;
pub(crate) mod receiver;
pub(crate) mod targets;
pub(crate) mod type_hierarchy;
pub(crate) mod types;

use crate::groups::Groups;
use crate::name_set::NameSet;
use crate::SymbolDef;
use link_api::{Cached, NumberMap, PerFile, Text};
use lookup::LookupSet;
use model::{FileId, FunctionInfo, Id, Language};
use std::cell::OnceCell;

/// Files by a key, in the order of the run.
type FilesBy<K> = NumberMap<K, Vec<FileId>>;

/// What the questions of this part have found out.
#[derive(Default)]
pub(crate) struct Cache {
    /// `ctx.filesBySymbol`.
    files_by_symbol: OnceCell<FilesBy<Text>>,
    /// `ctx.packageNames`.
    package_names: OnceCell<NameSet>,
    /// `memos.bindingFilesByDir`: by the language and the folder.
    binding_files: OnceCell<FilesBy<(Language, Text)>>,
    /// `ctx.functionNamespaceLanguages`.
    function_namespaces: Cached<Language, bool>,
    /// `ctx.implementerNames`: an interface and a class that implements it, both by name.
    implementer_names: OnceCell<LookupSet<(Text, Text)>>,
    /// `ctx.aliasNames`.
    alias_names: OnceCell<NameSet>,
    /// `methodOverloads`, by the symbol.
    method_overloads: PerFile<Groups<Id<FunctionInfo>>>,
    /// `overloadsTakingCount`, by the file that declares them, their name and the count: what those say together that take as
    /// many.
    taking_count: Cached<(FileId, Text, u32), Option<SymbolDef>>,
    /// `getLanguageForFile`.
    named_languages: PerFile<Option<Language>>,
    /// `fileNamedAfter`, by the class and the file.
    named_after: Cached<(Text, FileId), bool>,
}
