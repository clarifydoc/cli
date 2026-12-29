use link_api::{NumberMap, Run, Text};
use link_core::{closest_by_dir, same_type_space};
use model::{ExportInfoKind, FileId};

/// What a [`TypeResolver`] knows, and what it answers.
#[derive(Clone, Copy, Debug)]
pub struct TypeOptions {
    /// Also the classes and interfaces that a file exports and no plugin has as classes.
    pub include_exports: bool,
    /// A name that the asking file defines is of that file. Without it such a name has no answer.
    pub allow_own_file: bool,
    /// The classes by the names that the linker gave them, not by those that they were read with.
    pub given_names: bool,
}

/// Which file defines a type, by its name alone.
pub struct TypeResolver<'r, 'm> {
    run: &'r Run<'m>,
    allow_own_file: bool,
    files: NumberMap<Text, Vec<FileId>>,
}

impl<'r, 'm> TypeResolver<'r, 'm> {
    // port: src/core/class-index.ts#createTypeResolver@4940f1255619
    pub fn new(run: &'r Run<'m>, options: TypeOptions) -> Self {
        let model = run.model();
        let mut files: NumberMap<Text, Vec<FileId>> = NumberMap::default();
        for file in run.files() {
            let mut define = |name: Text| {
                let of_name = files.entry(name).or_default();
                // The files come one after the other, so a file that is there already is the last one.
                if of_name.last() != Some(&file.file_path) {
                    of_name.push(file.file_path);
                }
            };
            for class in file.classes.of(model) {
                define(if options.given_names { run.class_name(class) } else { class.name.into() });
            }
            if options.include_exports {
                let types = file.exports.of(model).iter().filter(|export| matches!(export.kind, ExportInfoKind::Interface | ExportInfoKind::Class));
                types.for_each(|export| define(export.name.into()));
            }
        }
        TypeResolver { run, allow_own_file: options.allow_own_file, files }
    }

    /// The one file that defines the type for `from`: of its own language before another one of the family, then the one of
    /// its sub-project, or the nearest of those by folder, else the only one there is.
    pub fn file_of(&self, name: Text, from: FileId) -> Option<FileId> {
        let run = self.run;
        let mut files: Vec<FileId> = self.files.get(&name)?.iter().copied().filter(|file| same_type_space(run, from, *file)).collect();
        if files.contains(&from) {
            return self.allow_own_file.then_some(from);
        }
        let here = run.analysis(from);
        if files.iter().any(|file| run.language_of(*file) == here.language) {
            files.retain(|file| run.language_of(*file) == here.language);
        }
        let near: Vec<FileId> = files.iter().copied().filter(|file| run.analysis(*file).project_id == here.project_id).collect();
        if near.is_empty() {
            return link_shared::only(files);
        }
        closest_by_dir(&near, run.path(from), |file| run.path(*file)).copied()
    }
}
