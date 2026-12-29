//! Classes and modules by the full path of their constant, where a language looks constants up in the scopes around them.

use crate::context::Told;
use crate::groups::add_once;
use crate::languages::same_type_space;
use crate::name_set::NameSet;
use crate::shape::begins_at;
use crate::tables::{ClassAt, TypePathDecl, TypeRef};
use crate::{ClassIndex, Cx, Res};
use link_api::{ByText, LexicalPath, NumberMap, NumberTable, PerFile, Run, Text};
use link_shared::only;
use model::{said, says, ClassInfo, ClassInfoMixinsKind, FileAnalysis, FileId, Language, ManifestFactsHas};
use std::cell::{OnceCell, RefCell};
use std::cmp::Reverse;
use std::rc::Rc;

type TypePaths = NumberTable<Text, Vec<TypePathDecl>>;

/// How many classes and modules one is followed to.
const MAX_ANCESTOR_PATHS: usize = 200;

#[derive(Default)]
pub(crate) struct Known {
    paths: OnceCell<TypePaths>,
    /// Of a class whose ancestors are still being read: those that are known by then.
    ancestors: RefCell<NumberMap<Text, Rc<[Text]>>>,
    /// Every name of those paths.
    names: OnceCell<NameSet>,
    /// The paths of the classes of a file, the longest first.
    opened: PerFile<Box<[Text]>>,
}

impl<'r> Cx<'r, '_> {
    /// Every class of such a language by its path (`buildTypePaths`). Made once.
    // port: src/core/symbol-linker.ts#buildTypePaths@24aa93426b8b
    pub(crate) fn type_paths(self) -> Res<&'r TypePaths> {
        let run = self.run;
        link_api::once_or_try(&self.caches.lookup.constants.paths, || {
            let mut paths = TypePaths::default();
            for file in run.files() {
                let Some(path_of) = lexical_path_of(run, file.language)? else { continue };
                let classes = file.classes.of(run.model());
                for (id, class) in file.classes.ids().zip(classes) {
                    let path = run.texts.keep(&path_of(class, classes, run));
                    paths.push(path, TypePathDecl { file: file.file_path, name: run.class_name(class), line: Some(class.line), class: id });
                }
            }
            Ok(paths)
        })
    }

    /// Whether the name is one of the path of some class or module that is declared in such a language.
    // port: src/core/symbol-linker.ts#projectConstantNames@28a67b5c018c
    pub(crate) fn is_project_constant(self, name: Text) -> Res<bool> {
        let texts = &self.run.texts;
        let names = link_api::once_or_try(&self.caches.lookup.constants.names, || -> Res<NameSet> {
            let steps = self.type_paths()?.rows().iter().flat_map(|(path, _)| texts.get(*path).split("::"));
            Ok(steps.filter(|step| !step.is_empty()).map(|step| texts.keep(step)).collect())
        })?;
        Ok(names.contains(name))
    }

    /// The class that `written` means in the file by its scopes (`lexicalPathIn`). [`Told::Nothing`]: none, or several.
    /// [`Told::Unsaid`]: the rule does not hold for the text or for the language.
    // port: src/core/symbol-linker.ts#lexicalPathIn@012da538de6a
    pub(crate) fn lexical_path(self, written: &str, file: FileId, project: Text, class_at: &ClassAt) -> Res<Told<TypeRef>> {
        let run = self.run;
        if !written.contains("::") || run.ask(run.language_of(file)).lexical_constants().is_none() {
            return Ok(Told::Unsaid);
        }
        let path = written.strip_prefix("::").unwrap_or(written);
        let scopes = if path.len() < written.len() { &[][..] } else { self.opened_paths(file)? };
        for scope in scopes.iter().chain([&Text::EMPTY]) {
            let declared = if *scope == Text::EMPTY { self.declared_at(path)? } else { self.declared_at(&within(run.texts.get(*scope), path))? };
            let declared: Vec<TypePathDecl> = declared.iter().filter(|one| same_type_space(run, file, one.file)).copied().collect();
            if declared.is_empty() {
                continue;
            }
            let own: Vec<TypePathDecl> = declared.iter().filter(|one| Text::from(run.analysis(one.file).project_id) == project).copied().collect();
            let stated = declaring_parts(self, if own.is_empty() { &declared } else { &own });
            let name = stated[0].name;
            if stated.iter().any(|one| one.name != name) {
                return Ok(Told::Nothing);
            }
            let mut files: Vec<FileId> = Vec::new();
            for one in &stated {
                add_once(&mut files, one.file);
            }
            let Some(picked) = self.pick_definition(name, &files, file, class_at, None)? else { return Ok(Told::Nothing) };
            // Where the file declares the name twice it is the one at this path, unless both are.
            let twin = if self.twins(picked).has(name) { self.twin_at_path(&stated, picked, name) } else { None };
            return Ok(Told::Is(TypeRef { name: twin.map_or(name, |twin| self.twins(picked).class_key_in(run, twin)), file: picked }));
        }
        Ok(Told::Nothing)
    }

    /// The paths of the classes of the file, those with the most names first and each once.
    pub(crate) fn opened_paths(self, file: FileId) -> Res<&'r [Text]> {
        let run = self.run;
        let opened = self.caches.lookup.constants.opened.of_or_try(self.run, file, || -> Res<Box<[Text]>> {
            let file = run.analysis(file);
            let Some(path_of) = lexical_path_of(run, file.language)? else { return Ok(Box::default()) };
            let classes = file.classes.of(run.model());
            let mut paths: NumberTable<Text, ()> = NumberTable::default();
            for class in classes {
                paths.set(run.texts.keep(&path_of(class, classes, run)), ());
            }
            let mut paths: Vec<Text> = paths.rows().iter().map(|(path, ())| *path).collect();
            paths.sort_by_key(|path| Reverse(run.texts.get(*path).split("::").count()));
            Ok(paths.into())
        })?;
        Ok(opened)
    }

    fn declared_at(self, path: &str) -> Res<&'r [TypePathDecl]> {
        Ok(self.type_paths()?.get_text(&self.run.texts, path).map_or(&[], Vec::as_slice))
    }

    /// The one class of the name that the file declares at the path; `None` where it declares none there or two.
    // port: src/core/symbol-linker.ts#twinAtPath@e078108bf7e7
    pub(crate) fn twin_at_path(self, declared: &[TypePathDecl], file: FileId, name: Text) -> Option<&'r ClassInfo> {
        let line = only(declared.iter().filter(|one| one.file == file && one.name == name))?.line?;
        let mut classes = self.run.analysis(file).classes.of(self.run.model()).iter();
        classes.find(|class| self.run.class_name(class) == name && class.line == line)
    }

    /// The path of the class and those of what it descends from or mixes in, its own first (`ancestorPathsOf`). Kept by the
    /// path alone, as the TypeScript does. Asked while these very ancestors are read it gives those that are read by then.
    // port: src/core/symbol-linker.ts#ancestorPathsOf@e37b756e5078
    pub(crate) fn ancestor_paths_of(self, language: Language, path: Text) -> Res<Rc<[Text]>> {
        let run = self.run;
        let known = &self.caches.lookup.constants.ancestors;
        if let Some(known) = known.borrow().get(&path) {
            return Ok(known.clone());
        }
        let lexical = run.ask(language).lexical_constants();
        let Some(nesting_at) = lexical.map(|lexical| lexical.nesting()).transpose()?.flatten() else { return Ok([path].into()) };
        let paths = self.type_paths()?;
        let is_path = |path: &str| run.texts.find(path).filter(|path| paths.contains(*path));
        let mut seen = vec![path];
        let mut next = 0;
        known.borrow_mut().insert(path, [path].into());
        while let Some(at) = seen.get(next).copied() {
            next += 1;
            for declared in paths.get(at).into_iter().flatten() {
                let class = declared.class.of(run.model());
                let nesting = nesting_at(run.analysis(declared.file).classes.of(run.model()), class.line, run);
                let base = said(class.extends).map(|base| self.superclass_path(language, run.text(base), &nesting, run.texts.get(at)));
                let base = base.transpose()?.flatten();
                let mixed = class.mixins(run.model()).unwrap_or_default().of(run.model()).iter().filter(|mixin| mixin.kind != ClassInfoMixinsKind::Extend);
                let mixed = mixed.filter_map(|mixin| constant_paths(run.text(mixin.name), &nesting).find_map(|path| is_path(&path)));
                for found in base.into_iter().chain(mixed) {
                    if found != Text::EMPTY && seen.len() < MAX_ANCESTOR_PATHS && !seen.contains(&found) {
                        seen.push(found);
                        known.borrow_mut().insert(path, seen[..].into());
                    }
                }
            }
        }
        Ok(seen.into())
    }

    /// Whether the class declared at `ancestor` is one that the class at `path` descends from or mixes in, each name looked up
    /// from where it is written. No class is its own ancestor.
    // port: src/core/symbol-linker.ts#isAncestorAt@5879a87c30cf
    pub(crate) fn is_ancestor_at(self, language: Language, path: Text, ancestor: Text) -> Res<bool> {
        Ok(path != ancestor && self.ancestor_paths_of(language, path)?.contains(&ancestor))
    }

    /// The path that the superclass of the class at `at` names. It is read outside that class and never means it (`class
    /// Scope < Scope` in `PlayerPolicy < BasePolicy` extends `BasePolicy::Scope`).
    // port: src/core/symbol-linker.ts#superclassPath@c0c480a24756
    pub(crate) fn superclass_path(self, language: Language, written: &str, nesting: &[String], at: &str) -> Res<Option<Text>> {
        let outside = |path: &str| !begins_at(path, at, "::");
        let around: Vec<&str> = nesting.iter().map(String::as_str).filter(|path| outside(path)).collect();
        self.constant_from(language, model::trim(written), &around, &outside)
    }

    /// The path of a declared class or module that `written` names under the namespaces `nesting`, the innermost first: in one
    /// of them, then in what the innermost one inherits or mixes in, then at the top. Only one that `accepts` holds for.
    // port: src/core/symbol-linker.ts#constantFrom@20e2be82dfa2
    pub(crate) fn constant_from(self, language: Language, written: &str, nesting: &[&str], accepts: &dyn Fn(&str) -> bool) -> Res<Option<Text>> {
        let (texts, paths) = (&self.run.texts, self.type_paths()?);
        self.constant_where(language, written, nesting, &|path| texts.find(path).filter(|found| paths.contains(*found) && accepts(path)))
    }

    /// The type that is named at the line, from the top (`::League::Transfer`), where the language looks constants up by their
    /// scopes and a class of the project is meant. Else the name as it is written.
    // port: src/core/symbol-linker.ts#constantInScope@d791bf1b9d7f
    pub(crate) fn constant_in_scope(self, file: FileId, line: u32, written: Text) -> Res<Text> {
        let (run, language) = (self.run, self.run.language_of(file));
        if !run.gives(language, ManifestFactsHas::LexicalConstants) {
            return Ok(written);
        }
        let nesting = self.nesting_at(file, line)?;
        let nesting: Vec<&str> = nesting.iter().map(String::as_str).collect();
        let found = self.constant_from(language, run.texts.get(written), &nesting, &|_| true)?;
        Ok(found.map_or(written, |path| run.texts.keep(&["::", run.texts.get(path)].concat())))
    }

    /// The same among the paths that `declared` knows, whatever they are.
    pub(crate) fn constant_where(self, language: Language, written: &str, nesting: &[&str], declared: &dyn Fn(&str) -> Option<Text>) -> Res<Option<Text>> {
        let texts = &self.run.texts;
        let Some(top) = written.strip_prefix("::") else {
            if let Some(found) = nesting.iter().find_map(|scope| declared(&within(scope, written))) {
                return Ok(Some(found));
            }
            if let Some(innermost) = nesting.first().filter(|scope| !scope.is_empty()) {
                let inherited = self.ancestor_paths_of(language, texts.keep(innermost))?;
                if let Some(found) = inherited.iter().find_map(|scope| declared(&within(texts.get(*scope), written))) {
                    return Ok(Some(found));
                }
            }
            return Ok(declared(written));
        };
        Ok(declared(top))
    }

    /// The class that a bare name of several files means in the body at `line`, where constants are looked up by the scopes
    /// around them (`Removed` in `class Version` is `Version::Removed`). `None` where none is declared there, or where two
    /// files declare it: the look-up by name decides.
    // port: src/core/symbol-linker.ts#constantRefIn@48abde887dba
    pub(crate) fn constant_ref_in(self, classes: ClassIndex, name: Text, importer: &FileAnalysis, line: u32) -> Res<Option<TypeRef>> {
        let run = self.run;
        if classes.files.of(name).len() < 2 || run.texts.get(name).contains("::") {
            return Ok(None);
        }
        let Some(lexical) = run.ask(importer.language).lexical_constants() else { return Ok(None) };
        let Some(nesting) = lexical.nesting()? else { return Ok(None) };
        let nesting = nesting(importer.classes.of(run.model()), line, run);
        let scopes: Vec<&str> = nesting.iter().map(String::as_str).collect();
        let Some(found) = self.constant_from(importer.language, run.texts.get(name), &scopes, &|_| true)? else { return Ok(None) };
        let found = ["::", run.texts.get(found)].concat();
        Ok(self.lexical_path(&found, importer.file_path, importer.project_id.into(), classes.at)?.known())
    }
}

/// How the language spells the path of a class, where it looks constants up so.
pub(crate) fn lexical_path_of(run: &Run, language: Language) -> Res<Option<LexicalPath>> {
    let lexical = run.ask(language).lexical_constants();
    Ok(lexical.map(|lexical| lexical.path_of()).transpose()?.flatten())
}

fn within(scope: &str, path: &str) -> String {
    [scope, "::", path].concat()
}

/// The paths that a constant may name under the namespaces, the innermost first, then at the top.
// port: src/core/symbol-linker.ts#constantPaths@46d9dae25588
fn constant_paths<'w>(written: &'w str, nesting: &'w [String]) -> impl Iterator<Item = String> + 'w {
    let top = written.strip_prefix("::");
    let around = nesting.iter().filter(move |_| top.is_none()).map(move |scope| within(scope, written));
    around.chain([top.unwrap_or(written).to_string()])
}

/// The declarations that state something of their class, all of them where none does (`declaringParts`): `class Draw` around
/// `class Round` in a file of its own opens the class only to nest that one.
// port: src/core/symbol-linker.ts#declaringParts@b998cf9353ae
pub(crate) fn declaring_parts(cx: Cx, declared: &[TypePathDecl]) -> Vec<TypePathDecl> {
    let model = cx.run.model();
    let states = |one: &&TypePathDecl| {
        let class = one.class.of(model);
        says(class.extends) || class.mixins(model).is_some_and(|mixins| !mixins.is_empty()) || !class.methods.is_empty() || !class.properties.is_empty()
    };
    let stated: Vec<TypePathDecl> = declared.iter().filter(states).copied().collect();
    if stated.is_empty() {
        declared.to_vec()
    } else {
        stated
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_run, Given};
    use link_api::{Hooks, Lexical};

    /// A class goes by its name as it is written, and the names of the classes around a line are open there.
    static HOOKS: Hooks = Hooks {
        lexical_constants: &Lexical {
            path_of: Some(|class, _, run| run.texts.get(run.class_name(class)).to_string()),
            nesting: Some(|classes, line, run| {
                let open = classes.iter().rev().filter(|class| class.line <= line && line <= class.end_line);
                open.map(|class| run.texts.get(run.class_name(class)).to_string()).collect()
            }),
        },
        ..Hooks::NONE
    };

    fn with_files<T>(files: &[(&str, &str)], ask: impl FnOnce(Cx) -> T) -> T {
        with_run(Given { language: "ruby", hooks: &HOOKS, stated: r#""has":{"lexicalConstants":true}"#, files, ..Given::default() }, ask)
    }

    const FILES: [(&str, &str); 4] = [
        (
            "cup/side.rb",
            r#""projectId":"cup","classes":[{"name":"Cup","line":1,"endLine":20},{"name":"Cup::Side","line":2,"endLine":9,"extends":"Base","methods":[{"name":"play","line":3}]}]"#,
        ),
        ("league/side.rb", r#""projectId":"league","classes":[{"name":"Cup::Side","line":1,"endLine":9,"methods":[{"name":"play","line":3}]}]"#),
        (
            "league/base.rb",
            r#""projectId":"league","classes":[{"name":"Base","line":1,"endLine":9,"mixins":[{"name":"Kit","kind":"include"},{"name":"Badge","kind":"extend"}]},{"name":"Cup::Base","line":11,"endLine":19,"extends":"::Base"}]"#,
        ),
        (
            "league/kit.rb",
            r#""projectId":"league","classes":[{"name":"Kit","line":1,"endLine":9},{"name":"Badge","line":11,"endLine":12},{"name":"Base::Seat","line":14,"endLine":15}]"#,
        ),
    ];

    #[test]
    fn a_path_has_every_class_that_is_declared_at_it() {
        with_files(&FILES, |cx| {
            let rows = cx.type_paths().unwrap().rows();
            let rows: Vec<_> =
                rows.iter().map(|(path, declared)| (cx.run.texts.get(*path), declared.iter().map(|one| cx.run.path(one.file)).collect::<Vec<_>>())).collect();
            assert_eq!(rows[..2], [("Cup", vec!["cup/side.rb"]), ("Cup::Side", vec!["cup/side.rb", "league/side.rb"])]);
            assert_eq!(rows.len(), 7);
        });
        with_run(Given { files: &FILES, ..Given::default() }, |cx| assert!(cx.type_paths().unwrap().rows().is_empty(), "the language looks nothing up so"));
    }

    #[test]
    fn a_constant_of_the_project_is_one_name_of_a_path_of_a_class() {
        let known = |name: &str| with_files(&FILES, |cx| cx.is_project_constant(cx.name(name)).unwrap());
        assert_eq!(["Cup", "Side", "Base", "Seat"].map(known), [true; 4]);
        assert_eq!(["Nobody", "Cup::Side", ""].map(known), [false; 3]);
    }

    #[test]
    fn a_path_is_looked_up_in_the_scopes_of_the_file() {
        let meant = |written: &str, from: &str, project: &str| {
            with_files(&FILES, |cx| match cx.lexical_path(written, cx.file_of(from), cx.name(project), &cx.tables.class_at).unwrap() {
                Told::Is(found) => format!("{} {}", cx.run.path(found.file), cx.run.texts.get(found.name)),
                Told::Nothing => "nothing".to_string(),
                Told::Unsaid => "unsaid".to_string(),
            })
        };
        assert_eq!(meant("Side", "cup/side.rb", "cup"), "unsaid", "no path");
        assert_eq!(meant("Cup::Side", "league/kit.rb", "cup"), "cup/side.rb Cup::Side", "the one of the project");
        assert_eq!(meant("Cup::Side", "league/kit.rb", "league"), "league/side.rb Cup::Side");
        assert_eq!(meant("Cup::Side", "league/kit.rb", "other"), "league/side.rb Cup::Side", "the closest where the project has none");
        assert_eq!([meant("::Side", "cup/side.rb", "cup"), meant("::Cup", "cup/side.rb", "cup")], ["nothing", "cup/side.rb Cup"], "from the top alone");
        assert_eq!(meant("::Base::Seat", "cup/side.rb", "cup"), "league/kit.rb Base::Seat");
        assert_eq!(meant("Nobody::Side", "cup/side.rb", "cup"), "nothing");
        with_run(Given { files: &FILES, ..Given::default() }, |cx| {
            assert!(matches!(cx.lexical_path("Cup::Side", cx.file_of("cup/side.rb"), Text::EMPTY, &cx.tables.class_at), Ok(Told::Unsaid)));
        });
    }

    #[test]
    fn a_type_goes_by_the_name_that_its_file_declares_it_under() {
        // `Seat` and `Side` stand alone in no fact.
        let files = [&FILES[..], &[("away/gate.rb", r#""classes":[{"name":"Away:::Gate","line":1,"endLine":2}]"#)]].concat();
        let declared = |file: &str, written: &str| {
            with_files(&files, |cx| {
                let name = cx.declared_type_name(cx.file_of(file), cx.name(written)).unwrap();
                cx.run.texts.get(name).to_string()
            })
        };
        assert_eq!(declared("league/kit.rb", "::Base::Seat"), "Base::Seat");
        assert_eq!(declared("cup/side.rb", "::Cup::Side"), "Cup::Side");
        assert_eq!(declared("league/base.rb", "::Base::Seat"), "::Base::Seat", "another file declares it");
        assert_eq!(declared("away/gate.rb", "::Away:::Gate"), "Away:::Gate", "the last part is `:Gate`");
    }

    #[test]
    fn a_class_that_its_file_declares_twice_goes_by_its_own_key() {
        // Two classes of one name at two paths: the hook of the test tells them by their end.
        static BY_END: Hooks = Hooks {
            lexical_constants: &Lexical {
                path_of: Some(|class, _, run| format!("{}::{}", if class.end_line > 10 { "Away" } else { "Home" }, run.texts.get(run.class_name(class)))),
                nesting: Some(|_, _, _| Vec::new()),
            },
            ..Hooks::NONE
        };
        let files = [("kit.rb", r#""classes":[{"name":"Kit","line":1,"endLine":2},{"name":"Kit","line":11,"endLine":12}]"#), ("a.rb", "")];
        with_run(Given { language: "ruby", hooks: &BY_END, stated: r#""has":{"lexicalConstants":true}"#, files: &files, ..Given::default() }, |cx| {
            let Told::Is(found) = cx.lexical_path("Away::Kit", cx.file_of("a.rb"), Text::EMPTY, &cx.tables.class_at).unwrap() else { panic!("it is declared") };
            assert_eq!(cx.run.texts.get(found.name), "Kit@L11");
        });
    }

    fn texts(cx: Cx, found: &[Text]) -> Vec<String> {
        found.iter().map(|path| cx.run.texts.get(*path).to_string()).collect()
    }

    #[test]
    fn a_class_descends_from_what_its_bases_name_where_they_are_written() {
        with_files(&FILES, |cx| {
            let of = |path: &str| texts(cx, &cx.ancestor_paths_of(Language::Ruby, cx.name(path)).unwrap());
            assert_eq!(
                of("Cup::Side"),
                ["Cup::Side", "Cup::Base", "Base", "Kit"],
                "in `Cup` it is `Cup::Base`; what a class extends itself with is no ancestor"
            );
            assert_eq!(of("Cup::Base"), ["Cup::Base", "Base", "Kit"]);
            assert_eq!(of("Nobody"), ["Nobody"]);
            let is = |path: &str, ancestor: &str| cx.is_ancestor_at(Language::Ruby, cx.name(path), cx.name(ancestor)).unwrap();
            assert!(is("Cup::Side", "Base") && !is("Base", "Cup::Side") && !is("Cup::Side", "Cup::Side"));
        });
        with_run(Given { files: &FILES, ..Given::default() }, |cx| {
            assert_eq!(texts(cx, &cx.ancestor_paths_of(Language::Go, cx.name("Cup::Side")).unwrap()), ["Cup::Side"]);
        });
    }

    #[test]
    fn a_circle_of_bases_ends_and_a_class_is_no_base_of_itself() {
        let circle = r#""classes":[{"name":"Home","line":1,"endLine":2,"extends":"Away"},{"name":"Away","line":3,"endLine":4,"extends":"Home"},{"name":"Policy","line":5,"endLine":9},{"name":"Policy::Scope","line":6,"endLine":8,"extends":"Scope"},{"name":"Scope","line":11,"endLine":12}]"#;
        with_files(&[("a.rb", circle)], |cx| {
            let of = |path: &str| texts(cx, &cx.ancestor_paths_of(Language::Ruby, cx.name(path)).unwrap());
            assert_eq!([of("Home"), of("Away"), of("Policy::Scope")], [vec!["Home", "Away"], vec!["Away", "Home"], vec!["Policy::Scope", "Scope"]]);
        });
    }

    #[test]
    fn a_constant_is_looked_up_around_then_in_what_is_inherited_then_at_the_top() {
        with_files(&FILES, |cx| {
            let of = |written: &str, nesting: &[&str], accepts: &dyn Fn(&str) -> bool| {
                cx.constant_from(Language::Ruby, written, nesting, accepts).unwrap().map_or("none", |path| cx.run.texts.get(path))
            };
            let any = |_: &str| true;
            assert_eq!([of("Side", &["Cup"], &any), of("Side", &[], &any), of("Kit", &["Cup"], &any)], ["Cup::Side", "none", "Kit"]);
            assert_eq!(of("Seat", &["Cup::Side", "Cup"], &any), "Base::Seat", "`Cup::Side` inherits it");
            assert_eq!([of("::Base", &["Cup"], &any), of("Base", &["Cup"], &any)], ["Base", "Cup::Base"]);
            assert_eq!([of("Base", &["Cup"], &|path| path != "Cup::Base"), of("Base", &["Cup"], &|_| false)], ["Base", "none"]);
        });
    }

    #[test]
    fn a_constant_at_a_line_is_said_from_the_top() {
        let at = |cx: Cx, path: &str, line: u32, written: &str| {
            let found = cx.constant_in_scope(cx.file_of(path), line, cx.name(written)).unwrap();
            cx.run.texts.get(found).to_string()
        };
        with_files(&FILES, |cx| {
            assert_eq!([at(cx, "cup/side.rb", 1, "Side"), at(cx, "cup/side.rb", 1, "Kit")], ["::Cup::Side", "::Kit"]);
            assert_eq!([at(cx, "league/kit.rb", 5, "Side"), at(cx, "cup/side.rb", 1, "::Kit")], ["Side", "::Kit"], "no class of the project is at that path");
        });
        with_run(Given { files: &FILES, ..Given::default() }, |cx| assert_eq!(at(cx, "cup/side.rb", 1, "Side"), "Side"));
    }

    #[test]
    fn a_class_that_is_only_opened_declares_nothing_beside_one_that_states_something() {
        with_files(&FILES, |cx| {
            let stated = |path: &str| {
                let declared = &cx.type_paths().unwrap().get(cx.name(path)).unwrap()[..];
                declaring_parts(cx, declared).len()
            };
            assert_eq!([stated("Cup"), stated("Cup::Side")], [1, 2]);
        });
        let opened =
            [("a.rb", r#""classes":[{"name":"Draw","line":1}]"#), ("b.rb", r#""classes":[{"name":"Draw","line":1,"properties":[{"name":"rounds"}]}]"#)];
        with_files(&opened, |cx| {
            let declared = &cx.type_paths().unwrap().get(cx.name("Draw")).unwrap()[..];
            assert_eq!(declaring_parts(cx, declared).iter().map(|one| cx.run.path(one.file)).collect::<Vec<_>>(), ["b.rb"]);
        });
    }
}
