use crate::hooks::Facts;
use crate::packages::{Package, Packages};
use crate::shared::compiled;
use crate::{Asked, Cached, Hooks, ImportCx, Memo, NotAnswered, PerFile, Plugin, Shared, Texts};
use js_regex::JsRegex;
use lookup::LookupMap;
use model::{FileAnalysis, FileId, ImportInfo, Key, Language, LoadedFacts, ManifestFacts, Model, PackageEcosystem, PluginFactsTable, SharedFacts};
use model::{Id, Pattern, Str, SubProject};
use std::cell::{OnceCell, RefCell};
use std::rc::Rc;

/// What a run is given. None of it changes while the run lives.
#[derive(Clone, Copy)]
pub struct RunFacts<'m> {
    pub model: &'m Model,
    /// In the order of the model's files: the number of a file is its place here.
    pub files: &'m [FileAnalysis],
    pub sub_projects: &'m [SubProject],
    /// What the plugins state as data (`src/core/plugin-facts.ts`).
    pub table: &'m PluginFactsTable,
}

/// The facts of a run, and what is built over them when somebody first asks for it. Functions get it by shared reference:
/// what they add (a value of the memo, a text, a question without an answer) lies in a cell and is dropped with the run.
pub struct Run<'m> {
    facts: RunFacts<'m>,
    shared: Shared<'m>,
    /// By the number of a language, like the two below.
    hooks: Box<[&'static Hooks]>,
    stated: Box<[Option<&'m ManifestFacts>]>,
    loaded: Box<[Option<&'m LoadedFacts>]>,
    memo: Memo,
    /// The texts that the run makes itself.
    pub texts: Texts<'m>,
    declared: OnceCell<LookupMap<Str, Vec<FileId>>>,
    /// The names that a file declares, by number, made when the file is first asked.
    own_names: PerFile<Box<[Str]>>,
    patterns: Cached<Id<Pattern>, Rc<JsRegex>>,
    packages: OnceCell<Packages<'m>>,
    not_answered: NotAnsweredCounts,
}

impl<'m> Run<'m> {
    /// `plugins` is the list of `link-plugins`, or a shorter one in a test. What a language outside it has is not ported.
    pub fn new(facts: RunFacts<'m>, plugins: &[Plugin]) -> Self {
        assert!(facts.files.len() == facts.model.files.len(), "the files of the model are the analyzed ones");
        debug_assert!(facts.files.iter().enumerate().all(|(n, file)| file.file_path.index() == n), "the files are in the model's order");
        let mut hooks = vec![&Hooks::NONE; Language::ALL.len()];
        for plugin in plugins {
            hooks[plugin.language as usize] = plugin.hooks;
        }
        let (mut stated, mut loaded) = (vec![None; Language::ALL.len()], vec![None; Language::ALL.len()]);
        let number = |key: Str| Language::ALL.iter().position(|language| language.text(facts.model) == facts.model.strings.get(key));
        for row in facts.table.manifests.rows(facts.model) {
            stated[number(row.key).expect("a language of the model")] = Some(&row.value);
        }
        for row in facts.table.loaded.rows(facts.model) {
            loaded[number(row.key).expect("a language of the model")] = Some(&row.value);
        }
        Run {
            facts,
            shared: Shared::new(facts.table.shared.of(facts.model), facts.model),
            hooks: hooks.into(),
            stated: stated.into(),
            loaded: loaded.into(),
            memo: Memo::default(),
            texts: Texts::new(facts.model),
            declared: OnceCell::new(),
            own_names: PerFile::new(facts.files.len()),
            patterns: Cached::default(),
            packages: OnceCell::new(),
            not_answered: NotAnsweredCounts::default(),
        }
    }

    pub fn model(&self) -> &'m Model {
        self.facts.model
    }

    pub fn files(&self) -> &'m [FileAnalysis] {
        self.facts.files
    }

    /// The packages of the sub-projects, made when they are first asked for.
    pub fn packages(&self) -> &[Package<'m>] {
        &self.known_packages().rows
    }

    fn known_packages(&self) -> &Packages<'m> {
        self.packages.get_or_init(|| Packages::new(self.facts.sub_projects, self.facts.model))
    }

    /// The one root of the packages of a name; `None` where they have several.
    pub(crate) fn package_root(&self, ecosystem: PackageEcosystem, name: &str) -> Option<&str> {
        self.known_packages().root(ecosystem, name)
    }

    /// The root of the first one of a name, a required one too.
    pub(crate) fn first_package_root(&self, ecosystem: PackageEcosystem, name: &str) -> Option<&str> {
        self.known_packages().first_root(ecosystem, name)
    }

    /// What is one value for all languages.
    pub fn shared_facts(&self) -> &'m SharedFacts {
        self.facts.table.shared.of(self.facts.model)
    }

    /// The look-ups over it.
    pub fn shared(&self) -> &Shared<'m> {
        &self.shared
    }

    /// The functions of a language that are here. A missing one says nothing of the language: whether it has the rule says
    /// [`Run::ask`].
    pub fn hooks(&self, language: Language) -> &'static Hooks {
        self.hooks[language as usize]
    }

    /// What the manifest of a language states.
    // port: src/core/plugin-facts.ts#factsFor@e2bcbc70fae5
    pub fn facts_for(&self, language: Language) -> Option<&'m ManifestFacts> {
        self.stated[language as usize]
    }

    /// Whether the manifest of a language states a flag as `true`.
    pub fn states(&self, language: Language, flag: impl FnOnce(&ManifestFacts) -> Option<bool>) -> bool {
        self.facts_for(language).and_then(flag) == Some(true)
    }

    /// What only the loaded plugin adds. Asked of a language that has a plugin and no file here, it panics: that plugin is
    /// not loaded, which is not one that adds nothing.
    // port: src/core/plugin-facts.ts#loadedFactsFor@05da4572d5c2
    pub fn loaded_facts_for(&self, language: Language) -> Option<&'m LoadedFacts> {
        self.facts_of(language).loaded()
    }

    fn facts_of(&self, language: Language) -> Facts<'m> {
        Facts { language, model: self.facts.model, stated: self.stated[language as usize], loaded: self.loaded[language as usize] }
    }

    /// The hooks of a language, to call one.
    pub fn ask(&self, language: Language) -> Asked<'_, Hooks> {
        Asked { facts: self.facts_of(language), group: self.hooks(language), counts: &self.not_answered }
    }

    /// The questions that no Rust function answered, each with how often it was asked, in the order of the first.
    pub fn not_answered(&self) -> Vec<(NotAnswered, u32)> {
        self.not_answered.0.borrow().clone()
    }

    pub fn path(&self, file: FileId) -> &'m str {
        self.text(self.facts.model.files.path(file))
    }

    pub fn text(&self, string: Str) -> &'m str {
        self.facts.model.strings.get(string)
    }

    /// The analyzed file of a path.
    pub fn file(&self, path: &str) -> Option<FileId> {
        self.facts.model.files.find(self.facts.model.strings.find(path)?)
    }

    pub fn analysis(&self, file: FileId) -> &'m FileAnalysis {
        &self.facts.files[file.index()]
    }

    pub fn language_of(&self, file: FileId) -> Language {
        self.analysis(file).language
    }

    /// A pattern of the plugin table, compiled once.
    pub fn pattern(&self, pattern: Id<Pattern>) -> Rc<JsRegex> {
        self.patterns.get_or(pattern, || compiled(pattern, self.model()))
    }

    pub fn imports_of(&self, file: FileId) -> &'m [ImportInfo] {
        self.analysis(file).imports.of(self.facts.model)
    }

    /// The run's value of the type `T`; see [`Memo`].
    pub fn memo<T: 'static>(&self, build: impl FnOnce() -> T) -> Rc<T> {
        self.memo.of(build)
    }

    /// What a hook asks while it resolves an import.
    pub fn imports(&self) -> ImportCx<'_, 'm> {
        ImportCx::new(self, true)
    }

    /// The same for who asks before the sub-projects are known: no package has a root.
    pub fn imports_without_packages(&self) -> ImportCx<'_, 'm> {
        ImportCx::new(self, false)
    }

    pub(crate) fn declares(&self, file: FileId, name: Str) -> bool {
        self.own_names.of(file, || self.names_of(self.analysis(file)).into()).binary_search_by_key(&name.index(), |own| own.index()).is_ok()
    }

    pub(crate) fn declared_by(&self, name: Str) -> &[FileId] {
        self.declared
            .get_or_init(|| {
                let mut by_name: LookupMap<Str, Vec<FileId>> = LookupMap::new();
                let mut in_path_order: Vec<&FileAnalysis> = self.facts.files.iter().collect();
                in_path_order.sort_by(|a, b| model::compare(self.path(a.file_path), self.path(b.file_path)));
                for file in in_path_order {
                    for name in self.names_of(file) {
                        by_name.entry(name).or_default().push(file.file_path);
                    }
                }
                by_name
            })
            .get(&name)
            .map_or(&[], Vec::as_slice)
    }

    fn names_of(&self, file: &FileAnalysis) -> Vec<Str> {
        let model = self.facts.model;
        let mut names: Vec<Str> =
            file.functions.of(model).iter().map(|function| function.name).chain(file.classes.of(model).iter().map(|class| class.name)).collect();
        names.sort_unstable_by_key(|name| name.index());
        names.dedup();
        names
    }
}

/// The table of the plugins with nothing in it, for tests. No file has a source ending.
pub fn no_plugin_facts(model: &mut Model) -> PluginFactsTable {
    model::read(model, &format!(r#"{{"shared":{NO_SHARED_FACTS},"manifests":{{}},"loaded":{{}}}}"#)).unwrap()
}

const NO_SHARED_FACTS: &str = r#"{"builtinMembers":[],"languageOfExtension":{},"languageOfNamedFile":{},"pathScopedExtensions":[],"extensionsOfFamily":{},"familyOfExtension":{},"fragmentExtensions":{},"sourceExtension":{"source":"$^","flags":""},"externalModulePrefixes":[],"packageSeparators":{}}"#;

/// How often each question had no answer.
#[derive(Default)]
pub(crate) struct NotAnsweredCounts(RefCell<Vec<(NotAnswered, u32)>>);

impl NotAnsweredCounts {
    pub(crate) fn add(&self, question: NotAnswered) -> NotAnswered {
        let mut counts = self.0.borrow_mut();
        match counts.iter_mut().find(|(known, _)| *known == question) {
            Some((_, times)) => *times += 1,
            None => counts.push((question, 1)),
        }
        question
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{CallHooks, ResultApplication};
    use model::List;

    static HOOKS: Hooks = Hooks {
        import_confinement: Some(|_, path, cx| cx.package_root(PackageEcosystem::Npm, path).map(str::to_string)),
        foreign_import_target: Some(|_| None),
        ..Hooks::NONE
    };

    /// A run without files over a table whose one language with hooks here is Go.
    fn with_table<T>(manifests: &str, loaded: &str, of: impl FnOnce(&Run) -> T) -> T {
        let mut model = Model::default();
        let table = model::read(&mut model, &format!(r#"{{"shared":{NO_SHARED_FACTS},"manifests":{manifests},"loaded":{loaded}}}"#)).unwrap();
        let sub_projects: List<SubProject> = model::read(&mut model, r#"[{"root":"web","packageName":"club","packageEcosystem":"npm"}]"#).unwrap();
        model.list_files([]);
        let facts = RunFacts { model: &model, files: &[], sub_projects: sub_projects.of(&model), table: &table };
        of(&Run::new(facts, &[Plugin { language: Language::Go, hooks: &HOOKS }]))
    }

    #[test]
    fn a_hook_that_is_not_ported_is_none_that_is_missing() {
        let stated = r#"{"go":{"has":{"importConfinement":true,"standardImport":true}}}"#;
        with_table(stated, r#"{"go":{"hasLoaded":{},"calls":{"has":{"superStartClass":true}}}}"#, |run| {
            let go = run.ask(Language::Go);
            assert!(go.import_confinement().unwrap().is_some() && go.resolve_import().unwrap().is_none());
            assert!(go.foreign_import_target().unwrap().is_none(), "a function that no flag states is not called");
            assert!(go.tuple_elements_of().unwrap().is_none() && go.lexical_constants().is_none() && go.value_out().is_none());
            assert_eq!(run.not_answered(), [], "a rule that a language does not have is an answer");

            let standard = NotAnswered { hook: "standard_import", language: Language::Go };
            let start = NotAnswered { hook: "calls.super_start_class", language: Language::Go };
            assert_eq!(go.standard_import().unwrap_err(), standard);
            let calls = go.calls().unwrap();
            assert_eq!(calls.super_start_class().unwrap_err(), start);
            assert!(calls.misfit_checked_param().unwrap().is_none() && calls.result_application().is_none());
            assert_eq!(run.ask(Language::Go).standard_import().unwrap_err(), standard);
            assert_eq!(run.not_answered(), [(standard, 2), (start, 1)]);
        });
    }

    #[test]
    fn a_language_without_a_crate_has_what_its_plugin_has() {
        with_table(r#"{"rust":{"has":{"childModules":true}}}"#, r#"{"rust":{"hasLoaded":{}}}"#, |run| {
            assert!(run.ask(Language::Rust).child_modules().is_err() && run.ask(Language::Rust).calls().is_none());
            assert!(run.ask(Language::Dart).child_modules().unwrap().is_none(), "no plugin registers the language");
            assert_eq!(run.hooks(Language::Rust).ported(), [""; 0]);
            assert_eq!(run.hooks(Language::Go).ported(), ["foreign_import_target", "import_confinement"]);
        });
    }

    #[test]
    fn a_group_is_asked_where_the_table_has_its_record() {
        let stated = r#"{"go":{"has":{"lexicalConstants":true},"valueOut":{},"structuralMatch":{}},"dart":{"has":{},"structuralMatch":{"namesTypes":true}}}"#;
        with_table(stated, r#"{"go":{"hasLoaded":{},"calls":{"has":{},"resultApplication":{"members":[]}}},"dart":{"hasLoaded":{}}}"#, |run| {
            let paths = ["lexical_constants", "structural_match", "value_out", "calls", "lexical_constants.path_of", "lexical_constants.nesting"];
            let within = ["structural_match.type_key", "structural_match.package_private", "value_out.takes", "value_out.at"];
            let calls = ["calls.result_application", "calls.result_application.never", "calls.result_application.takes"];
            assert_eq!(run.ask(Language::Go).paths(), [&paths[..], &within, &calls].concat());
            assert!(run.ask(Language::Go).structural_match().unwrap().type_names().unwrap().is_none());
            assert!(run.ask(Language::Dart).structural_match().unwrap().type_names().is_err());
            let result = run.ask(Language::Go).calls().unwrap().result_application().unwrap();
            assert_eq!(result.takes().unwrap_err().hook, "calls.result_application.takes", "the table does not say that it is missing");
        });
        assert!(ResultApplication::NONE.ported().is_empty() && CallHooks::NONE.ported().is_empty());
    }

    #[test]
    #[should_panic(expected = "no file is in Rust")]
    fn a_plugin_that_is_not_loaded_is_not_asked_what_only_loading_tells() {
        with_table(r#"{"rust":{"has":{}}}"#, "{}", |run| run.loaded_facts_for(Language::Rust).is_some());
    }

    #[test]
    fn a_context_without_packages_knows_no_root() {
        with_table("{}", "{}", |run| {
            assert_eq!(run.imports().package_root(PackageEcosystem::Npm, "club"), Some("web"));
            assert_eq!(run.imports_without_packages().package_root(PackageEcosystem::Npm, "club"), None);
        });
    }
}
