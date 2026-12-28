//! The imports that bind names at a line, where a function of the file may import something for itself.

use super::bindings::lists_original;
use crate::Cx;
use link_api::{Run, Text};
use model::{FileId, ImportInfo};
use std::cmp::Reverse;
use std::rc::Rc;

/// The imports that a line sees: all of a file, or those that hold for the line in their own order.
#[derive(Clone)]
pub(crate) struct Imports<'m> {
    of_file: &'m [ImportInfo],
    here: Option<Rc<[u32]>>,
}

impl<'m> From<&'m [ImportInfo]> for Imports<'m> {
    fn from(of_file: &'m [ImportInfo]) -> Self {
        Imports { of_file, here: None }
    }
}

impl<'m> Imports<'m> {
    pub(crate) fn len(&self) -> usize {
        self.here.as_ref().map_or(self.of_file.len(), |here| here.len())
    }

    pub(crate) fn iter(&self) -> impl Iterator<Item = &'m ImportInfo> + use<'_, 'm> {
        let of_file = self.of_file;
        let here = self.here.as_deref();
        (0..self.len()).map(move |at| &of_file[here.map_or(at, |here| here[at] as usize)])
    }

    /// Whether one of these imports lists the name. Who has rows of a line asks here and never the import itself: a function's
    /// own may list what it gives another name to (`from cup.match import Match as CupMatch`), and where another import of the
    /// file binds that name, this one does not.
    // port: src/core/import-scope.ts#scopedRows@87d00d4729c3
    pub(crate) fn lists(&self, run: &Run, import: &ImportInfo, name: Text) -> bool {
        run.specifiers(import).has(name) && !self.hides(run, import, name)
    }

    /// The names that one of these imports lists, without those that [`lists`](Self::lists) denies.
    pub(crate) fn names<'s, 'r>(&'s self, run: &'s Run<'r>, import: &'s ImportInfo) -> impl Iterator<Item = Text> + use<'s, 'r, 'm> {
        run.specifiers(import).iter().filter(move |name| !self.hides(run, import, *name))
    }

    fn hides(&self, run: &Run, import: &ImportInfo, name: Text) -> bool {
        let bound_beside = || self.of_file.iter().any(|other| run.specifiers(other).has(name) && !lists_original(run, other, name));
        self.here.is_some() && import.scope(run.model()).is_some() && lists_original(run, import, name) && bound_beside()
    }
}

impl<'m> Cx<'_, 'm> {
    /// The imports that bind names at the line: not those of a function that does not hold it, and the innermost function's
    /// first, since a lookup takes the first that binds the name. All of the file where no function imports for itself.
    // port: src/core/import-scope.ts#importsAtLine@e26ecf444c3e
    pub(crate) fn imports_at_line(self, file: FileId, line: Option<u32>) -> Imports<'m> {
        let of_file = self.run.imports_of(file);
        let line = line.filter(|line| *line > 0 && self.scoped_imports_of(file));
        let here = line.map(|line| self.caches.imports.at_line.get_or((file, line), || self.holding(of_file, line)));
        Imports { of_file, here }
    }

    /// The numbers of those imports.
    // port: src/core/import-scope.ts#holding@f1c7fd18977a
    fn holding(self, of_file: &[ImportInfo], line: u32) -> Rc<[u32]> {
        let model = self.run.model();
        let (mut held, mut whole) = (Vec::new(), Vec::new());
        for (at, import) in (0..).zip(of_file) {
            match import.scope(model).map(|scope| scope.of(model)) {
                Some(scope) if scope.line <= line && line <= scope.end_line => held.push((scope.end_line - scope.line, Reverse(at))),
                Some(_) => {}
                None => whole.push(at),
            }
        }
        held.sort_unstable();
        held.into_iter().map(|(_, Reverse(at))| at).chain(whole).collect()
    }
}
