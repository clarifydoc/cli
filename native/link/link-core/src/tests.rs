//! A run of few small files, for the tests, and the facts such a file holds. The JSON need not have every field: an absent
//! list, text or option is an empty one.

use crate::tables::{build_symbol_index, Building, Missed, Rest, Twins};
use crate::{Caches, Cx, Link, Res, Site, Stop, SymbolDef, SymbolIndex, Tables, Told, TypeRef};
use link_api::{CallHooks, Hooks, ImportedFile, NotAnswered, PerFile, Plugin, Run, RunFacts, Text};
use model::{CallInfo, FileAnalysis, FileId, FunctionInfo, Id, Language, List, Model, SubProject};
use std::borrow::Borrow;

/// What the manifests of the languages state and what the loaded plugins add, where no language states anything.
pub(crate) const NO_FACTS: [&str; 2] = ["{}", "{}"];

/// Asks about a run without its tables. `files` is the list of analyses and `facts` is as [`NO_FACTS`].
pub(crate) fn with_facts<T>(files: &str, facts: [&str; 2], ask: impl FnOnce(&Run) -> T) -> T {
    with_hooks(files, ["", "[]"], facts, &Hooks::NONE, ask)
}

pub(crate) fn with_hooks<T>(files: &str, [shared, sub_projects]: [&str; 2], facts: [&str; 2], hooks: &'static Hooks, ask: impl FnOnce(&Run) -> T) -> T {
    let mut model = Model::default();
    let mut table = link_api::shared_plugin_facts(&mut model, shared);
    table.manifests = model::read(&mut model, facts[0]).unwrap();
    table.loaded = model::read(&mut model, facts[1]).unwrap();
    model.list_files(files.split(r#""filePath":""#).skip(1).map(|rest| rest.split('"').next().unwrap()));
    let files: List<FileAnalysis> = model::read(&mut model, files).unwrap();
    let files = files.of(&model).to_vec();
    let sub_projects: List<SubProject> = model::read(&mut model, sub_projects).unwrap();
    let plugins: Vec<Plugin> = Language::ALL.iter().map(|language| Plugin { language: *language, hooks }).collect();
    ask(&Run::new(RunFacts { sub_projects: sub_projects.of(&model), ..RunFacts::over(&model, &files, &table) }, &plugins))
}

/// A run in one language.
pub(crate) struct Given<'a> {
    pub language: &'a str,
    pub hooks: &'static Hooks,
    /// What the manifest of the language states; `has` names the hooks.
    pub stated: &'a str,
    /// What its loaded plugin adds; `hasLoaded` names the hooks of its extraction.
    pub loaded: &'a str,
    /// The files in their order, each with the fields it holds.
    pub files: &'a [(&'a str, &'a str)],
    /// The list of the sub-projects.
    pub sub_projects: &'a str,
}

impl Default for Given<'_> {
    fn default() -> Self {
        Given { language: "go", hooks: &Hooks::NONE, stated: "", loaded: "", files: &[], sub_projects: "[]" }
    }
}

impl<'a> Given<'a> {
    /// Files of a language with these functions, whose manifest states this.
    pub(crate) fn of(hooks: &'static Hooks, stated: &'a str, files: &'a [(&'a str, &'a str)]) -> Self {
        Given { language: "typescript", hooks, stated, files, ..Given::default() }
    }
}

/// An import names the file of its path, in a language that states [`BY_PATH`].
pub(crate) const PATH_HOOKS: Hooks =
    Hooks { imported_file: Some(|_, source, cx| cx.file(source).map_or(ImportedFile::Unknown, ImportedFile::At)), ..Hooks::NONE };

pub(crate) const BY_PATH: &str = r#""has":{"importedFile":true}"#;

/// Two types are the same where they are written the same.
pub(crate) const TYPE_KEYS: CallHooks = CallHooks { overload_type_key: Some(|written| written.into()), ..CallHooks::NONE };

/// A file sees what the files that it includes see, and `std` is the library's.
pub(crate) const SEES_INCLUDED: &str = r#""importsShareScope":true,"libraryNamespaces":["std"]"#;

/// Asks about C++ files that state [`SEES_INCLUDED`] and include each other by their paths.
pub(crate) fn in_cpp<T, S: AsRef<str>>(files: &[(&str, S)], ask: impl FnOnce(Cx) -> T) -> T {
    let files: Vec<(&str, &str)> = files.iter().map(|(path, holds)| (*path, holds.as_ref())).collect();
    with_run(Given { language: "cpp", hooks: &PATH_HOOKS, stated: &fields(&[BY_PATH, SEES_INCLUDED]), files: &files, ..Given::default() }, ask)
}

/// The files with what each holds, as [`Given`] takes them.
pub(crate) fn borrowed<'a, const N: usize>(files: &'a [(&'a str, String); N]) -> [(&'a str, &'a str); N] {
    files.each_ref().map(|(path, holds)| (*path, holds.as_str()))
}

/// The tables that a test finds made. Another one is what its builder made of the files, or empty where that stopped.
const ASKED: [&str; 6] = ["buildSymbolIndex", "buildFilePathMap", "buildClassAt", "filesByClassName", "declaredLeafNames", "familyHoldsMaps"];

/// Asks about the run with the tables it makes.
pub(crate) fn with_run<T>(given: Given, test: impl FnOnce(Cx) -> T) -> T {
    with_tables(given, |_, _| (), test)
}

/// The same with rows that no file of the test gives.
pub(crate) fn with_tables<T>(given: Given, add: impl FnOnce(&Run, &mut Tables), test: impl FnOnce(Cx) -> T) -> T {
    with_shared("", given, add, test)
}

/// The same with these fields of the facts that are one value for all languages.
pub(crate) fn with_shared<T>(shared: &str, given: Given, add: impl FnOnce(&Run, &mut Tables), test: impl FnOnce(Cx) -> T) -> T {
    let file = |(path, holds): &(&str, &str)| object(&[&format!(r#""filePath":"{path}","language":"{}""#, given.language), holds]);
    let files: Vec<String> = given.files.iter().map(file).collect();
    let of_language = |facts: &str| format!(r#"{{"{}":{facts}}}"#, given.language);
    let facts = [of_language(&object(&[r#""has":{}"#, given.stated])), of_language(&object(&[r#""hasLoaded":{}"#, given.loaded]))];
    with_hooks(&format!("[{}]", files.join(",")), [shared, given.sub_projects], [&facts[0], &facts[1]], given.hooks, |run| {
        let mut building = Building::make(run, &mut ());
        let missed: Vec<Missed> = building.missed().into_iter().filter(|missed| ASKED.contains(&missed.step)).collect();
        assert!(missed.is_empty(), "{missed:?}");
        add(run, &mut building.tables);
        building.caches = Caches::default();
        let cx = building.cx();
        test(cx)
    })
}

/// These groups of fields as one. A group can be empty.
pub(crate) fn fields(groups: &[&str]) -> String {
    groups.iter().copied().filter(|group| !group.is_empty()).collect::<Vec<_>>().join(",")
}

pub(crate) fn object(groups: &[&str]) -> String {
    format!("{{{}}}", fields(groups))
}

/// The field of a list.
pub(crate) fn list<S: AsRef<str>>(field: &str, rows: &[S]) -> String {
    format!(r#""{field}":[{}]"#, rows.iter().map(AsRef::as_ref).collect::<Vec<_>>().join(","))
}

pub(crate) fn classes<S: AsRef<str>>(rows: &[S]) -> String {
    list("classes", rows)
}

pub(crate) fn functions<S: AsRef<str>>(rows: &[S]) -> String {
    list("functions", rows)
}

/// The locals of a function whose types are known.
pub(crate) fn locals<S: AsRef<str>>(rows: &[S]) -> String {
    list("localTypes", rows)
}

pub(crate) fn params<S: AsRef<str>>(rows: &[S]) -> String {
    list("params", rows)
}

pub(crate) fn imports<S: AsRef<str>>(rows: &[S]) -> String {
    list("imports", rows)
}

/// The imports of a file that names nothing but where they come from.
pub(crate) fn importing(sources: &[&str]) -> String {
    imports(&sources.iter().map(|source| import(source, "")).collect::<Vec<_>>())
}

pub(crate) fn import(source: &str, more: &str) -> String {
    object(&[&format!(r#""source":"{source}""#), more])
}

/// An import of the function on these lines alone.
pub(crate) fn import_within([line, end]: [u32; 2], source: &str, more: &str) -> String {
    import(source, &fields(&[more, &format!(r#""scope":{{"line":{line},"endLine":{end}}}"#)]))
}

/// An import of the function around line 5 which calls `name` of the source `Renamed` there, and lists both.
pub(crate) fn renaming(source: &str, name: &str) -> String {
    import_within([1, 20], source, &format!(r#""specifiers":["Renamed","{name}"],"aliases":{{"Renamed":"{name}"}}"#))
}

/// A function or a method; `more` is the fields it has beside its name and its lines.
pub(crate) fn function(name: &str, [line, end]: [u32; 2], more: &str) -> String {
    object(&[&format!(r#""name":"{name}","line":{line},"endLine":{end}"#), more])
}

pub(crate) fn class(name: &str, [line, end]: [u32; 2], methods: &[String], more: &str) -> String {
    object(&[&format!(r#""name":"{name}","line":{line},"endLine":{end}"#), &list("methods", methods), more])
}

/// The functions of a file, one on each line.
pub(crate) fn named_functions(names: &[&str]) -> String {
    functions(&(1..).zip(names).map(|(line, name)| method(name, line)).collect::<Vec<_>>())
}

/// A method, or a function, on one line.
pub(crate) fn method(name: &str, line: u32) -> String {
    function(name, [line, line], "")
}

/// A parameter; `more` is the fields it has beside its name.
pub(crate) fn param(name: &str, more: &str) -> String {
    object(&[&format!(r#""name":"{name}""#), more])
}

/// A field, a parameter or a local with a type.
pub(crate) fn typed(name: &str, of: &str) -> String {
    typed_with(name, of, "")
}

/// The same; `more` is the fields it has beside these two.
pub(crate) fn typed_with(name: &str, of: &str, more: &str) -> String {
    object(&[&format!(r#""name":"{name}","type":"{of}""#), more])
}

/// The field of the package that a file states.
pub(crate) fn package(name: &str) -> String {
    format!(r#""packageName":"{name}""#)
}

/// A file whose function `play` makes the one call, on line 5.
pub(crate) fn playing(name: &str, more: &str) -> String {
    functions(&[function("play", [1, 9], &calls(name, 5, more))])
}

/// A call inside the file, unless `more` says of which kind it is: of two fields of one name the last holds.
pub(crate) fn call(name: &str, line: u32, more: &str) -> String {
    object(&[&format!(r#""name":"{name}","line":{line},"kind":"internal""#), more])
}

/// The field of a function that holds this one call.
pub(crate) fn calls(name: &str, line: u32, more: &str) -> String {
    list("calls", &[call(name, line, more)])
}

/// What a question of the linker gives that ends on this line of the TypeScript.
pub(crate) fn stop<T>(line: u32) -> Res<T> {
    Err(Stop::Outside(("symbol-linker", line)))
}

/// The index of the symbols alone, with no other table.
pub(crate) fn symbols_of(run: &Run) -> Result<SymbolIndex, NotAnswered> {
    build_symbol_index(run, &Twins::of_files(run), &PerFile::default())
}

pub(crate) fn definition(name: Text, line: u32) -> SymbolDef {
    SymbolDef::new(name, line, 0)
}

impl SymbolIndex {
    /// The definition under its name, with nothing beside it.
    pub(crate) fn declare(&mut self, file: FileId, key: Text, def: SymbolDef) {
        self.definitions.own.set((file, key), self.made.len() as u32);
        self.made.push((def, Rest::default()));
    }
}

pub(crate) fn paths<'m>(cx: Cx<'_, 'm>, files: impl IntoIterator<Item: Borrow<FileId>>) -> Vec<&'m str> {
    files.into_iter().map(|file| cx.run.path(*file.borrow())).collect()
}

pub(crate) fn lines(cx: Cx, functions: impl IntoIterator<Item = Id<FunctionInfo>>) -> Vec<u32> {
    functions.into_iter().map(|function| function.of(cx.run.model()).line).collect()
}

/// The class `name` that the file of the path declares.
pub(crate) fn at(cx: Cx, path: &str, name: &str) -> TypeRef {
    TypeRef { name: cx.name(name), file: cx.file_of(path) }
}

/// The file of a type and its name.
pub(crate) fn shown(run: &Run, class: TypeRef) -> String {
    format!("{} {}", run.path(class.file), run.texts.get(class.name))
}

/// Where a link goes: `club.go Club.play:5`.
pub(crate) fn link_shown(run: &Run, link: &Link) -> String {
    format!("{} {}:{}", run.path(link.target_file), run.texts.get(link.target_symbol), link.target_line)
}

/// What a look-up gives that finds this.
pub(crate) fn found(shown: &str) -> Option<String> {
    Some(shown.to_owned())
}

pub(crate) fn told(run: &Run, class: Told<TypeRef>) -> String {
    match class {
        Told::Is(class) => shown(run, class),
        Told::Nothing => "nothing".to_string(),
        Told::Unsaid => "unsaid".to_string(),
    }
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
        let of = |functions: List<FunctionInfo>| functions.of(model).iter().flat_map(|function| function.calls.of(model));
        let calls = of(analysis.functions).chain(analysis.classes.of(model).iter().flat_map(|class| of(class.methods)));
        let on_line: Vec<&CallInfo> = calls.filter(|call| call.line == line).collect();
        let [call] = on_line[..] else { panic!("one call on line {line}, not {}", on_line.len()) };
        Site::new(file, self.name(caller), call, false)
    }
}
