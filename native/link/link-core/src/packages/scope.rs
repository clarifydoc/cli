//! What a file can name (`NameScope`).

use super::directory::has;
use super::outside::{ecosystems_of, imported_key, is_below_one_of};
use crate::imports::MAX_REEXPORT_DEPTH;
use crate::name_set::NameSet;
use crate::{Cx, Res};
use link_api::{once_or_try, Cached, ImportedFile, NumberMap, PerFile, Text};
use link_shared::is_external_import_source;
use lookup::LookupSet;
use model::{said, ExportInfoKind, FileId, Language, ManifestFactsHas, PackageEcosystem};
use std::cell::OnceCell;
use std::rc::Rc;

/// `nameScope`, by the two tables that make it. The other answers need no table: they are found when they are first asked
/// for and kept in the [`Cache`](super::Cache).
#[derive(Default)]
pub struct NameScope {
    pub reach: ImportReach,
    pub library: LibraryImport,
}

/// What the scope of the names was asked.
pub(super) struct Asked {
    reach: PerFile<Option<Box<[FileId]>>>,
    /// The files that the imports of a file name. `None` where one of them is not known.
    targets: PerFile<Option<Box<[FileId]>>>,
    /// By a part of a library, the files that name it as their part: it shares their imports.
    sharers: OnceCell<NumberMap<FileId, Vec<FileId>>>,
    library: Cached<(FileId, Text, Text), bool>,
    /// By the registry, the keys of the packages of the repository.
    own_keys: Cached<PackageEcosystem, Rc<NameSet>>,
    roots: OnceCell<NumberMap<Text, Box<str>>>,
    namespaces: PerFile<NameSet>,
    written_by_path: PerFile<NameSet>,
    own_words: OnceCell<LookupSet<String>>,
    declared_paths: OnceCell<NameSet>,
}

impl Asked {
    pub(super) fn new(files: usize) -> Self {
        Asked {
            reach: PerFile::new(files),
            targets: PerFile::new(files),
            sharers: OnceCell::new(),
            library: Cached::default(),
            own_keys: Cached::default(),
            roots: OnceCell::new(),
            namespaces: PerFile::new(files),
            written_by_path: PerFile::new(files),
            own_words: OnceCell::new(),
            declared_paths: OnceCell::new(),
        }
    }
}

/// A file that reaches more has no answer.
const MAX_REACHED: usize = 4000;

/// What `importReachLookup` gives.
#[derive(Default)]
pub struct ImportReach {}

// port: src/core/symbol-linker.ts#importReachLookup@24131414c91f
pub(crate) fn import_reach(_cx: Cx) -> Res<ImportReach> {
    Ok(ImportReach {})
}

impl ImportReach {
    /// The files that a file reaches through its imports, exports and parts, itself too, by their numbers: all that its code
    /// can name. `None` where that is not known: an import is a path in the project where no analyzed file lies (a build
    /// writes it), the language has no rule for the file of an import, or there are too many.
    pub fn of<'r>(&self, cx: Cx<'r, '_>, file: FileId) -> Res<Option<&'r [FileId]>> {
        Ok(cx.caches.packages.scope.reach.of_or_try(file, || reached_from(cx, file))?.as_deref())
    }
}

fn reached_from(cx: Cx, file: FileId) -> Res<Option<Box<[FileId]>>> {
    let (mut seen, mut reached, mut left) = (NumberMap::default(), Vec::new(), vec![file]);
    while let Some(at) = left.pop() {
        if seen.insert(at, ()).is_some() {
            continue;
        }
        reached.push(at);
        if reached.len() > MAX_REACHED {
            return Ok(None);
        }
        let Some(targets) = cx.caches.packages.scope.targets.of_or_try(at, || targets_of(cx, at))? else { return Ok(None) };
        left.extend(targets.iter().chain(sharers_of(cx)?.get(&at).into_iter().flatten()));
    }
    reached.sort_unstable_by_key(|file| file.index());
    Ok(Some(reached.into()))
}

fn targets_of(cx: Cx, file: FileId) -> Res<Option<Box<[FileId]>>> {
    let Some(rule) = cx.run.ask(cx.run.language_of(file)).imported_file()? else { return Ok(None) };
    let mut targets = Vec::new();
    for import in cx.run.imports_of(file) {
        match rule(file, cx.run.text(import.source), cx.run.imports()) {
            ImportedFile::Outside => {}
            ImportedFile::Unknown | ImportedFile::NotAnalyzed => return Ok(None),
            ImportedFile::At(target) => match cx.itself(target) {
                Some(target) => targets.push(target),
                None => return Ok(None),
            },
        }
    }
    Ok(Some(targets.into()))
}

/// The library that a part belongs to is found without the packages: the two lie beside each other.
fn sharers_of<'r>(cx: Cx<'r, '_>) -> Res<&'r NumberMap<FileId, Vec<FileId>>> {
    once_or_try(&cx.caches.packages.scope.sharers, || {
        let mut sharers: NumberMap<FileId, Vec<FileId>> = NumberMap::default();
        for file in cx.run.files() {
            if !cx.run.states(file.language, |facts| facts.types_only_through_imports) {
                continue;
            }
            let Some(rule) = cx.run.ask(file.language).imported_file()? else { continue };
            for import in file.imports.of(cx.run.model()) {
                if import.in_scope.is_none_or(|scope| scope.of(cx.run.model()).shared.is_none()) {
                    continue;
                }
                if let ImportedFile::At(part) = rule(file.file_path, cx.run.text(import.source), cx.run.imports_without_packages()) {
                    sharers.entry(part).or_default().extend(cx.itself(part).map(|_| file.file_path));
                }
            }
        }
        Ok(sharers)
    })
}

/// What `libraryImportTest` gives.
#[derive(Default)]
pub struct LibraryImport {}

// port: src/core/definition-pick.ts#libraryImportTest@89d691c140be
pub(crate) fn library_import(_cx: Cx) -> Res<LibraryImport> {
    Ok(LibraryImport {})
}

impl LibraryImport {
    /// Whether what an import of the file from `source` binds to the name comes from outside of the project: from the standard
    /// library, a well-known package or one that a manifest declares. The packages of the repository and the files that the
    /// language itself finds are inside. A module of the project that only hands the name on counts as where it has it from.
    pub fn binds(&self, cx: Cx, file: FileId, source: Text, name: Text) -> Res<bool> {
        cx.caches.packages.scope.library.get_or_try((file, source, name), || from_library(cx, file, source, name, 0))
    }
}

fn from_library(cx: Cx, file: FileId, source: Text, name: Text, depth: u32) -> Res<bool> {
    let (run, language, from) = (cx.run, cx.run.language_of(file), cx.run.texts.get(source));
    let has_file = |path: &str| run.file(path).is_some_and(|file| cx.itself(file).is_some());
    let outside = |packages: &super::OutsidePackages| packages.names(cx, from, language);
    if !is_external_import_source(file, from, &has_file, run)? && !cx.tables.outside_packages.as_ref().map_or(Ok(false), outside)? {
        return hands_on(cx, file, source, name, depth);
    }
    if own_package(cx, from, language)? {
        return Ok(false);
    }
    // Asked without the sub-projects, as in the TypeScript.
    let rule = run.ask(language).resolve_import()?;
    Ok(rule.is_none_or(|resolve| resolve(file, from, Some(run.texts.get(name)), run.imports_without_packages()).is_none()))
}

/// `export { Club } from "@stadium/clubs"`. A language that resolves its imports itself follows a name to the file that
/// declares it.
fn hands_on(cx: Cx, file: FileId, source: Text, name: Text, depth: u32) -> Res<bool> {
    let (run, model) = (cx.run, cx.run.model());
    if has(run, run.language_of(file), ManifestFactsHas::ResolveImport) {
        return Ok(false);
    }
    let Some(target) = cx.paths.resolve_target(run.texts.get(source), file)?.filter(|target| *target != file) else { return Ok(false) };
    let module = run.analysis(target);
    if depth >= MAX_REEXPORT_DEPTH || module.classes.of(model).iter().any(|class| run.class_name(class) == name) {
        return Ok(false);
    }
    let mut handed = false;
    for export in module.exports.of(model) {
        let Some(from) = said(export.source).filter(|_| export.kind == ExportInfoKind::ReExport && Text::from(export.name) == name) else { continue };
        handed = true;
        if !from_library(cx, target, from.into(), export.source_name.map_or(name, Text::from), depth + 1)? {
            return Ok(false);
        }
    }
    Ok(handed)
}

/// Whether the import names a package of the repository.
fn own_package(cx: Cx, source: &str, language: Language) -> Res<bool> {
    for ecosystem in ecosystems_of(cx.run, language) {
        let Some(key) = imported_key(cx.run, language, *ecosystem, source)? else { continue };
        if is_below_one_of(cx.run, *ecosystem, &key, &*own_keys_of(cx, *ecosystem)?) {
            return Ok(true);
        }
    }
    Ok(false)
}

fn own_keys_of(cx: Cx, ecosystem: PackageEcosystem) -> Res<Rc<NameSet>> {
    cx.caches.packages.scope.own_keys.get_or_try(ecosystem, || {
        let own = cx.run.packages().iter().filter(|package| package.ecosystem == ecosystem && !package.external);
        let keys: Res<NameSet> = own.map(|package| cx.tables.package_keys.of(cx, ecosystem, package.name)).collect();
        keys.map(Rc::new)
    })
}

impl NameScope {
    /// The directory of the sub-project of a file with `/` between its parts, empty for the root (`projectRoot`).
    pub fn project_root<'r>(&self, cx: Cx<'r, '_>, file: FileId) -> Res<&'r str> {
        let roots = cx.caches.packages.scope.roots.get_or_init(|| {
            let mut roots: NumberMap<Text, Box<str>> = NumberMap::default();
            for project in cx.run.facts().sub_projects {
                roots.insert(project.id.into(), cx.run.text(project.root).replace('\\', "/").into());
            }
            roots
        });
        Ok(roots.get(&cx.run.analysis(file).project_id.into()).map_or("", |root| root))
    }

    /// The namespaces whose types the file names bare: its own and those around it, and what it or its sub-project imports.
    // port: src/core/symbol-linker.ts#namespacesInScope@482a03ae0fe3
    pub fn namespaces<'r>(&self, cx: Cx<'r, '_>, file: FileId) -> Res<&'r NameSet> {
        cx.caches.packages.scope.namespaces.of_or_try(file, || {
            let (run, analysis) = (cx.run, cx.run.analysis(file));
            let mut visible: Vec<Text> = Vec::new();
            for own in own_packages(cx, file) {
                let ends = own.match_indices('.').map(|(at, _)| at).chain([own.len()]);
                visible.extend(ends.filter(|end| *end > 0).map(|end| run.texts.keep(&own[..end])));
            }
            let enclosing = visible.clone();
            for import in run.imports_of(file) {
                let source = run.text(import.source);
                visible.push(import.source.into());
                // An import that is written in a namespace may go on from it: `using Model;` in `namespace League` opens
                // `League.Model`.
                visible.extend(enclosing.iter().map(|around| run.texts.keep(&[run.texts.get(*around), ".", source].concat())));
            }
            visible.extend(cx.project_imports_of(file)?);
            visible.extend(cx.imports_of_unbuilt_files(analysis.language));
            Ok(visible.into_iter().collect())
        })
    }

    /// The names that the file writes through a path, in a declared type or in a call: `example`, `league` and `Club` of
    /// `com.example.league.Club`.
    // port: src/core/symbol-linker.ts#namesWrittenByPath@1c0fd9678bef
    pub fn written_by_path<'r>(&self, cx: Cx<'r, '_>, file: FileId) -> Res<&'r NameSet> {
        let (run, model) = (cx.run, cx.run.model());
        Ok(cx.caches.packages.scope.written_by_path.of(file, || {
            let analysis = run.analysis(file);
            let mut names = Vec::new();
            let mut add = |path: &str| names.extend(path.split('.').skip(1).map(|name| run.texts.keep(name)));
            let bare = |written| run.text(written).split(['?', '<', '[']).next().unwrap_or_default();
            for reference in analysis.type_references.unwrap_or_default().of(model) {
                add(bare(reference.raw_type));
            }
            let methods = analysis.classes.of(model).iter().flat_map(|class| class.methods.of(model));
            for function in analysis.functions.of(model).iter().chain(methods) {
                for call in function.calls.of(model) {
                    add(run.text(call.name));
                    call.receiver_type.into_iter().for_each(|written| add(run.text(written)));
                }
                function.local_types.unwrap_or_default().of(model).iter().for_each(|local| add(bare(local.r#type)));
            }
            names.into_iter().collect()
        }))
    }

    /// Whether an import path of the file names a package that a manifest declares, and that shares no word with the packages
    /// of the repository: `league-js-client` beside a crate `league_server` may be a client that is made from it.
    pub fn foreign_dependency(&self, cx: Cx, file: FileId, path: &str) -> Res<bool> {
        let Some(outside) = &cx.tables.outside_packages else { return Ok(false) };
        if !outside.names(cx, path, cx.run.language_of(file))? {
            return Ok(false);
        }
        let own = cx.caches.packages.scope.own_words.get_or_init(|| {
            let mut words = LookupSet::new();
            for package in cx.run.packages().iter().filter(|package| !package.external) {
                package_words(package.name, |word| {
                    words.insert(word.to_string());
                });
            }
            words
        });
        let mut shared = false;
        package_words(path, |word| shared |= own.contains(word));
        Ok(!shared)
    }

    /// Every class by the package of its file and its name (`com.example.league.Club`).
    pub fn declared_paths<'r>(&self, cx: Cx<'r, '_>) -> Res<&'r NameSet> {
        let (run, model) = (cx.run, cx.run.model());
        Ok(cx.caches.packages.scope.declared_paths.get_or_init(|| {
            let packages = run.files().iter().filter_map(|file| Some((file, run.text(said(file.package_name(model))?))));
            let classes = packages.flat_map(|(file, package)| file.classes.of(model).iter().map(move |class| (package, class)));
            classes.map(|(package, class)| run.texts.keep(&[package, ".", run.texts.get(run.class_name(class))].concat())).collect()
        }))
    }
}

/// The package of the file, then those of its package blocks. Empty for none.
pub(super) fn own_packages<'m>(cx: Cx<'_, 'm>, file: FileId) -> impl Iterator<Item = &'m str> + use<'m> {
    let (model, analysis) = (cx.run.model(), cx.run.analysis(file));
    let blocks = analysis.package_blocks(model).unwrap_or_default().of(model).iter().map(|block| block.name);
    analysis.package_name(model).into_iter().chain(blocks).map(|name| model.strings.get(name))
}

/// The words of the name of a package or of an import path (`league` and `client` of `@league/js-client`), without a host
/// (`github.com`) and what has fewer than three letters.
// port: src/core/symbol-linker.ts#packageWords@a46f60709c19
fn package_words(name: &str, mut each: impl FnMut(&str)) {
    let (first, rest) = name.split_once('/').map_or((name, None), |(first, rest)| (first, Some(rest)));
    let first = Some(first).filter(|first| rest.is_none() || !first.contains('.'));
    let words = first.into_iter().chain(rest).map(str::to_lowercase);
    for part in words {
        part.split(|letter: char| !letter.is_ascii_lowercase() && !letter.is_ascii_digit()).filter(|word| word.len() > 2).for_each(&mut each);
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{borrowed, import, imports, paths, texts, type_references};
    use super::*;
    use crate::packages::{OutsidePackages, PackageKeys};
    use crate::tests::{call, class, fields, function, list, with_run, with_shared, with_tables, Given};
    use crate::Tables;
    use link_api::{Hooks, PackageRules, Run};

    /// An import names the file of its path; a file that a build makes has `made` before its name, and `kit` is a package.
    static HOOKS: Hooks = Hooks {
        imported_file: Some(|_, source, cx| match cx.file(source) {
            Some(file) => ImportedFile::At(file),
            None if source == "kit" => ImportedFile::Outside,
            None if source.starts_with("made") => ImportedFile::NotAnalyzed,
            None => ImportedFile::Unknown,
        }),
        resolve_import: Some(|_, source, name, cx| cx.file(&[source, "/", name?, ".ts"].concat())),
        standard_import: Some(|_, source, _| source == "fmt"),
        packages: &[PackageRules { ecosystem: PackageEcosystem::Npm, import_key: |source| Some(source.into()) }],
        ..Hooks::NONE
    };

    const BY_PATH: &str = r#""has":{"importedFile":true}"#;

    fn given<'a>(stated: &'a str, files: &'a [(&'a str, &'a str)]) -> Given<'a> {
        Given { language: "typescript", hooks: &HOOKS, stated, files, ..Given::default() }
    }

    fn by_path(sources: &[&str]) -> String {
        imports(&sources.iter().map(|source| import(source, &[], "")).collect::<Vec<_>>())
    }

    #[test]
    fn a_file_reaches_what_its_imports_lead_to() {
        let files = [
            ("a.ts", by_path(&["c.ts", "kit"])),
            ("b.ts", String::new()),
            ("c.ts", by_path(&["b.ts", "a.ts", "b.ts"])),
            ("build.ts", by_path(&["b.ts", "made.ts"])),
            ("lost.ts", by_path(&["none.ts"])),
            ("behind.ts", by_path(&["lost.ts"])),
        ];
        with_run(given(BY_PATH, &borrowed(&files)), |cx| {
            let of = |path: &str| ImportReach {}.of(cx, cx.file_of(path)).unwrap().map(|files| paths(cx, files));
            assert_eq!([of("a.ts"), of("c.ts")], [Some(vec!["a.ts", "b.ts", "c.ts"]), Some(vec!["a.ts", "b.ts", "c.ts"])]);
            assert_eq!(of("b.ts"), Some(vec!["b.ts"]));
            assert_eq!([of("build.ts"), of("lost.ts"), of("behind.ts")], [None, None, None], "one import that is not known leaves the whole answer open");
        });
        with_run(given("", &borrowed(&files)), |cx| {
            assert_eq!(ImportReach {}.of(cx, cx.file_of("b.ts")), Ok(None), "the language has no rule for the file of an import");
        });
    }

    #[test]
    fn a_part_reaches_what_its_library_imports() {
        let part = r#""inScope":{"module":"club","shared":true}"#;
        let library = imports(&[import("part.ts", &[], part), import("kit.ts", &[], ""), import("cup.ts", &[], r#""inScope":{"module":"cup"}"#)]);
        let files = [("club.ts", library), ("part.ts", String::new()), ("kit.ts", String::new()), ("cup.ts", String::new())];
        let of = |stated: &str, path: &str| {
            with_run(given(stated, &borrowed(&files)), |cx| ImportReach {}.of(cx, cx.file_of(path)).unwrap().map(|files| paths(cx, files).join(" ")))
        };
        let all = Some("club.ts part.ts kit.ts cup.ts".to_string());
        let through_imports = fields(&[BY_PATH, r#""typesOnlyThroughImports":true"#]);
        assert_eq!([of(&through_imports, "part.ts"), of(&through_imports, "club.ts")], [all.clone(), all]);
        assert_eq!(of(&through_imports, "cup.ts"), Some("cup.ts".into()), "it shares nothing");
        assert_eq!(of(BY_PATH, "part.ts"), Some("part.ts".into()), "another language has no parts");
    }

    #[test]
    fn a_file_that_reaches_more_than_four_thousand_has_no_answer() {
        let files: Vec<(String, String)> = (0..4_002).map(|at| (format!("part{at}.ts"), by_path(&[&format!("part{}.ts", at + 1)]))).collect();
        let mut files: Vec<(&str, &str)> = files.iter().map(|(path, holds)| (path.as_str(), holds.as_str())).collect();
        files[4_001].1 = "";
        with_run(given(BY_PATH, &files), |cx| {
            let sizes = ["part1.ts", "part2.ts"].map(|path| ImportReach {}.of(cx, cx.file_of(path)).unwrap().map(<[FileId]>::len));
            assert_eq!(sizes, [None, Some(4_000)]);
        });
    }

    const SHARED: &str = r#""languageOfExtension":{".ts":"typescript"},"familyOfExtension":{"ts":"web"},"externalModulePrefixes":["react","own"],
        "ecosystemsWithImportKey":["npm"],"packageSeparators":{"npm":"/"},"sourceExtension":{"source":"\\.ts$","flags":""}"#;

    /// `league` is a package that a manifest declares, and `own` one of the repository.
    fn packages(run: &Run, tables: &mut Tables) {
        tables.package_keys = PackageKeys::of_rows(run, &[(PackageEcosystem::Npm, "own", "own")]);
        tables.outside_packages = Some(OutsidePackages::of_keys(run, PackageEcosystem::Npm, &["league"]));
    }

    const OWN: &str = r#"[{"id":"own","root":"own","packageName":"own","packageEcosystem":"npm"}]"#;

    #[test]
    fn an_import_from_a_library_is_known_by_its_source() {
        let files = [("a.ts", ""), ("react/Club.ts", "")];
        let ask = |has: &str| {
            let stated = fields(&[has, r#""packageEcosystems":["npm"]"#]);
            with_shared(SHARED, Given { sub_projects: OWN, ..given(&stated, &files) }, packages, |cx| {
                ["react", "fmt", "league/table", "own", "own/table", "none", "./react/Club"]
                    .map(|source| LibraryImport {}.binds(cx, cx.file_of("a.ts"), cx.name(source), cx.name("Club")).unwrap())
            })
        };
        assert_eq!(ask(r#""has":{"standardImport":true}"#), [true, true, true, false, false, false, false]);
        assert_eq!(ask(r#""has":{"standardImport":true,"resolveImport":true}"#), [false, true, true, false, false, false, false], "a file the language finds");
        assert_eq!(ask(""), [true, false, true, false, false, false, false], "no language rule for a standard library");
    }

    #[test]
    fn a_module_that_hands_a_name_on_has_it_from_where_it_takes_it() {
        let export = |name: &str, more: &str| format!(r#"{{"name":"{name}","kind":"re-export"{more}}}"#);
        let from = |name: &str, source: &str| export(name, &format!(r#","source":"{source}""#));
        let exports = |rows: &[String]| list("exports", rows);
        let gives = [
            from("Club", "react"),
            from("Kit", "./clubs"),
            from("Both", "react"),
            from("Both", "./clubs"),
            export("Side", r#","source":"./named","sourceName":"Team""#),
            export("Bare", ""),
            r#"{"name":"Own","kind":"class","source":"react"}"#.into(),
            from("Cup", "react"),
        ];
        let named = exports(&[from("Team", "react")]);
        let files = [
            ("a.ts", String::new()),
            ("hub.ts", fields(&[&exports(&gives), &list("classes", &[class("Cup", [1, 2], &[], "")])])),
            ("clubs.ts", list("classes", &[class("Kit", [1, 2], &[], "")])),
            ("named.ts", named),
            ("deep1.ts", exports(&[from("Club", "./deep2")])),
            ("deep2.ts", exports(&[from("Club", "./deep3")])),
            ("deep3.ts", exports(&[from("Club", "./deep4")])),
            ("deep4.ts", exports(&[from("Club", "./deep5")])),
            ("deep5.ts", exports(&[from("Club", "./deep6")])),
            ("deep6.ts", exports(&[from("Club", "react")])),
            ("self.ts", exports(&[from("Club", "react")])),
        ];
        let binds = |has: &str, from: &str, source: &str, name: &str| {
            with_shared(
                SHARED,
                given(has, &borrowed(&files)),
                |_, _| (),
                |cx| LibraryImport {}.binds(cx, cx.file_of(from), cx.name(source), cx.name(name)).unwrap(),
            )
        };
        let hub = |name: &str| binds("", "a.ts", "./hub", name);
        assert_eq!(["Club", "Side"].map(hub), [true, true]);
        assert_eq!(["Kit", "Both", "Bare", "Own", "Cup", "None"].map(hub), [false; 6], "a class of the project, or no name that is handed on");
        assert_eq!(["./deep2", "./deep1"].map(|source| binds("", "a.ts", source, "Club")), [true, false], "five files are followed");
        assert!(!binds("", "self.ts", "./self", "Club"), "a file does not hand on to itself");
        assert!(!binds(r#""has":{"resolveImport":true}"#, "a.ts", "./hub", "Club"), "such a language follows the name itself");
    }

    #[test]
    fn a_file_has_the_root_of_its_sub_project() {
        let files = [("a.ts", r#""projectId":"club""#), ("b.ts", r#""projectId":"none""#), ("c.ts", r#""projectId":"root""#)];
        let projects = r#"[{"id":"club","root":"away\\club"},{"id":"root","root":""}]"#;
        with_run(Given { sub_projects: projects, ..given("", &files) }, |cx| {
            let of = |path: &str| cx.tables.name_scope.project_root(cx, cx.file_of(path)).unwrap();
            assert_eq!([of("a.ts"), of("b.ts"), of("c.ts")], ["away/club", "", ""]);
        });
    }

    #[test]
    fn a_file_names_the_types_of_the_namespaces_around_it_and_of_its_imports() {
        let block = |name: &str| format!(r#"{{"name":"{name}","line":1,"endLine":9}}"#);
        let uses = imports(&[import("Model", &[], "")]);
        let files = [
            ("a.ts", fields(&[r#""packageName":"League.Home","projectId":"app""#, &list("packageBlocks", &[block("Cup")]), &uses])),
            ("b.ts", uses.clone()),
            ("wide.ts", imports(&[import("Shared", &[], r#""projectWide":true"#)])),
        ];
        let build = |run: &Run, tables: &mut Tables| tables.implicit_imports.set(run.texts.keep("app"), [run.texts.keep("System")].into());
        with_tables(given("", &borrowed(&files)), build, |cx| {
            let of = |path: &str| texts(cx, cx.tables.name_scope.namespaces(cx, cx.file_of(path)).unwrap());
            let expected = ["Cup", "Cup.Model", "League", "League.Home", "League.Home.Model", "League.Model", "Model", "Shared", "System"];
            assert_eq!(of("a.ts"), expected);
            assert_eq!(of("b.ts"), ["Model", "Shared"]);
        });
    }

    #[test]
    fn a_name_behind_a_dot_is_written_by_its_path() {
        let calls = list("calls", &[call("kits.Shop.open", 2, r#""receiverType":"cup.Final""#), call("run", 3, "")]);
        let local = r#""localTypes":[{"name":"side","type":"away.Side<deep.Inner>","line":2}]"#;
        let method = function("play", [2, 3], &fields(&[&calls, local]));
        let holds = fields(&[
            &type_references("a.ts", &["com.example.Club?.late", "Bare", "one.Two[three.Four]"]),
            &list("classes", &[class("Match", [1, 9], &[method], "")]),
            &list("functions", &[function("main", [10, 12], &list("calls", &[call("top.Level", 11, "")]))]),
        ]);
        with_run(given("", &[("a.ts", &holds), ("b.ts", "")]), |cx| {
            let of = |path: &str| texts(cx, cx.tables.name_scope.written_by_path(cx, cx.file_of(path)).unwrap());
            assert_eq!(of("a.ts"), ["Club", "Final", "Level", "Shop", "Side", "Two", "example", "open"]);
            assert_eq!(of("b.ts"), [""; 0]);
        });
    }

    #[test]
    fn a_dependency_is_foreign_where_it_shares_no_word_with_the_repository() {
        let stated = r#""packageEcosystems":["npm"]"#;
        let projects = r#"[{"id":"own","root":"own","packageName":"cup_server","packageEcosystem":"npm"}]"#;
        let foreign = |run: &Run, tables: &mut Tables| {
            tables.outside_packages = Some(OutsidePackages::of_keys(run, PackageEcosystem::Npm, &["league", "cup-client", "Server-kit"]));
        };
        with_shared(SHARED, Given { sub_projects: projects, ..given(stated, &[("a.ts", "")]) }, foreign, |cx| {
            let of = |path: &str| cx.tables.name_scope.foreign_dependency(cx, cx.file_of("a.ts"), path).unwrap();
            assert_eq!(["league", "league/table", "cup-client", "Server-kit", "league/server", "none"].map(of), [true, true, false, false, false, false]);
        });
        with_run(given(stated, &[("a.ts", "")]), |cx| {
            assert_eq!(cx.tables.name_scope.foreign_dependency(cx, cx.file_of("a.ts"), "league"), Ok(false), "nobody read the manifests");
        });
    }

    #[test]
    fn the_words_of_a_package_have_three_letters_and_no_host() {
        let words = |name: &str| {
            let mut words = Vec::new();
            package_words(name, |word| words.push(word.to_string()));
            words
        };
        assert_eq!(words("@League/js-Client"), ["league", "client"]);
        assert_eq!(words("github.com/league/my_kit2"), ["league", "kit2"]);
        assert_eq!(
            [words("club.kit"), words("a/b"), words("")],
            [vec!["club".to_string(), "kit".into()], vec![], vec![]],
            "a name without a slash has no host"
        );
    }

    #[test]
    fn a_class_is_declared_under_the_package_of_its_file() {
        let clubs = list("classes", &[class("Club", [1, 2], &[], ""), class("Kit", [3, 4], &[], "")]);
        let files = [("a.ts", fields(&[r#""packageName":"com.league""#, &clubs])), ("b.ts", clubs.clone()), ("c.ts", fields(&[r#""packageName":"""#, &clubs]))];
        with_run(given("", &borrowed(&files)), |cx| {
            assert_eq!(texts(cx, cx.tables.name_scope.declared_paths(cx).unwrap()), ["com.league.Club", "com.league.Kit"]);
        });
    }
}
