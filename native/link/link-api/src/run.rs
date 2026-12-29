use crate::hooks::Facts;
use crate::packages::{Importable, Package, Packages};
use crate::shared::compiled;
use crate::{Asked, Cached, CallHooks, Hooks, ImportCx, ImportKey, Memo, NotAnswered, NumberMap, Patches, PerFile, Plugin, Shared, Text, Texts};
use js_regex::JsRegex;
use model::{
    CallFacts, CallFactsHas, Dict, Entry, FileAnalysis, FileId, ImportInfo, Key, Language, LoadedFacts, ManifestFacts, Model, PackageEcosystem,
    PluginFactsTable, SharedFacts,
};
use model::{Id, LinkerInput, LinkerInputWants, ManifestFactsHas, PackageKey, PackageNames, Pattern, Stored, Str, SubProject};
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
    /// The packages that the manifests declare, and how each compares. `None` where nobody read the manifests.
    pub package_names: Option<&'m PackageNames>,
    pub package_keys: &'m [PackageKey],
    /// The directories that hold tests, whatever their files are called.
    pub test_directories: &'m [Str],
    /// What to give out besides the links.
    pub wants: Option<&'m LinkerInputWants>,
}

impl<'m> RunFacts<'m> {
    /// The input of the linker with what the plugins state.
    pub fn of(model: &'m Model, input: &LinkerInput, table: &'m PluginFactsTable) -> Self {
        RunFacts {
            sub_projects: input.sub_projects.unwrap_or_default().of(model),
            package_names: input.packages.map(|packages| packages.of(model)),
            package_keys: input.package_keys.of(model),
            test_directories: input.test_directories.of(model),
            wants: input.wants.map(|wants| wants.of(model)),
            ..RunFacts::over(model, input.analyses.of(model), table)
        }
    }

    /// The files with nothing beside them.
    pub fn over(model: &'m Model, files: &'m [FileAnalysis], table: &'m PluginFactsTable) -> Self {
        RunFacts { model, files, sub_projects: &[], table, package_names: None, package_keys: &[], test_directories: &[], wants: None }
    }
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
    declared: OnceCell<NumberMap<Text, Vec<FileId>>>,
    /// The names that a file declares, by number, made when the file is first asked.
    own_names: PerFile<Box<[Text]>>,
    /// The language family of each file by its ending. `link_shared::family_name` makes and reads it.
    pub families: PerFile<Option<Text>>,
    patterns: Cached<Id<Pattern>, Rc<JsRegex>>,
    packages: OnceCell<Packages<'m>>,
    /// By the number of a language.
    importable: Box<[OnceCell<Importable<'m>>]>,
    not_answered: NotAnsweredCounts,
    pub(crate) patches: OnceCell<Patches>,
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
            own_names: PerFile::default(),
            families: PerFile::default(),
            patterns: Cached::default(),
            packages: OnceCell::new(),
            importable: Language::ALL.iter().map(|_| OnceCell::new()).collect(),
            not_answered: NotAnsweredCounts::default(),
            patches: OnceCell::new(),
        }
    }

    /// What the run is given.
    pub fn facts(&self) -> &RunFacts<'m> {
        &self.facts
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

    /// Those of them that a language can import: the packages of its registries, one registry after the other.
    // port: src/core/import-directories.ts#packagesOfLanguage@283fe16e59af
    pub fn packages_of(&self, language: Language) -> &Importable<'m> {
        self.importable[language as usize].get_or_init(|| {
            let registries = self.facts_for(language).map(|facts| facts.package_ecosystems.unwrap_or_default());
            let registries = registries.unwrap_or_default().of(self.model());
            let packages = registries.iter().flat_map(|registry| self.packages().iter().filter(move |package| package.ecosystem == *registry));
            let in_order: Box<[Package]> = packages.cloned().collect();
            let last_first = in_order.iter().rev().cloned().collect();
            Importable { in_order, last_first }
        })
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

    /// Whether the plugin of a language gives a hook, ported or not. Who wants its answer asks it ([`Run::ask`]).
    pub fn gives(&self, language: Language, hook: ManifestFactsHas) -> bool {
        self.facts_for(language).is_some_and(|stated| stated.has.get(self.facts.model, hook).is_some())
    }

    /// What only the loaded plugin adds. Asked of a language that has a plugin and no file here, it panics: that plugin is
    /// not loaded, which is not one that adds nothing.
    // port: src/core/plugin-facts.ts#loadedFactsFor@05da4572d5c2
    pub fn loaded_facts_for(&self, language: Language) -> Option<&'m LoadedFacts> {
        self.facts_of(language).loaded()
    }

    /// Whether the loaded plugin of a language states a flag as `true`: [`Run::states`] for what the manifest does not hold.
    /// Panics where [`Run::loaded_facts_for`] does.
    pub fn states_loaded(&self, language: Language, flag: impl FnOnce(&LoadedFacts) -> Option<bool>) -> bool {
        self.loaded_facts_for(language).and_then(flag) == Some(true)
    }

    /// What the loaded plugin of a language says of its calls. Panics where [`Run::loaded_facts_for`] does.
    pub fn call_facts(&self, language: Language) -> Option<&'m CallFacts> {
        Some(self.loaded_facts_for(language)?.calls?.of(self.facts.model))
    }

    /// [`Run::gives`] for a hook of the calls. Panics where [`Run::loaded_facts_for`] does.
    pub fn gives_for_calls(&self, language: Language, hook: CallFactsHas) -> bool {
        self.call_facts(language).is_some_and(|calls| calls.has.get(self.facts.model, hook).is_some())
    }

    /// Whether a language states a flag of its calls as `true`: [`Run::states`] for those. Panics where
    /// [`Run::loaded_facts_for`] does.
    pub fn states_of_calls(&self, language: Language, flag: impl FnOnce(&CallFacts) -> Option<bool>) -> bool {
        self.call_facts(language).and_then(flag) == Some(true)
    }

    /// A hook of the calls, or nothing where the language has no such rule: `run.call_hook(language, |calls| calls.value_form())`.
    pub fn call_hook<H>(&self, language: Language, hook: impl FnOnce(Asked<CallHooks>) -> Result<Option<H>, NotAnswered>) -> Result<Option<H>, NotAnswered> {
        self.ask(language).calls().map_or(Ok(None), hook)
    }

    fn facts_of(&self, language: Language) -> Facts<'m> {
        Facts { language, model: self.facts.model, stated: self.stated[language as usize], loaded: self.loaded[language as usize] }
    }

    /// The hooks of a language, to call one.
    pub fn ask(&self, language: Language) -> Asked<'_, Hooks> {
        Asked { facts: self.facts_of(language), group: self.hooks(language), counts: &self.not_answered }
    }

    /// How an import names a package of a registry, for an importer of the language; `None` where no import does.
    pub fn import_key(&self, language: Language, ecosystem: PackageEcosystem) -> Result<Option<ImportKey>, NotAnswered> {
        if !self.shared_facts().ecosystems_with_import_key.has(self.model(), ecosystem) {
            return Ok(None);
        }
        let ported = self.hooks.iter().flat_map(|hooks| hooks.packages).find(|rules| rules.ecosystem == ecosystem);
        ported.map(|rules| Some(rules.import_key)).ok_or_else(|| self.not_answered.add(NotAnswered { hook: "packages.import_key", language }))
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

    /// The value of an object of the facts at a name that the source chose. It is one of its own, never one that JavaScript gives
    /// every object (`toString`).
    pub fn at_key<V>(&self, of: Option<Dict<V>>, key: Text) -> Option<&'m V>
    where
        Entry<Str, V>: Stored<Model>,
    {
        of?.get(self.facts.model, self.texts.in_model(key)?)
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

    pub(crate) fn declares(&self, file: FileId, name: Text) -> bool {
        self.own_names.of(self, file, || self.names_of(self.analysis(file)).into()).binary_search_by_key(&name.index(), |own| own.index()).is_ok()
    }

    pub(crate) fn declared_by(&self, name: Text) -> &[FileId] {
        self.declared
            .get_or_init(|| {
                let mut by_name: NumberMap<Text, Vec<FileId>> = NumberMap::default();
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

    fn names_of(&self, file: &FileAnalysis) -> Vec<Text> {
        let model = self.facts.model;
        let mut names: Vec<Text> = file
            .functions
            .of(model)
            .iter()
            .map(|function| function.name.into())
            .chain(file.classes.of(model).iter().map(|class| self.class_name(class)))
            .collect();
        names.sort_unstable_by_key(|name| name.index());
        names.dedup();
        names
    }
}

/// The table of the plugins with nothing in it, for tests. No file has a source ending.
pub fn no_plugin_facts(model: &mut Model) -> PluginFactsTable {
    shared_plugin_facts(model, "")
}

/// The same with these fields of what is one value for all languages, for tests.
pub fn shared_plugin_facts(model: &mut Model, shared: &str) -> PluginFactsTable {
    let none = NO_SHARED_FACTS.strip_suffix('}').expect("an object");
    let comma = if shared.is_empty() { "" } else { "," };
    model::read(model, &format!(r#"{{"shared":{none}{comma}{shared}}},"manifests":{{}},"loaded":{{}}}}"#)).unwrap()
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
    use crate::{PackageRules, ResultApplication};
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
        let facts = RunFacts { sub_projects: sub_projects.of(&model), ..RunFacts::over(&model, &[], &table) };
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
    fn a_registry_answers_how_an_import_names_its_packages() {
        static KEYS: Hooks = Hooks {
            packages: &[PackageRules { ecosystem: PackageEcosystem::Npm, import_key: |source| source.split('/').next().map(Into::into) }],
            ..Hooks::NONE
        };
        let mut model = Model::default();
        let shared = NO_SHARED_FACTS.replace(r#""packageSeparators":{}"#, r#""packageSeparators":{},"ecosystemsWithImportKey":["npm","pypi"]"#);
        let table = model::read(&mut model, &format!(r#"{{"shared":{shared},"manifests":{{}},"loaded":{{}}}}"#)).unwrap();
        let run = Run::new(RunFacts::over(&model, &[], &table), &[Plugin { language: Language::Dart, hooks: &KEYS }]);
        let key = |ecosystem| run.import_key(Language::Go, ecosystem);
        assert_eq!(key(PackageEcosystem::Npm).unwrap().unwrap()("club/kit").as_deref(), Some("club"));
        assert_eq!(key(PackageEcosystem::Pypi).unwrap_err(), NotAnswered { hook: "packages.import_key", language: Language::Go });
        assert!(key(PackageEcosystem::Maven).unwrap().is_none(), "no import names a package of the registry");
    }

    #[test]
    fn the_input_of_the_linker_is_read_whole() {
        let mut model = Model::default();
        let table = no_plugin_facts(&mut model);
        let input: LinkerInput = model::read(
            &mut model,
            r#"{"analyses":[],"testDirectories":["cup/checks"],"packageKeys":[{"ecosystem":"npm","name":"Club","key":"club"}],
                "subProjects":[{"root":"web"}],"wants":{"libraryTypes":true},"packages":{"declared":[{"name":"Club","ecosystem":"npm"}],"workspaceNames":["kit"]}}"#,
        )
        .unwrap();
        let facts = RunFacts::of(&model, &input, &table);
        assert_eq!([facts.sub_projects.len(), facts.package_keys.len(), facts.test_directories.len()], [1, 1, 1]);
        assert_eq!(facts.package_names.map(|names| names.declared.len()), Some(1));
        assert_eq!(facts.wants.and_then(|wants| wants.library_types), Some(true));
    }

    #[test]
    fn a_context_without_packages_knows_no_root() {
        with_table("{}", "{}", |run| {
            assert_eq!(run.imports().package_root(PackageEcosystem::Npm, "club"), Some("web"));
            assert_eq!(run.imports_without_packages().package_root(PackageEcosystem::Npm, "club"), None);
        });
    }
}
