use super::twin_classes::class_key;
use super::Twins;
use crate::{SymbolIndex, TwinKeyed};
use link_api::{NumberTable, Run, Text};
use model::{ClassInfo, FileAnalysis, FileId, Id, Language};

/// `classFiles`: the files that declare a class of the name, up to 32, in the order of the files.
#[derive(Default)]
pub struct ClassFiles(pub(crate) NumberTable<Text, Vec<FileId>>);

impl ClassFiles {
    pub fn of(&self, name: Text) -> &[FileId] {
        self.0.get(name).map_or(&[], Vec::as_slice)
    }
}

/// `typeDecls` and `sharedSymbols`, which the catalogs of the whole project are built from: the classes of the files that
/// declare types, and the names of the index without those of a file that keeps its own to itself.
// port: src/core/symbol-linker.ts#sharedCatalogInputs@02fdc7fa5f65
pub fn shared_catalog_inputs<'r, 'm>(
    run: &'r Run<'m>,
    symbols: &'r SymbolIndex,
) -> (impl Iterator<Item = (FileId, Text)> + use<'r, 'm>, impl Iterator<Item = (FileId, Text)> + use<'r, 'm>) {
    let classes = |file: &'m FileAnalysis| file.classes.of(run.model()).iter().map(|class| (file.file_path, run.class_name(class)));
    let names = symbols.definitions.own.rows().iter().map(|(key, _)| *key);
    (type_decls(run).flat_map(classes), names.filter(|(file, _)| is_shared(run, run.analysis(*file))))
}

/// The files that declare types for the whole project.
pub(crate) fn type_decls<'r, 'm>(run: &'r Run<'m>) -> impl Iterator<Item = &'m FileAnalysis> + use<'r, 'm> {
    run.files().iter().filter(|file| declares_types(run, file))
}

/// Whether another file can mean what the file declares.
pub(crate) fn is_shared(run: &Run, file: &FileAnalysis) -> bool {
    file.local_definitions(run.model()).is_none()
}

/// Whether the classes of the file are types of the project (`typeDecls`). A design file names the class its code unit declares,
/// and the classes of a schema are data that no call constructs.
pub(crate) fn declares_types(run: &Run, file: &FileAnalysis) -> bool {
    !is_design_format(run, file.language) && !declares_schema_types(run, file.language) && is_shared(run, file)
}

// port: src/core/symbol-linker.ts#isDesignFormat@a5089652f756
fn is_design_format(run: &Run, language: Language) -> bool {
    run.states(language, |stated| stated.design_format)
}

/// Whether the classes of a file are the schemas of an interface or of a store and no types that code constructs.
// port: src/core/plugin-facts.ts#declaresSchemaTypes@1900e6bf4d98
pub(super) fn declares_schema_types(run: &Run, language: Language) -> bool {
    run.states(language, |stated| stated.api_contract) || run.states(language, |stated| stated.schema_format)
}

/// The class that a file means by a name: of several the last one, and of one that a function holds and one that none does
/// the latter. Each of several has its own key beside that.
// port: src/core/symbol-linker.ts#buildClassAt@a8715732f1c7
pub fn build_class_at(run: &Run, twins: &[Twins]) -> TwinKeyed<Id<ClassInfo>> {
    let mut at = TwinKeyed::default();
    for (analysis, twins) in run.files().iter().zip(twins) {
        let (file, classes) = (analysis.file_path, analysis.classes);
        for place in twins.classes_by_name(run) {
            let class = classes.id(*place).expect("a class of the file");
            at.own.set((file, run.class_name(class.of(run.model()))), class);
        }
        for (id, class) in classes.ids().zip(classes.of(run.model())).filter(|(_, class)| twins.has(run.class_name(class))) {
            at.twin.set((file, class_key(run, class)), id);
        }
    }
    at
}

/// More files than this declare no class that a name could still tell apart (`CLASS_FILES_CAP`).
pub(crate) const MOST_FILES: usize = 32;

// port: src/core/written-supertypes.ts#filesByClassName@2e786a422bdb
pub fn files_by_class_name(type_decls: impl Iterator<Item = (FileId, Text)>) -> ClassFiles {
    let mut found = ClassFiles::default();
    for (file, name) in type_decls {
        match found.0.get_mut(name) {
            None => found.0.set(name, vec![file]),
            Some(files) if files.len() < MOST_FILES && files.last() != Some(&file) => files.push(file),
            Some(_) => {}
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_facts, NO_FACTS};
    use crate::SymbolDef;

    fn classes(names: &[&str]) -> String {
        names.iter().enumerate().map(|(n, name)| format!(r#"{{"name":"{name}","line":{}}}"#, n + 1)).collect::<Vec<_>>().join(",")
    }

    fn file(path: &str, language: &str, names: &[&str]) -> String {
        format!(r#"{{"filePath":"{path}","language":"{language}","classes":[{}]}}"#, classes(names))
    }

    fn named<'a>(run: &'a Run, rows: impl Iterator<Item = (FileId, Text)>) -> Vec<(&'a str, String)> {
        rows.map(|(file, name)| (run.path(file), run.texts.get(name).to_string())).collect()
    }

    #[test]
    fn a_catalog_leaves_out_what_no_other_file_means() {
        let facts = [r#"{"dfm":{"has":{},"designFormat":true},"graphql":{"has":{},"apiContract":true},"prisma":{"has":{},"schemaFormat":true}}"#, "{}"];
        let own = file("notes", "go", &["Draft"]).replace(r#""language""#, r#""localDefinitions":true,"language""#);
        let files =
            [file("form", "dfm", &["Form"]), own, file("api", "graphql", &["Reply"]), file("table", "prisma", &["Row"]), file("club", "go", &["Club", "Kit"])];
        with_facts(&format!("[{}]", files.join(",")), facts, |run| {
            let mut symbols = SymbolIndex::default();
            for (place, name) in [(0, "Form"), (1, "Draft"), (3, "Row"), (4, "Club"), (4, "Kit")] {
                let name = run.texts.keep(name);
                symbols.declare(run.files()[place].file_path, name, SymbolDef { name, line: 1, flags: 0 });
            }
            let (type_decls, shared_symbols) = shared_catalog_inputs(run, &symbols);
            assert_eq!(named(run, type_decls), [("club", "Club".to_string()), ("club", "Kit".to_string())]);
            assert_eq!(
                named(run, shared_symbols),
                [("form", "Form"), ("table", "Row"), ("club", "Club"), ("club", "Kit")].map(|(file, name)| (file, name.to_string()))
            );
        });
    }

    #[test]
    fn a_name_means_the_last_class_and_a_twin_has_its_own_key() {
        let files = format!("[{},{}]", file("club", "go", &["Club", "Kit", "Club"]), file("cup", "go", &["Kit"]));
        with_facts(&files, NO_FACTS, |run| {
            let table = build_class_at(run, &Twins::of_files(run));
            let place = |file: usize, key: &str| {
                let found = table.get(run.files()[file].file_path, run.texts.keep(key))?;
                run.files().iter().position(|one| one.classes.ids().any(|id| id == *found)).map(|at| (at, found.of(run.model()).line))
            };
            assert_eq!([place(0, "Club"), place(0, "Kit"), place(1, "Kit"), place(1, "Club")], [Some((0, 3)), Some((0, 2)), Some((1, 1)), None]);
            assert_eq!([place(0, "Club@L1"), place(0, "Club@L3"), place(0, "Kit@L2")], [Some((0, 1)), Some((0, 3)), None]);
            let order: Vec<_> = table.own.rows().iter().map(|(key, _)| *key).collect();
            assert_eq!(named(run, order.into_iter()), [("club", "Club"), ("club", "Kit"), ("cup", "Kit")].map(|(file, name)| (file, name.to_string())));
        });
    }

    #[test]
    fn a_class_of_a_function_gives_way_to_one_at_the_top() {
        let rows = r#"{"name":"Club","line":20,"endLine":30},{"name":"Club","line":2,"endLine":8}"#;
        let files = format!(r#"[{{"filePath":"club","language":"go","functions":[{{"name":"open","line":1,"endLine":9}}],"classes":[{rows}]}}]"#);
        with_facts(&files, NO_FACTS, |run| {
            let table = build_class_at(run, &Twins::of_files(run));
            let line = |key: &str| table.get(run.files()[0].file_path, run.texts.keep(key)).map(|class| class.of(run.model()).line);
            assert_eq!([line("Club"), line("Club@L2")], [Some(20), Some(2)]);
        });
    }

    #[test]
    fn a_name_has_its_first_files_each_once() {
        let mut files = vec![file("a", "go", &["Kit", "Club", "Kit"])];
        files.extend((0..40).map(|n| file(&format!("f{n}"), "go", &["Club"])));
        with_facts(&format!("[{}]", files.join(",")), NO_FACTS, |run| {
            let table = files_by_class_name(shared_catalog_inputs(run, &SymbolIndex::default()).0);
            let paths = |name: &str| table.of(run.texts.keep(name)).iter().map(|file| run.path(*file)).collect::<Vec<_>>();
            assert_eq!(paths("Kit"), ["a"]);
            assert_eq!((paths("Club").len(), paths("Club")[0], paths("Club")[31]), (32, "a", "f30"));
            assert!(paths("Badge").is_empty());
            assert_eq!(table.0.rows().iter().map(|(name, _)| run.texts.get(*name)).collect::<Vec<_>>(), ["Kit", "Club"]);
        });
    }
}
