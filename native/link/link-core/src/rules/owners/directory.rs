//! What a file shares with the others of its directory, or of its package, without an import that says so.

use crate::basics::packages::same_directory_package;
use crate::imports::Defined;
use crate::{Cx, Res};
use link_api::{NumberMap, Text};
use link_shared::{dir_with_slash, extension_family};
use model::{says, FileId};
use std::borrow::Cow;

impl<'r> Cx<'r, '_> {
    /// The function or the class at the top of the one other file of the directory that declares the name, and never of a test
    /// for production code. None where two files declare it.
    // port: src/core/symbol-linker.ts#directoryFunction@3cd1252a7899
    pub(crate) fn directory_function(self, file: FileId, name: Text) -> Res<Option<Defined>> {
        self.caches.rules.owners.directory_functions.get_or_try((file, name), || self.directory_function_uncached(file, name))
    }

    /// Whether what the directory declares under the name is a function and no class.
    // port: src/core/symbol-linker.ts#ownDirectoryFunction@c9e253e640b1
    pub(crate) fn own_directory_function(self, file: FileId, name: Text) -> Res<bool> {
        let found = self.directory_function(file, name)?;
        Ok(found.is_some_and(|found| self.functions_named(found.file, found.def.name).len() > 0))
    }

    // port: src/core/symbol-linker.ts#directoryFunctionUncached@c4dfde0851ae
    fn directory_function_uncached(self, file: FileId, name: Text) -> Res<Option<Defined>> {
        let (run, model) = (self.run, self.run.model());
        let analysis = run.analysis(file);
        // A class that a function of the file declares is what the name means there.
        if analysis.local_types(model).unwrap_or_default().of(model).iter().any(|own| Text::from(*own) == name) {
            return Ok(None);
        }
        let package = |file: FileId| run.analysis(file).package_name(model).filter(|package| says(Some(*package)));
        let family = |file: FileId| extension_family(run.path(file), run);
        let (own_package, own_family, for_test) = (package(file), family(file), self.is_test_file(file));
        let mut found = None;
        for &other in self.files_in_scope_beside(file).iter() {
            if other == file || family(other) != own_family || (!for_test && self.is_test_file(other)) || !same_directory_package(run, file, other) {
                continue;
            }
            // A file of another package shares no scope with this one, whatever the directory.
            if own_package.zip(package(other)).is_some_and(|(own, other)| own != other) {
                continue;
            }
            let Some(&def) = self.symbol_in(other, name)? else { continue };
            if run.texts.get(def.name).contains('.') {
                continue;
            }
            // A private class of the file is out of reach; a function of its name beside it is not.
            if self.private_class_in(other, name) && self.class_parts_named(other).of(name).any(|class| class.of(model).line == def.line) {
                continue;
            }
            if found.is_some() {
                return Ok(None);
            }
            found = Some(Defined::of(other, def));
        }
        Ok(found)
    }

    /// The files of the directory. Where the package is the scope, those of the package in other directories of the sub-project
    /// come behind them.
    fn files_in_scope_beside(self, file: FileId) -> Cow<'r, [FileId]> {
        let run = self.run;
        let directories = self.files_by_directory();
        let directory = run.texts.find(dir_with_slash(run.path(file)));
        let beside = directory.and_then(|directory| directories.get(directory)).map_or(&[][..], Vec::as_slice);
        let by_package = run.states(run.language_of(file), |stated| stated.package_scope);
        if !by_package || !says(run.analysis(file).package_name(run.model())) {
            return Cow::Borrowed(beside);
        }
        let mut files = beside.to_vec();
        for other in self.same_package_files(file) {
            if !beside.contains(&other) {
                files.push(other);
            }
        }
        Cow::Owned(files)
    }

    /// The other files of the sub-project that state the package of this one.
    // port: src/core/symbol-linker.ts#samePackageFiles@b7faf5e07310
    fn same_package_files(self, file: FileId) -> impl Iterator<Item = FileId> + 'r {
        let run = self.run;
        let key = |file: FileId| {
            let analysis = run.analysis(file);
            let package = analysis.package_name(run.model()).map_or(Text::EMPTY, Text::from);
            (Text::from(analysis.project_id), analysis.language, package)
        };
        let by_package = self.caches.rules.owners.same_package.get_or_init(|| {
            let mut files: NumberMap<_, Vec<FileId>> = NumberMap::default();
            run.files().iter().for_each(|one| files.entry(key(one.file_path)).or_default().push(one.file_path));
            files
        });
        let files = by_package.get(&key(file)).map_or(&[][..], Vec::as_slice);
        files.iter().copied().filter(move |other| *other != file)
    }

    /// Whether both files lie in one directory. Of a file without one it compares the name without its last character.
    // port: src/core/symbol-linker.ts#sameDirectory@1ba304c59af8
    pub(crate) fn same_directory(self, a: FileId, b: FileId) -> Res<bool> {
        let [a, b] = [a, b].map(|file| directory_of(self.run.path(file)));
        Ok(a == b)
    }
}

fn directory_of(path: &str) -> &str {
    let last = || path.char_indices().next_back().map_or(0, |(at, _)| at);
    &path[..path.rfind('/').unwrap_or_else(last)]
}
