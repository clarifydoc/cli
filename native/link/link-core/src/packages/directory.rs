//! The directory that an import names where imports name directories (`src/core/import-directories.ts`), and the patches,
//! which are found before the first table (`src/core/class-namespaces.ts` has the other half of them).

use crate::context::Told;
use crate::{Cx, Res};
use link_api::{Cached, ImportedDirectory, NumberMap, Package, Patch, Run, Text};
use link_shared::dir_of;
use model::{said, says, ClassInfo, FileAnalysis, FileId, ImportInfo, Key, Language, ManifestFactsHas};

/// `packageDirectory`: what `buildImportDirectoryResolver` gives. It is asked with the source of an import, or a path the
/// code writes, and the file that says it.
#[derive(Default)]
pub struct ImportDirectory {
    /// Every directory that holds an analyzed file, with the first one.
    first_file: NumberMap<Text, FileId>,
    /// Those below the root by their last name, in the order of their first files.
    by_name: NumberMap<Text, Vec<Text>>,
}

/// What the import directory was asked, by who asks and the source.
#[derive(Default)]
pub(super) struct Asked {
    /// By the sub-project: where no rule of the language settles it, all of its files get the same answer.
    trailing: Cached<(Text, Text), Option<Text>>,
    exact: Cached<(FileId, Text), Told<Text>>,
    certain: Cached<(FileId, Text), Told<Text>>,
}

/// It is made before the patches, so it reads the records themselves and no name that a patch may change.
// port: src/core/import-directories.ts#buildImportDirectoryResolver@f0717e6f9730
pub(crate) fn build(cx: Cx) -> Res<ImportDirectory> {
    let texts = &cx.run.texts;
    let mut directories = ImportDirectory::default();
    for file in cx.run.files() {
        let path = dir_of(cx.run.path(file.file_path));
        let dir = texts.keep(path);
        if directories.first_file.contains_key(&dir) {
            continue;
        }
        directories.first_file.insert(dir, file.file_path);
        if !path.is_empty() {
            directories.by_name.entry(texts.keep(last_name(path))).or_default().push(dir);
        }
    }
    Ok(directories)
}

fn last_name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or_default()
}

/// A directory whose last names are those of the import.
#[derive(Clone, Copy)]
struct Agreeing {
    dir: Text,
    /// How many of the last names agree.
    names: usize,
    /// Two names say where it is, and so does the whole path. One name alone does not.
    anchored: bool,
}

impl ImportDirectory {
    /// The call itself: the directory, by any of the rules. The packages of the language settle it where they can. Else it is
    /// the directory whose path ends with the longest run of the last names of the import, or with one name alone the only
    /// one in the sub-project. Between two that fit alike there is none.
    pub fn of(&self, cx: Cx, source: &str, from: FileId) -> Res<Option<Text>> {
        Ok(match self.exact(cx, source, from)? {
            Told::Is(dir) => Some(dir),
            Told::Nothing => None,
            Told::Unsaid => {
                let project = cx.run.analysis(from).project_id.into();
                let asked = &cx.caches.packages.directory.trailing;
                asked.get_or((project, cx.run.texts.keep(source)), || self.by_last_names(cx.run, source, project))
            }
        })
    }

    fn by_last_names(&self, run: &Run, source: &str, project: Text) -> Option<Text> {
        let names: Vec<&str> = source.split(['/', '\\', '.', ':']).filter(|name| !name.is_empty()).collect();
        let named = self.by_name.get(&run.texts.find(names.last()?)?)?;
        let agreeing: Vec<Agreeing> = named.iter().map(|dir| agreeing(run, *dir, &names)).collect();
        let most = agreeing.iter().filter(|one| one.anchored).map(|one| one.names).max();
        let fitting: Vec<&Agreeing> = agreeing.iter().filter(|one| most.is_none_or(|most| one.anchored && one.names == most)).collect();
        if let (Some(_), [one]) = (most, &fitting[..]) {
            return Some(one.dir);
        }
        let project_of = |dir: Text| self.first_file.get(&dir).map(|file| Text::from(run.analysis(*file).project_id));
        let mut own = fitting.iter().filter(|one| project_of(one.dir) == Some(project));
        own.next().filter(|_| own.next().is_none()).map(|one| one.dir)
    }

    /// `.exact`: what the packages of the language say.
    pub fn exact(&self, cx: Cx, source: &str, from: FileId) -> Res<Told<Text>> {
        let run = cx.run;
        if !has(run, run.language_of(from), ManifestFactsHas::PackageDirectory) {
            return Ok(Told::Unsaid);
        }
        let asked = &cx.caches.packages.directory.exact;
        asked.get_or_try((from, run.texts.keep(source)), || self.by_packages(run, source, from, run.packages_of(run.language_of(from)).collect()))
    }

    /// `.certain`: the same, where it does not hang on which of two packages of one name comes first.
    pub fn certain(&self, cx: Cx, source: &str, from: FileId) -> Res<Told<Text>> {
        let told = self.exact(cx, source, from)?;
        let Told::Is(dir) = told else { return Ok(told) };
        let run = cx.run;
        cx.caches.packages.directory.certain.get_or_try((from, run.texts.keep(source)), || {
            // The rule takes the first of the list between two that fit alike.
            let mut last_first: Vec<&Package> = run.packages_of(run.language_of(from)).collect();
            last_first.reverse();
            let other = self.by_packages(run, source, from, last_first)?;
            Ok(if other == Told::Is(dir) { told } else { Told::Unsaid })
        })
    }

    /// A package of the repository whose directory holds no analyzed file (a build writes it) is not foreign: the last names
    /// may still find what it is written from.
    fn by_packages(&self, run: &Run, source: &str, from: FileId, packages: Vec<&Package>) -> Res<Told<Text>> {
        let known = |dir: &str| run.texts.find(dir).filter(|dir| self.first_file.contains_key(dir));
        let Some(rule) = run.ask(run.language_of(from)).package_directory()? else { return Ok(Told::Unsaid) };
        Ok(match rule(run.path(from), source, &packages, &|dir| known(dir).is_some()) {
            ImportedDirectory::Unknown => Told::Unsaid,
            ImportedDirectory::Outside => Told::Nothing,
            ImportedDirectory::At(dir) => known(&dir).map_or(Told::Unsaid, Told::Is),
        })
    }
}

fn agreeing(run: &Run, dir: Text, names: &[&str]) -> Agreeing {
    let path = run.texts.get(dir);
    let agree = path.rsplit('/').zip(names.iter().rev()).take_while(|(own, name)| own == *name).count();
    Agreeing { dir, names: agree, anchored: agree >= 2 || agree == path.split('/').count() }
}

pub(super) fn has(run: &Run, language: Language, hook: ManifestFactsHas) -> bool {
    run.facts_for(language).is_some_and(|facts| facts.has.get(run.model(), hook).is_some())
}

/// `narrowedImportBindings`: the first half of the patches. An import that may bind several names, as its path spells them,
/// binds the one that the files of its directory state as their package.
// port: src/core/import-directories.ts#narrowedImportBindings@25006a36f037
pub(crate) fn narrowed_import_bindings(cx: Cx) -> Res<Vec<Patch>> {
    let Cx { run, tables, .. } = cx;
    let stated = run.files().iter().filter_map(|file| Some((file, said(file.package_clause(run.model()))?)));
    let mut clauses: NumberMap<Text, Vec<&str>> = NumberMap::default();
    let mut none = true;
    for (file, clause) in stated {
        none = false;
        let (known, clause) = (clauses.entry(run.texts.keep(dir_of(run.path(file.file_path)))).or_default(), run.text(clause));
        if !known.contains(&clause) {
            known.push(clause);
        }
    }
    if none {
        return Ok(Vec::new());
    }
    let mut narrowed = Vec::new();
    for file in run.files() {
        if !has(run, file.language, ManifestFactsHas::ImportBindingNames) {
            continue;
        }
        let Some(narrow) = run.ask(file.language).import_binding_names()? else { continue };
        for (place, import) in file.imports.of(run.model()).iter().enumerate() {
            if import.specifiers.len() < 2 || import.in_scope.is_some() {
                continue;
            }
            let Told::Is(dir) = tables.import_directory.exact(cx, run.text(import.source), file.file_path)? else { continue };
            let Some(clauses) = clauses.get(&dir) else { continue };
            let read: Vec<&str> = import.specifiers.of(run.model()).iter().map(|name| run.text(*name)).collect();
            let Some(names) = narrow(&read, clauses).filter(|names| !names.is_empty() && **names != *read) else { continue };
            let specifiers = names.iter().map(|name| run.texts.keep(name)).collect();
            narrowed.push(Patch::Import { file: file.file_path, import: place as u32, specifiers });
        }
    }
    Ok(narrowed)
}

/// The classes of one name in one language that are declared, and not only added to.
#[derive(Default)]
struct Declared {
    /// Each once; empty for a class outside of every namespace.
    namespaces: Vec<Text>,
    /// The files that declare one in a namespace, each with it.
    declarers: Vec<(FileId, Text)>,
}

/// `namespacedPartPlaces`: the other half. A part written outside of its class (`void Away::Club::play() {`) in a file that
/// only includes the header with `namespace Away { class Club … }` has its whole path as its name: the file alone cannot
/// tell a namespace from a class around it. Where no class of that path is declared and the first names are the namespace
/// of a class with the other names, it is a part of that class. One written without a path belongs to the class of the
/// namespace that the file opens.
// port: src/core/class-namespaces.ts#namespacedPartPlaces@9d84ca9c2412
pub(crate) fn namespaced_part_places(cx: Cx) -> Res<Vec<Patch>> {
    let run = cx.run;
    let none = run.texts.keep("");
    let of_class = |class: &ClassInfo| class.namespace.map_or(none, Text::from);
    let classes = |file: &FileAnalysis| file.classes.of(run.model());
    if !run.files().iter().flat_map(classes).any(|class| says(class.namespace)) {
        return Ok(Vec::new());
    }
    let mut declared: NumberMap<(Language, Text), Declared> = NumberMap::default();
    for file in run.files() {
        for class in classes(file).iter().filter(|class| class.extension.is_none()) {
            let (known, namespace) = (declared.entry((file.language, class.name.into())).or_default(), of_class(class));
            if !known.namespaces.contains(&namespace) {
                known.namespaces.push(namespace);
            }
            if namespace != none {
                known.declarers.push((file.file_path, namespace));
            }
        }
    }
    let mut places = Vec::new();
    for file in run.files() {
        let mut scope = None;
        for (at, class) in classes(file).iter().enumerate().filter(|(_, class)| class.extension.is_some()) {
            let name = Text::from(class.name);
            let known = declared.get(&(file.language, name));
            let place = if run.text(class.name).contains("::") {
                let namespaces = |name: &str| run.texts.find(name).and_then(|name| declared.get(&(file.language, name)));
                known.is_none().then(|| namespace_placement(run, class, namespaces)).flatten()
            } else if says(class.namespace) {
                None
            } else {
                let scope = scope.get_or_insert_with(|| FileScope::of(run, file));
                known
                    .filter(|known| !known.namespaces.contains(&none))
                    .and_then(|known| bare_extension_namespace(run, scope, name, known))
                    .map(|namespace| (name, namespace))
            };
            if let Some((name, namespace)) = place {
                places.push(Patch::Class { file: file.file_path, class: at as u32, name, namespace });
            }
        }
    }
    Ok(places)
}

/// The shortest name first: `A::B::Club` is `Club` of `A::B` before it is `B::Club` of `A`.
// port: src/core/class-namespaces.ts#namespacePlacement@d9c821bec0b8
fn namespace_placement<'d>(run: &Run, class: &ClassInfo, declared: impl Fn(&str) -> Option<&'d Declared>) -> Option<(Text, Text)> {
    let path = run.text(class.name);
    let places: Vec<_> = path.match_indices("::").collect();
    places.into_iter().rev().find_map(|(at, between)| {
        let (written, name) = (&path[..at], &path[at + between.len()..]);
        let namespaces = &declared(name)?.namespaces;
        // Inside a namespace the path goes on from it (`namespace League { void Away::Club::play() {} }`), or from the top.
        let within = class.namespace.map(|own| run.text(own)).filter(|own| !own.is_empty()).map(|own| [own, between, written].concat());
        let candidates = within.as_deref().into_iter().chain([written]).filter(|namespace| !namespace.is_empty());
        let found = candidates.filter_map(|namespace| run.texts.find(namespace)).find(|namespace| namespaces.contains(namespace))?;
        Some((run.texts.keep(name), found))
    })
}

/// The name of a file without its directory and its ending. A name that begins with its only point has no ending.
// port: src/core/class-namespaces.ts#fileStem@9462d320021e
fn file_stem(path: &str) -> &str {
    let name = last_name(path);
    name.rfind('.').filter(|point| *point > 0).map_or(name, |point| &name[..point])
}

/// What a file includes and opens.
struct FileScope<'r> {
    /// A header of the same name is its other half.
    stem: &'r str,
    /// The paths of its includes, without `./` and `../` before them.
    includes: Vec<&'r str>,
    /// Of every `using`: a namespace (`league::cup`) or a name in one (`league::Club`).
    usings: Vec<&'r str>,
    separator: &'r str,
}

impl<'r> FileScope<'r> {
    // port: src/core/class-namespaces.ts#fileScope@5e9a3ef6bd4e
    fn of(run: &'r Run, file: &'r FileAnalysis) -> Self {
        let (included, used): (Vec<_>, Vec<_>) = file.imports.of(run.model()).iter().partition(|import| says(import.include_stem));
        let separator = run.loaded_facts_for(file.language).and_then(|facts| facts.nested_type_separator);
        FileScope {
            stem: file_stem(run.path(file.file_path)),
            includes: included.iter().map(|import: &&ImportInfo| below(run.text(import.source))).collect(),
            usings: used.iter().map(|import| run.text(import.source)).collect(),
            separator: separator.map_or("::", |separator| separator.text(run.model())),
        }
    }
}

/// An include without the steps up before it.
fn below(mut path: &str) -> &str {
    while let Some(rest) = ["./", ".\\", "../", "..\\"].iter().find_map(|step| path.strip_prefix(step)) {
        path = rest;
    }
    path
}

/// The namespace of a part that is written without one: that of the class in a file which the part's own file includes, or
/// where it includes none, in the file of the same name. The part's file opens the namespace, or this name of it.
// port: src/core/class-namespaces.ts#bareExtensionNamespace@4508c812eb3f
fn bare_extension_namespace(run: &Run, scope: &FileScope, name: Text, declared: &Declared) -> Option<Text> {
    let included = |file: &FileId| {
        let path = run.path(*file);
        scope.includes.iter().any(|include| path.strip_suffix(include).is_some_and(|before| before.is_empty() || before.ends_with('/')))
    };
    let opened = |namespace: Text| {
        let namespace = run.texts.get(namespace);
        let named = [namespace, scope.separator, run.texts.get(name)].concat();
        scope.usings.iter().any(|using| *using == namespace || *using == named)
    };
    let by_include = declared.declarers.iter().any(|(file, _)| included(file));
    let near = |file: &FileId| if by_include { included(file) } else { file_stem(run.path(*file)) == scope.stem };
    let mut found = declared.declarers.iter().filter(|(file, namespace)| near(file) && opened(*namespace)).map(|(_, namespace)| *namespace);
    let first = found.next()?;
    found.all(|other| other == first).then_some(first)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{list, with_run, Given};
    use link_api::Hooks;

    fn patches(cx: Cx) -> Vec<String> {
        let get = |text: Text| cx.run.texts.get(text);
        let told = |patch: &Patch| match patch {
            Patch::Import { file, import, specifiers } => {
                format!("{} {import}: {}", cx.run.path(*file), specifiers.iter().map(|name| get(*name)).collect::<Vec<_>>().join(","))
            }
            Patch::Class { file, class, name, namespace } => format!("{} {class}: {} of {}", cx.run.path(*file), get(*name), get(*namespace)),
        };
        cx.tables.patches.iter().map(told).collect()
    }

    #[test]
    fn the_last_names_of_a_path_find_the_directory() {
        let files = [
            ("league/modules/setting/a.go", r#""projectId":"league""#),
            ("league/routers/repo/setting/a.go", r#""projectId":"league""#),
            ("handler/a.go", r#""projectId":"league""#),
            ("cup/handler/deep/kit/a.go", r#""projectId":"cup""#),
            ("league/kit/a.go", r#""projectId":"league""#),
            ("one/pad/x/a.go", r#""projectId":"cup""#),
            ("two/pad/x/a.go", r#""projectId":"league""#),
            ("cup/glove/a.go", r#""projectId":"cup""#),
            ("a.go", ""),
        ];
        with_run(Given { files: &files, ..Given::default() }, |cx| {
            let of = |source: &str, from: &str| {
                let answer = cx.tables.import_directory.of(cx, source, cx.file_of(from)).unwrap();
                answer.map_or("none", |dir| cx.run.texts.get(dir))
            };
            let from_league = |source: &str| of(source, "handler/a.go");
            assert_eq!(from_league("club.example/league/modules/setting"), "league/modules/setting");
            // the whole path is one name long, so it is anchored
            assert_eq!(from_league("club.example/handler"), "handler");
            // one name alone: the only one of the sub-project, for whoever asks from it
            assert_eq!([from_league("x/kit"), of("x/kit", "cup/glove/a.go"), of("x/kit", "a.go")], ["league/kit", "cup/handler/deep/kit", "none"]);
            assert_eq!([from_league("x/setting"), from_league("x/glove"), of("x/glove", "cup/glove/a.go")], ["none", "none", "cup/glove"]);
            // two that fit alike
            assert_eq!([from_league("any/pad/x"), of("any/pad/x", "cup/glove/a.go"), of("any/pad/x", "a.go")], ["two/pad/x", "one/pad/x", "none"]);
            assert_eq!(
                ["league::kit", r"league\kit", "league.kit/", "", "/", "none"].map(from_league),
                ["league/kit", "league/kit", "league/kit", "none", "none", "none"]
            );
        });
    }

    /// A package lies at the root of the first one listed with the name.
    fn first_named(_: &str, source: &str, packages: &[&Package], _: &dyn Fn(&str) -> bool) -> ImportedDirectory {
        match packages.iter().find(|package| package.name == source) {
            Some(package) => ImportedDirectory::At(package.root.to_string()),
            None if source == "fmt" => ImportedDirectory::Outside,
            None => ImportedDirectory::Unknown,
        }
    }

    fn one_clause<'s>(_: &[&'s str], clauses: &[&'s str]) -> Option<Vec<std::borrow::Cow<'s, str>>> {
        (clauses != ["main"]).then(|| clauses.iter().map(|clause| (*clause).into()).collect())
    }

    const GO: Hooks = Hooks { package_directory: Some(first_named), import_binding_names: Some(one_clause), ..Hooks::NONE };
    const STATED: &str = r#""has":{"packageDirectory":true,"importBindingNames":true},"packageEcosystems":["go"]"#;
    const PROJECTS: &str = r#"[
        {"id":"a","root":"kits","packageName":"kit","packageEcosystem":"go"},{"id":"b","root":"web","packageName":"web","packageEcosystem":"npm"},
        {"id":"c","root":"cups","packageName":"cup","packageEcosystem":"go"},{"id":"d","root":"old","packageName":"cup","packageEcosystem":"go"},
        {"id":"e","root":"made","packageName":"made","packageEcosystem":"go"}
    ]"#;

    #[test]
    fn the_packages_of_the_language_settle_the_directory() {
        let files = [("kits/a.go", ""), ("cups/a.go", ""), ("old/a.go", ""), ("web/a.go", ""), ("league/made/a.go", ""), ("league/fmt/a.go", "")];
        with_run(Given { hooks: &GO, stated: STATED, sub_projects: PROJECTS, files: &files, ..Given::default() }, |cx| {
            let (directory, from) = (&cx.tables.import_directory, cx.file_of("kits/a.go"));
            let is = |dir: &str| Told::Is(cx.name(dir));
            let exact = ["kit", "cup", "fmt", "made", "web"].map(|source| directory.exact(cx, source, from).unwrap());
            assert_eq!(exact, [is("kits"), is("cups"), Told::Nothing, Told::Unsaid, Told::Unsaid]);
            let certain = ["kit", "cup", "fmt", "made"].map(|source| directory.certain(cx, source, from).unwrap());
            assert_eq!(certain, [is("kits"), Told::Unsaid, Told::Nothing, Told::Unsaid]);
            let of = ["cup", "league/fmt", "fmt", "league/made"].map(|source| directory.of(cx, source, from).unwrap());
            assert_eq!(of, [Some(cx.name("cups")), Some(cx.name("league/fmt")), None, Some(cx.name("league/made"))]);
        });
    }

    #[test]
    fn an_import_binds_the_package_that_its_directory_states() {
        let import = |source: &str, names: &str, more: &str| format!(r#"{{"source":"{source}","specifiers":[{names}]{more}}}"#);
        let both = r#""kit","v2""#;
        let imports = list(
            "imports",
            &[
                import("kit", both, ""),
                import("kit", r#""kit""#, ""),
                import("kit", both, r#","inScope":{"module":"kit"}"#),
                import("cup", both, ""),
                import("web", both, ""),
                import("fmt", both, ""),
                import("kit", r#""kits","kit_test""#, ""),
            ],
        );
        let files = [
            ("a.go", imports.as_str()),
            ("kits/a.go", r#""packageClause":"kits""#),
            ("kits/b.go", r#""packageClause":"kit_test""#),
            ("kits/c.go", r#""packageClause":"kits""#),
            ("cups/a.go", r#""packageClause":"main""#),
        ];
        with_run(Given { hooks: &GO, stated: STATED, sub_projects: PROJECTS, files: &files, ..Given::default() }, |cx| {
            assert_eq!(patches(cx), ["a.go 0: kits,kit_test"]);
        });
    }

    #[test]
    fn a_part_belongs_to_the_class_of_its_namespace() {
        let class = |name: &str, more: &str| format!(r#"{{"name":"{name}"{more}}}"#);
        let extends = |name: &str, namespace: &str| class(name, &format!(r#","extension":true,"namespace":"{namespace}""#));
        let part = |name: &str| class(name, r#","extension":true"#);
        let include = |path: &str| format!(r#"{{"source":"{path}","includeStem":"club"}}"#);
        let using = |name: &str| format!(r#"{{"source":"{name}"}}"#);
        let of = |namespace: &str| format!(r#","namespace":"{namespace}""#);
        let header = list(
            "classes",
            &[class("Club", &of("Away")), class("Outer::Inner", ""), class("Kit", &of("League::Away")), class("Top", ""), class("Top", &of("Away"))],
        );
        let paths = list(
            "classes",
            &[
                part("Away::Club"),
                part("Outer::Inner"),
                extends("Away::Kit", "League"),
                part("League::Away::Kit"),
                part("None::Club"),
                extends("Away::Club", "League"),
                class("Away::Club", ""),
                part("Away::None"),
            ],
        );
        let bare = |imports: &[String]| {
            format!("{},{}", list("classes", &[part("Club"), part("Top"), part("None"), extends("Club", "League")]), list("imports", imports))
        };
        let other = list("classes", &[class("Club", &of("Cup"))]);
        let files = [
            ("in/club.h", header.as_str()),
            ("cup/club.h", other.as_str()),
            ("paths.cc", paths.as_str()),
            ("by_include.cc", &bare(&[include(r".././..\\in/club.h"), using("Away"), using("Cup")])),
            ("by_name.cc", &bare(&[include("in/club.h"), using("Away::Club")])),
            ("half.cc", &bare(&[include("n/club.h"), using("Away")])),
            ("src/club.cc", &bare(&[using("Cup")])),
            ("two/club.cc", &bare(&[using("Cup"), using("Away")])),
            ("shut/club.cc", &bare(&[])),
        ];
        // `Away::Club` is declared under its path by `paths.cc`, so its parts keep it; `cpp` states nothing here
        let without = |path: &str| paths.replace(path, r#"{"name":"Other"}"#);
        with_run(Given { language: "cpp", files: &files, ..Given::default() }, |cx| {
            let expected = [
                "paths.cc 2: Kit of League::Away",
                "paths.cc 3: Kit of League::Away",
                "by_include.cc 0: Club of Away",
                "by_name.cc 0: Club of Away",
                "src/club.cc 0: Club of Cup",
            ];
            assert_eq!(patches(cx), expected);
        });
        let files = [files[0], ("paths.cc", &without(r#"{"name":"Away::Club"}"#))];
        with_run(Given { language: "cpp", files: &files, ..Given::default() }, |cx| {
            let expected = ["paths.cc 0: Club of Away", "paths.cc 2: Kit of League::Away", "paths.cc 3: Kit of League::Away", "paths.cc 5: Club of Away"];
            assert_eq!(patches(cx), expected);
        });
    }

    #[test]
    fn a_stem_has_no_directory_and_no_ending() {
        assert_eq!(["src/orm/Club.cc", "Club.test.cc", ".club", "src.d/club", "club."].map(file_stem), ["Club", "Club.test", ".club", "club", "club"]);
        assert_eq!(["../../club.h", "./club.h", ".club.h", ".../club.h", "/../club.h"].map(below), ["club.h", "club.h", ".club.h", ".../club.h", "/../club.h"]);
    }
}
