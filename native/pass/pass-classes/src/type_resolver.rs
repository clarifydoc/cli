use link_api::{NumberMap, Run, Text};
use link_core::{closest_by_dir, same_type_space};
use model::{ExportInfoKind, FileId};

/// What a [`TypeResolver`] knows of the definitions, and what it says of a name that the asking file defines itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Defines {
    /// The classes by the names that they were read with. A name of the asking file is of that file.
    Read,
    /// The classes by the names that the linker gave them, with the classes and interfaces that a file exports and no plugin
    /// has as classes. A name of the asking file has no answer: what refers to its own file depends on nothing.
    Known,
}

/// Which file defines a type, by its name alone.
pub struct TypeResolver<'r, 'm> {
    run: &'r Run<'m>,
    defines: Defines,
    files: NumberMap<Text, Vec<FileId>>,
}

impl<'r, 'm> TypeResolver<'r, 'm> {
    // port: src/core/class-index.ts#createTypeResolver@4940f1255619
    pub fn new(run: &'r Run<'m>, defines: Defines) -> Self {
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
                define(if defines == Defines::Read { class.name.into() } else { run.class_name(class) });
            }
            if defines == Defines::Known {
                let types = file.exports.of(model).iter().filter(|export| matches!(export.kind, ExportInfoKind::Interface | ExportInfoKind::Class));
                types.for_each(|export| define(export.name.into()));
            }
        }
        TypeResolver { run, defines, files }
    }

    /// The one file that defines the type for `from`: of its own language before another one of the family, then the one of
    /// its sub-project, or the nearest of those by folder, else the only one there is.
    pub fn file_of(&self, name: Text, from: FileId) -> Option<FileId> {
        let run = self.run;
        let mut files: Vec<FileId> = self.files.get(&name)?.iter().copied().filter(|file| same_type_space(run, from, *file)).collect();
        if files.contains(&from) {
            return (self.defines == Defines::Read).then_some(from);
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
