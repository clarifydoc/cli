use crate::{NumberMap, Run, Text};
use model::{ClassInfo, FileId, FunctionInfo, Id, ImportInfo, Str};

/// A fact of a record that only the whole project tells, by the place of the record in its file (`AnalysisPatch`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Patch {
    /// The names that an import really binds.
    Import { file: FileId, import: u32, specifiers: Vec<Text> },
    /// The class that a part written outside its body belongs to.
    Class { file: FileId, class: u32, name: Text, namespace: Text },
}

/// The patches of a run beside the records, which nobody can write. So a patched field is read through the run:
/// [`Run::class_name`], [`Run::class_namespace`], [`Run::specifiers`]. Only who looks for patches reads the records.
#[derive(Default)]
pub struct Patches {
    /// Not there without a patch, so that nobody looks a record up in a run that has none.
    specifiers: Option<NumberMap<Id<ImportInfo>, Box<[Text]>>>,
    classes: Option<NumberMap<Id<ClassInfo>, (Text, Text)>>,
}

impl Patches {
    /// Of two patches of one record the later one holds.
    pub fn new(run: &Run, patches: &[Patch]) -> Self {
        let mut found = Patches::default();
        for patch in patches {
            match patch {
                Patch::Import { file, import, specifiers } => {
                    let import = run.analysis(*file).imports.id(*import).expect("a patch names an import of its file");
                    found.specifiers.get_or_insert_default().insert(import, specifiers.as_slice().into());
                }
                Patch::Class { file, class, name, namespace } => {
                    let class = run.analysis(*file).classes.id(*class).expect("a patch names a class of its file");
                    found.classes.get_or_insert_default().insert(class, (*name, *namespace));
                }
            }
        }
        found
    }
}

/// The names that an import lists.
#[derive(Clone, Copy, Debug)]
pub struct Specifiers<'r> {
    read: &'r [Str],
    /// Instead of those.
    patched: Option<&'r [Text]>,
}

impl<'r> Specifiers<'r> {
    pub fn iter(self) -> impl DoubleEndedIterator<Item = Text> + Clone + 'r {
        let read = if self.patched.is_some() { &[] } else { self.read };
        read.iter().map(|name| Text::from(*name)).chain(self.patched.unwrap_or_default().iter().copied())
    }

    pub fn has(self, name: Text) -> bool {
        self.iter().any(|listed| listed == name)
    }

    pub fn first(self) -> Option<Text> {
        self.iter().next()
    }

    pub fn len(self) -> usize {
        self.patched.map_or(self.read.len(), <[Text]>::len)
    }

    pub fn is_empty(self) -> bool {
        self.len() == 0
    }
}

impl<'m> Run<'m> {
    /// Puts the patches of the run beside its records. A name that was read before would stay what it was in a table made
    /// from it, so that panics, unless there is nothing to put.
    pub fn patch(&self, patches: Patches) {
        let nothing = patches.classes.is_none() && patches.specifiers.is_none();
        assert!(self.patches.set(patches).is_ok() || nothing, "the patches come before anybody reads what they change");
    }

    fn patches(&self) -> &Patches {
        self.patches.get_or_init(Patches::default)
    }

    fn class_patch(&self, class: &ClassInfo) -> Option<&(Text, Text)> {
        self.patches().classes.as_ref()?.get(&Id::of_record(self.model(), class))
    }

    /// The name of a class of the model.
    pub fn class_name(&self, class: &ClassInfo) -> Text {
        self.class_patch(class).map_or(class.name.into(), |patched| patched.0)
    }

    pub fn class_namespace(&self, class: &ClassInfo) -> Option<Text> {
        self.class_patch(class).map(|patched| patched.1).or(class.namespace.map(Text::from))
    }

    /// The namespace that a class stands in: its own, else that of the code around it.
    pub fn namespace_around_class(&self, class: &ClassInfo) -> Option<Text> {
        self.class_namespace(class).or_else(|| class.scope_namespace(self.model()).map(Text::from))
    }

    /// The namespace that a function stands in: its own, else that of the code around it.
    pub fn namespace_around(&self, function: &FunctionInfo) -> Option<Text> {
        function.namespace(self.model()).or_else(|| function.scope_namespace(self.model())).map(Text::from)
    }

    /// The names that an import of the model lists.
    pub fn specifiers(&self, import: &ImportInfo) -> Specifiers<'_> {
        let patched = self.patches().specifiers.as_ref().and_then(|patches| patches.get(&Id::of_record(self.model(), import)));
        Specifiers { read: import.specifiers.of(self.model()), patched: patched.map(AsRef::as_ref) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{no_plugin_facts, RunFacts};
    use model::{FileAnalysis, Model};

    fn with_run(ask: impl FnOnce(&Run)) {
        let mut model = Model::default();
        let table = no_plugin_facts(&mut model);
        model.list_files(["club.cc"]);
        let file: FileAnalysis = model::read(
            &mut model,
            r#"{"filePath":"club.cc","language":"cpp","classes":[{"name":"Club"},{"name":"Away::Club","namespace":"cup"}],
                "imports":[{"source":"kit"},{"source":"club/v2","specifiers":["club","v2"]}]}"#,
        )
        .unwrap();
        let files = [file];
        ask(&Run::new(RunFacts::over(&model, &files, &table), &[]));
    }

    #[test]
    fn a_patched_field_is_read_through_the_run() {
        with_run(|run| {
            let file = run.files()[0].file_path;
            let (kit, away) = (run.texts.keep("kit"), run.texts.keep("cup::Away"));
            let club = run.texts.find("Club").unwrap();
            let patches = [Patch::Import { file, import: 1, specifiers: vec![club, kit] }, Patch::Class { file, class: 1, name: club, namespace: away }];
            run.patch(Patches::new(run, &patches));
            let names = |import: usize| run.specifiers(&run.imports_of(file)[import]);
            assert!(names(0).is_empty() && names(0).first().is_none());
            assert_eq!((names(1).iter().collect::<Vec<_>>(), names(1).len()), (vec![club, kit], 2));
            assert!(names(1).has(kit) && !names(1).has(run.texts.find("v2").unwrap()));
            let classes = run.files()[0].classes.of(run.model());
            assert_eq!([0, 1].map(|at| run.class_name(&classes[at])), [club, club]);
            assert_eq!([0, 1].map(|at| run.class_namespace(&classes[at])), [None, Some(away)]);
        });
    }

    #[test]
    fn a_run_without_patches_reads_the_records() {
        with_run(|run| {
            let file = &run.files()[0];
            let away = &file.classes.of(run.model())[1];
            assert_eq!(run.texts.get(run.class_name(away)), "Away::Club");
            assert_eq!(run.class_namespace(away).map(|name| run.texts.get(name)), Some("cup"));
            assert_eq!(run.specifiers(&run.imports_of(file.file_path)[1]).iter().map(|name| run.texts.get(name)).collect::<Vec<_>>(), ["club", "v2"]);
            run.patch(Patches::default());
        });
    }

    #[test]
    #[should_panic(expected = "the patches come before")]
    fn a_patch_after_the_first_reading_panics() {
        with_run(|run| {
            let file = &run.files()[0];
            run.class_name(&file.classes.of(run.model())[0]);
            let patch = Patch::Class { file: file.file_path, class: 0, name: Text::EMPTY, namespace: Text::EMPTY };
            run.patch(Patches::new(run, &[patch]));
        });
    }
}
