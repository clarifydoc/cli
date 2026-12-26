//! Which function a line stands in, and what is declared inside a function.

mod block_locals;
mod callable_nesting;
mod nested;

pub(crate) use callable_nesting::NestedScopes;

use crate::{Cx, Res, Site};
use link_api::{NumberMap, Run, Text};
use model::{FileId, FunctionInfo, FunctionInfoLocalTypes, Id};
use std::cell::{OnceCell, RefCell};

/// The rows of a `Map<string, T[]>` of one file: by the number of the key, those of one key in the order they came.
pub(crate) struct Groups<T>(Box<[(Text, T)]>);

impl<T: Copy> Groups<T> {
    pub(crate) fn new(mut rows: Vec<(Text, T)>) -> Self {
        rows.sort_by_key(|(key, _)| key.index());
        Groups(rows.into())
    }

    pub(crate) fn of(&self, key: Text) -> impl DoubleEndedIterator<Item = T> + ExactSizeIterator + '_ {
        let from = self.0.partition_point(|(own, _)| own.index() < key.index());
        let to = from + self.0[from..].partition_point(|(own, _)| *own == key);
        self.0[from..to].iter().map(|(_, value)| *value)
    }
}

/// The function inside a function that a bare call means.
#[derive(Clone, Copy, Debug)]
pub struct Nested {
    pub function: Id<FunctionInfo>,
    /// The plugin read the scopes itself.
    pub stated: bool,
}

pub(crate) struct Cache {
    files: Box<[FileCache]>,
    /// `memos.classOwners`: whether a class of the name has an owner that is a function.
    pub(crate) class_owners: RefCell<NumberMap<(FileId, Text), bool>>,
    /// `memos.scopedSpans`.
    pub(crate) scoped_spans: RefCell<NumberMap<Id<FunctionInfo>, bool>>,
}

/// The class, the name and the function.
type Method = (Text, Text, Id<FunctionInfo>);

#[derive(Default)]
struct FileCache {
    functions_by_name: OnceCell<Groups<Id<FunctionInfo>>>,
    /// By class and name, the first method of a name.
    class_methods: OnceCell<Box<[Method]>>,
    /// `memos.nestedScopes`, and the nesting of the files that have no nested scope: who asks for the classes that a function
    /// declares reads it too.
    nesting: OnceCell<NestedScopes>,
}

impl Cache {
    pub(crate) fn new(run: &Run) -> Self {
        Cache { files: run.files().iter().map(|_| FileCache::default()).collect(), class_owners: RefCell::default(), scoped_spans: RefCell::default() }
    }
}

impl<'r, 'm> Cx<'r, 'm> {
    /// The functions of a name in the order of the file.
    // port: src/core/symbol-linker.ts#functionsNamed@fb1b48f7c2ca
    pub(crate) fn functions_named(self, file: FileId, name: Text) -> impl DoubleEndedIterator<Item = Id<FunctionInfo>> + ExactSizeIterator + 'r {
        let rows = || {
            let functions = self.run.analysis(file).functions;
            functions.ids().map(|id| (id.of(self.run.model()).name.into(), id)).collect()
        };
        self.caches.scopes.files[file.index()].functions_by_name.get_or_init(|| Groups::new(rows())).of(name)
    }

    /// The first method of the name that a class of the name writes. A later class of the name adds only names the earlier
    /// ones lack.
    // port: src/core/symbol-linker.ts#classMethodsNamed@db794c7e995d
    pub(crate) fn class_method_named(self, file: FileId, class: Text, name: Text) -> Option<Id<FunctionInfo>> {
        let model = self.run.model();
        let methods = self.caches.scopes.files[file.index()].class_methods.get_or_init(|| {
            let classes = self.run.analysis(file).classes.of(model);
            let of_class = |class: &'m model::ClassInfo| class.methods.ids().map(|id| (class.name.into(), id.of(model).name.into(), id));
            let mut methods: Vec<Method> = classes.iter().flat_map(of_class).collect();
            methods.sort_by_key(key_of);
            methods.dedup_by_key(|method| key_of(method));
            methods.into()
        });
        let at = methods.binary_search_by_key(&(class.index(), name.index()), key_of).ok()?;
        Some(methods[at].2)
    }

    /// The function of the caller. Of several that bear its name it is the one whose span holds the call; that choice is not
    /// ported.
    // port: src/core/symbol-linker.ts#overloadHolding@272c44596bc2
    pub(crate) fn overload_holding(self, site: Site<'m>, symbol: Text) -> Res<Option<Id<FunctionInfo>>> {
        let line = site.line_in(symbol);
        let mut named = self.functions_named(site.file, symbol);
        if let Some(first) = named.next() {
            never!(named.len() > 0 && line.is_some(), 16140);
            return Ok(Some(first));
        }
        let method = self.cut_name(symbol).and_then(|(class, name)| self.class_method_named(site.file, class, name));
        if let (Some(method), Some(line)) = (method, line) {
            let method = method.of(self.run.model());
            never!(line < method.line || line > method.end_line, 16152);
        }
        Ok(method)
    }

    /// The function of the caller. Where [`Cx::has_block_locals`] is true of it, only the locals count that its line sees:
    /// [`Cx::locals_visible_at`] with [`Site::line_in`].
    // port: src/core/symbol-linker.ts#findEnclosingCallable@ee6da67822ab
    pub(crate) fn find_enclosing_callable(self, site: Site<'m>, symbol: Text) -> Res<Option<Id<FunctionInfo>>> {
        self.overload_holding(site, symbol)
    }

    /// The function the call stands in. That one of several bears the caller's name and does not hold the call is a stop.
    // port: src/core/symbol-linker.ts#callableHolding@743dc8f4fbd9
    pub(crate) fn callable_holding(self, site: Site<'m>) -> Res<Option<Id<FunctionInfo>>> {
        never!(self.functions_named(site.file, site.symbol).len() > 1, 16049);
        self.find_enclosing_callable(site, site.symbol)
    }

    /// The locals of the function that a line of it sees, in their order; without a line all of them.
    // port: src/core/symbol-linker.ts#localsVisibleAt@b99c1ff3eb43
    pub(crate) fn locals_visible_at(self, function: Id<FunctionInfo>, line: Option<u32>) -> impl Iterator<Item = &'m FunctionInfoLocalTypes> {
        block_locals::visible_locals(self.run.model(), function, line.filter(|_| self.has_block_locals(function)))
    }

    /// Whether a local of the function states the block it is declared in. Where it does, only the locals that a line sees
    /// count (`localsVisibleAt`).
    // port: src/core/symbol-linker.ts#hasBlockLocals@d2b8c789b66b
    pub(crate) fn has_block_locals(self, function: Id<FunctionInfo>) -> bool {
        let of = function.of(self.run.model());
        if of.local_types.is_none() {
            return false;
        }
        *self.caches.scopes.scoped_spans.borrow_mut().entry(function).or_insert_with(|| block_locals::states_blocks(self.run.model(), of))
    }
}

fn key_of((class, name, _): &Method) -> (usize, usize) {
    (class.index(), name.index())
}

#[cfg(test)]
mod tests;
