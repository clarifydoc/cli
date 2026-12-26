//! A run of few small files, for the tests of the parts that only a whole [`Cx`] can be asked about.

use crate::{Caches, Cx, DeclaredLeaves, MapFamilies, Site, SymbolDef, SymbolIndex, Tables, TwinKeyed};
use link_api::{Hooks, NumberMap, Plugin, Run, RunFacts, Text};
use link_shared::FilePathMap;
use model::{CallInfo, FileAnalysis, FileId, Language, Model};

/// What a run is made of, as the facts are written.
#[derive(Default)]
pub(crate) struct Given<'a> {
    /// The files in their order, each with what stands in its functions, classes and imports.
    pub files: &'a [(&'a str, &'a str)],
    /// What the manifest of their language states beside the hooks it has.
    pub stated: &'a str,
}

/// Asks about the run. The tables hold what every declaration gives by itself: the functions, the methods and the classes
/// under their names. What a rule adds to them is of who asks.
pub(crate) fn with_run(given: Given, test: impl FnOnce(Cx)) {
    with_tables(given, |_, _| (), test);
}

pub(crate) fn with_tables(given: Given, add: impl FnOnce(&Run, &mut Tables), test: impl FnOnce(Cx)) {
    let mut model = Model::default();
    let mut table = link_api::no_plugin_facts(&mut model);
    let stated = if given.stated.is_empty() { String::new() } else { format!(",{}", given.stated) };
    table.manifests = model::read(&mut model, &format!(r#"{{"go":{{"has":{{}}{stated}}}}}"#)).unwrap();
    model.list_files(given.files.iter().map(|(path, _)| *path));
    let empty = [("functions", "[]"), ("classes", "[]"), ("imports", "[]"), ("exports", "[]")];
    let files: Vec<FileAnalysis> = given
        .files
        .iter()
        .map(|(path, holds)| {
            let rest: String =
                empty.iter().filter(|(field, _)| !holds.contains(&format!("\"{field}\":"))).map(|(field, none)| format!(",\"{field}\":{none}")).collect();
            model::read(&mut model, &format!(r#"{{"filePath":"{path}","language":"go",{holds}{rest}}}"#)).unwrap()
        })
        .collect();
    let run = Run::new(RunFacts { model: &model, files: &files, sub_projects: &[], table: &table }, &[Plugin { language: Language::Go, hooks: &Hooks::NONE }]);
    let paths = FilePathMap::new(&run).unwrap();
    let mut tables = declared(&run);
    add(&run, &mut tables);
    tables.declared_leaves = crate::declared_leaf_names(&run, &tables.symbols);
    let caches = Caches::new(&run);
    test(Cx { run: &run, paths: &paths, tables: &tables, caches: &caches });
}

/// Every function, class and method under its own name.
pub(crate) fn declared(run: &Run) -> Tables {
    let model = run.model();
    let mut tables = Tables {
        symbols: SymbolIndex { definitions: TwinKeyed::default(), details: Vec::new(), several: NumberMap::default(), nested_classes: NumberMap::default() },
        class_at: TwinKeyed::default(),
        class_files: Default::default(),
        declared_leaves: DeclaredLeaves { bits: Vec::new(), lowered: Default::default() },
        map_families: MapFamilies { holders: Vec::new(), families: Vec::new() },
    };
    for file in run.files() {
        for function in file.functions.of(model) {
            tables.symbols.definitions.set(file.file_path, function.name.into(), definition(function.name.into(), function.line));
        }
        for (class, id) in file.classes.of(model).iter().zip(file.classes.ids()) {
            tables.class_at.set(file.file_path, class.name.into(), id);
            for method in class.methods.of(model) {
                let name = run.texts.keep(&format!("{}.{}", run.text(class.name), run.text(method.name)));
                tables.symbols.definitions.set(file.file_path, name, definition(name, method.line));
            }
        }
    }
    tables
}

pub(crate) fn definition(name: Text, line: u32) -> SymbolDef {
    SymbolDef { name, line, flags: 0 }
}

impl<'m> Cx<'_, 'm> {
    pub(crate) fn file_of(self, path: &str) -> FileId {
        self.run.file(path).expect("a file of the test")
    }

    pub(crate) fn name(self, name: &str) -> Text {
        self.run.texts.keep(name)
    }

    /// The call of the test's files that stands on the line, as its caller asks.
    pub(crate) fn site(self, path: &str, caller: &str, line: u32) -> Site<'m> {
        let (file, model) = (self.file_of(path), self.run.model());
        let analysis = self.run.analysis(file);
        let of = |functions: model::List<model::FunctionInfo>| functions.of(model).iter().flat_map(|function| function.calls.of(model));
        let calls = of(analysis.functions).chain(analysis.classes.of(model).iter().flat_map(|class| of(class.methods)));
        let on_line: Vec<&CallInfo> = calls.filter(|call| call.line == line).collect();
        let [call] = on_line[..] else { panic!("one call on line {line}, not {}", on_line.len()) };
        Site::new(file, self.name(caller), call, false)
    }
}
