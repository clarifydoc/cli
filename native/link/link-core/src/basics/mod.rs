//! What the rules of more than one part ask, and what ends in no other rule: the caller and its names, the packages, the
//! members of a type, how a call fits a function. It is all ported, so nothing here waits for a part.

pub(crate) mod callers;
pub(crate) mod fit;
pub(crate) mod links;
pub(crate) mod names;
pub(crate) mod packages;
pub(crate) mod types;

use crate::name_set::NameSet;
use link_api::{Cached, NumberMap, Text};
use lookup::LookupSet;
use model::{FileId, Language};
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
}
