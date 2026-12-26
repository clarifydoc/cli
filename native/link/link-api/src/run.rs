use crate::{Asked, Hooks, ImportCx, Memo, NotAnswered, Plugin, PluginFacts, Texts};
use lookup::{LookupMap, LookupSet};
use model::{FileAnalysis, FileId, ImportInfo, Language, Model, PackageEcosystem, Str};
use std::cell::{OnceCell, RefCell};
use std::rc::Rc;

/// A package that a sub-project declares or requires (`PackageRoot`, with the registry it is one of). The list is that of
/// `packageRootsOf` (`src/core/import-directories.ts`), not the sub-projects' own rows: a root has `/` and none at its end,
/// and a declared package is left out when an earlier row, declared or required, has its name and root.
pub struct Package {
    pub ecosystem: PackageEcosystem,
    pub name: String,
    pub root: String,
    /// Required from outside, so its root is that of who requires it.
    pub external: bool,
}

/// What a run is given. None of it changes while the run lives.
#[derive(Clone, Copy)]
pub struct RunFacts<'m> {
    pub model: &'m Model,
    /// In the order of the model's files: the number of a file is its place here.
    pub files: &'m [FileAnalysis],
    pub packages: &'m [Package],
    pub plugins: &'m PluginFacts,
}

/// The facts of a run, and what is built over them when somebody first asks for it. Functions get it by shared reference:
/// what they add (a value of the memo, a text, a question without an answer) lies in a cell and is dropped with the run.
pub struct Run<'m> {
    facts: RunFacts<'m>,
    hooks: LookupMap<Language, &'static Hooks>,
    memo: Memo,
    /// The texts that the run makes itself.
    pub texts: Texts<'m>,
    declared: OnceCell<Declared>,
    package_roots: OnceCell<LookupMap<(PackageEcosystem, &'m str), Option<&'m str>>>,
    not_answered: NotAnsweredCounts,
}

/// Who declares a name of a function or a class at the top of a file: the files in the order of their paths, and the pairs.
#[derive(Default)]
struct Declared {
    by_name: LookupMap<Str, Vec<FileId>>,
    pairs: LookupSet<(FileId, Str)>,
}

impl<'m> Run<'m> {
    /// `plugins` is the list of `link-plugins`, or a shorter one in a test.
    pub fn new(facts: RunFacts<'m>, plugins: &[Plugin]) -> Self {
        assert!(facts.files.len() == facts.model.files.len(), "the files of the model are the analyzed ones");
        debug_assert!(facts.files.iter().enumerate().all(|(n, file)| file.file_path.index() == n), "the files are in the model's order");
        let mut hooks = LookupMap::new();
        for plugin in plugins {
            hooks.insert(plugin.language, plugin.hooks);
        }
        Run {
            facts,
            hooks,
            memo: Memo::default(),
            texts: Texts::new(facts.model),
            declared: OnceCell::new(),
            package_roots: OnceCell::new(),
            not_answered: NotAnsweredCounts::default(),
        }
    }

    pub fn model(&self) -> &'m Model {
        self.facts.model
    }

    pub fn files(&self) -> &'m [FileAnalysis] {
        self.facts.files
    }

    pub fn packages(&self) -> &'m [Package] {
        self.facts.packages
    }

    /// The data of the plugins.
    pub fn plugins(&self) -> &'m PluginFacts {
        self.facts.plugins
    }

    /// The hooks of a language, to look at without a question: whether one exists, its rows. A language that is in no
    /// list is a mistake of who made the list, and no language without hooks.
    pub fn hooks(&self, language: Language) -> &'static Hooks {
        self.hooks.get(&language).copied().unwrap_or_else(|| panic!("the list of plugins has no {language:?}"))
    }

    /// The hooks of a language, to call one.
    pub fn ask(&self, language: Language) -> Asked<'_, Hooks> {
        Asked { language, group: self.hooks(language), counts: &self.not_answered }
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
        self.declared().pairs.contains(&(file, name))
    }

    pub(crate) fn declared_by(&self, name: Str) -> &[FileId] {
        self.declared().by_name.get(&name).map_or(&[], Vec::as_slice)
    }

    fn declared(&self) -> &Declared {
        self.declared.get_or_init(|| {
            let model = self.facts.model;
            let mut declared = Declared::default();
            let mut in_path_order: Vec<&FileAnalysis> = self.facts.files.iter().collect();
            in_path_order.sort_by(|a, b| model::compare(self.path(a.file_path), self.path(b.file_path)));
            for file in in_path_order {
                let functions = file.functions.of(model).iter().map(|function| function.name);
                for name in functions.chain(file.classes.of(model).iter().map(|class| class.name)) {
                    if declared.pairs.insert((file.file_path, name)) {
                        declared.by_name.entry(name).or_default().push(file.file_path);
                    }
                }
            }
            declared
        })
    }

    /// The one root of the packages of a name; `None` where they have several.
    pub(crate) fn package_root(&self, ecosystem: PackageEcosystem, name: &str) -> Option<&'m str> {
        let roots = self.package_roots.get_or_init(|| {
            let mut roots = LookupMap::new();
            for package in self.facts.packages.iter().filter(|package| !package.external) {
                let root = Some(package.root.as_str());
                let known = roots.entry((package.ecosystem, package.name.as_str())).or_insert(root);
                if *known != root {
                    *known = None;
                }
            }
            roots
        });
        *roots.get(&(ecosystem, name))?
    }
}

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
    use crate::{CallHooks, Hook, Pattern};

    static HOOKS: Hooks = Hooks {
        import_confinement: Hook::There(|_, path, cx| cx.package_root(PackageEcosystem::Npm, path).map(str::to_string)),
        standard_import: Hook::NotPorted,
        calls: Some(&CallHooks { super_start_class: Hook::NotPorted, ..CallHooks::NONE }),
        ..Hooks::NONE
    };

    fn plugin_facts() -> PluginFacts {
        let pattern = || Pattern { source: String::new(), flags: String::new() };
        PluginFacts {
            language_of_extension: LookupMap::new(),
            family_of_extension: LookupMap::new(),
            fragment_extensions: LookupMap::new(),
            source_extension: pattern(),
            external_module_prefixes: Vec::new(),
            match_extensions: Vec::new(),
            own_import_rule_extensions: LookupSet::new(),
            compiled_extension: pattern(),
            aliased_extension: pattern(),
            languages: LookupMap::new(),
        }
    }

    fn package(name: &str, root: &str, external: bool) -> Package {
        Package { ecosystem: PackageEcosystem::Npm, name: name.to_string(), root: root.to_string(), external }
    }

    #[test]
    fn a_hook_that_is_not_ported_is_none_that_is_missing() {
        let (mut model, plugins) = (Model::default(), plugin_facts());
        model.list_files([]);
        let run = Run::new(RunFacts { model: &model, files: &[], packages: &[], plugins: &plugins }, &[Plugin { language: Language::Go, hooks: &HOOKS }]);
        let go = run.ask(Language::Go);
        assert!(go.resolve_import().unwrap().is_none() && go.import_confinement().unwrap().is_some());
        assert_eq!(run.not_answered(), [], "a rule that a language does not have is an answer");

        let standard = NotAnswered { hook: "standard_import", language: Language::Go };
        let start = NotAnswered { hook: "calls.super_start_class", language: Language::Go };
        assert_eq!(go.standard_import().unwrap_err(), standard);
        let calls = go.calls().unwrap();
        assert_eq!(calls.super_start_class().unwrap_err(), start);
        assert!(calls.misfit_checked_param().unwrap().is_none() && calls.result_application().is_none());
        assert_eq!(run.ask(Language::Go).standard_import().unwrap_err(), standard);
        assert_eq!(run.not_answered(), [(standard, 2), (start, 1)]);
        assert!(run.hooks(Language::Go).standard_import.exists() && !run.hooks(Language::Go).resolve_import.exists());
    }

    #[test]
    fn a_context_without_packages_knows_no_root() {
        let (mut model, plugins) = (Model::default(), plugin_facts());
        model.list_files([]);
        let packages =
            [package("club", "web", false), package("kit", "web", true), package("cup", "a", false), package("cup", "b", false), package("cup", "a", false)];
        let run = Run::new(RunFacts { model: &model, files: &[], packages: &packages, plugins: &plugins }, &[Plugin { language: Language::Go, hooks: &HOOKS }]);
        let root = |cx: ImportCx, name: &str| cx.package_root(PackageEcosystem::Npm, name).map(str::to_string);
        assert_eq!(["club", "kit", "cup", "none"].map(|name| root(run.imports(), name)), [Some("web".to_string()), None, None, None]);
        assert_eq!(root(run.imports_without_packages(), "club"), None);
    }

    #[test]
    #[should_panic(expected = "the list of plugins has no Rust")]
    fn a_language_that_is_in_no_list_is_a_mistake() {
        let (mut model, plugins) = (Model::default(), plugin_facts());
        model.list_files([]);
        Run::new(RunFacts { model: &model, files: &[], packages: &[], plugins: &plugins }, &[]).hooks(Language::Rust);
    }
}
