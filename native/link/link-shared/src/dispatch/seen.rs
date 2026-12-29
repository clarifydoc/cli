use crate::FilePathMap;
use link_api::{once_or_try, Memo, NotAnswered, Run};
use model::{FileId, Language};
use std::cell::OnceCell;
use std::rc::Rc;

/// The files that the resolvers of the same languages see, and what is made of them once for all of these resolvers.
///
/// Which file an import names is a question about a list of files: a script sees another one in the project than in the
/// scripts and pages together. So what comes of it is kept here and never with the run.
pub struct SeenFiles<'r, 'm> {
    run: &'r Run<'m>,
    languages: &'static [Language],
    files: Vec<FileId>,
    paths: OnceCell<FilePathMap<'r, 'm>>,
    memo: Memo,
}

impl<'r, 'm> SeenFiles<'r, 'm> {
    pub fn new(run: &'r Run<'m>, languages: &'static [Language]) -> Self {
        let files = run.files().iter().filter(|file| languages.contains(&file.language)).map(|file| file.file_path);
        SeenFiles { run, languages, files: files.collect(), paths: OnceCell::new(), memo: Memo::default() }
    }

    /// In the order of the analyses.
    pub fn files(&self) -> &[FileId] {
        &self.files
    }

    /// Whether files of the language are among them.
    pub fn holds(&self, language: Language) -> bool {
        self.languages.contains(&language)
    }

    pub(super) fn paths(&self) -> Result<&FilePathMap<'r, 'm>, NotAnswered> {
        once_or_try(&self.paths, || FilePathMap::over(self.run, |file| self.holds(file.language)))
    }

    /// The value of the type `T` for these files, made when it is first asked for (`run.memo`, and what the TypeScript keeps
    /// in a `WeakMap` by the list of the analyses). `make` may ask for values of other types. An error is not kept.
    pub fn once<T: 'static, E>(&self, make: impl FnOnce() -> Result<T, E>) -> Result<Rc<T>, E> {
        self.memo.of_or_try(make)
    }
}
