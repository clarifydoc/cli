//! Which class a name of the file means by its imports alone, and whether that is a library's.

use super::named::enclosing_prefixes;
use super::scope::own_packages;
use crate::context::{ClassIndex, ProjectWide};
use crate::languages::{nested_needs_owner, same_type_space};
use crate::lookup::evidence::package_at;
use crate::{Cx, Res};
use link_api::Text;
use model::{ClassInfo, FileId, ImportInfo};

/// From how many files on the list of the files that declare a name may lack the one that is meant.
const MANY_FILES: usize = 8;

/// The parts of the path of an import (`turf_lib.grass`, `stadium::Club`, `@stadium/clubs`).
// port: src/core/symbol-linker.ts#importSegments@f2adcfc5d73c
fn import_segments(source: &str) -> Vec<&str> {
    source.split("::").flat_map(|part| part.split(['.', '/', '\\'])).filter(|part| !part.is_empty()).collect()
}

/// Whether the path of an import leads to a file of the repository, though its package is one of those outside too: a copy of
/// it is kept here. Two parts or more are the end of the file's path, or the path names a directory at the root of the
/// file's sub-project. A lone name elsewhere (`stadium`, `app/clients/stadium.py`) may as well be that of a wrapper.
// port: src/core/symbol-linker.ts#leadsIntoFile@7388037165ee
fn leads_into_file(path: &[&str], file: &str, project_root: &str) -> bool {
    if path.is_empty() {
        return false;
    }
    let spelled = path.join("/");
    let stem =
        file.rsplit_once('.').filter(|(_, ending)| !ending.is_empty() && ending.chars().all(link_shared::written::is_word)).map_or(file, |(stem, _)| stem);
    let ends = |whole: &str| whole.strip_suffix(spelled.as_str()).is_some_and(|before| before.is_empty() || before.ends_with('/'));
    let below = |dir: &str, path: &str| path.strip_prefix(dir).is_some_and(|rest| rest.starts_with('/'));
    let in_project = if project_root.is_empty() { Some(file) } else { file.strip_prefix(project_root).and_then(|rest| rest.strip_prefix('/')) };
    path.len() > 1 && ends(stem) || in_project.is_some_and(|file| below(&spelled, file))
}

impl<'r, 'm> Cx<'r, 'm> {
    fn classes_named(self, file: FileId, name: Text) -> impl Iterator<Item = &'m ClassInfo> + use<'r, 'm> {
        self.run.analysis(file).classes.of(self.run.model()).iter().filter(move |class| self.run.class_name(class) == name)
    }

    /// Whether the file states this package for all of itself.
    fn is_in_package(self, file: FileId, package: &str) -> bool {
        self.run.analysis(file).package_name(self.run.model()).is_some_and(|name| self.run.text(name) == package)
    }

    /// The type import that binds `written`, which is what the file writes for the type (`use League\Model\Club as Side;`
    /// binds `Side`, never `Club`).
    // port: src/core/symbol-linker.ts#typeImportOf@9084ac1132d3
    pub(crate) fn type_import_of(self, file: FileId, name: Text, written: Text) -> Res<Option<&'m ImportInfo>> {
        let (run, model) = (self.run, self.run.model());
        let binds = |import: &&ImportInfo| {
            import.is_type && run.specifiers(import).has(written) && self.own_value(import.aliases(model), written).unwrap_or(written) == name
        };
        Ok(run.imports_of(file).iter().find(binds))
    }

    /// Whether an import of the file binds the name, as its own or as another name: that import says which class it is.
    // port: src/core/symbol-linker.ts#importBindsType@eebaeb0e816a
    pub(crate) fn import_binds_type(self, file: FileId, name: Text) -> Res<bool> {
        Ok(self.run.imports_of(file).iter().any(|import| self.binds(import, name) || self.renames_to(import, name)))
    }

    /// Whether every import of the file that binds the type, under the name `written` in the file, takes it from a library
    /// (`import { HttpClient } from "@stadium/http"`): the name is that of the library's class, whatever class of the project
    /// has it too. An import that lists the name only as what it renames does not bind it, unless no other one does. `files`
    /// are those that declare the name; one that extends the type in place (an `impl`, a category) keeps the parts in the
    /// project possible, and so does a copy of the package in the repository.
    // port: src/core/symbol-linker.ts#boundByLibraryImport@e6d187fc5afe
    pub(crate) fn bound_by_library_import(self, file: FileId, name: Text, written: Text, files: &[FileId]) -> Res<bool> {
        let (run, model, scope, imports) = (self.run, self.run.model(), &self.tables.name_scope, self.run.imports_of(file));
        let lists = |import: &&ImportInfo| run.specifiers(import).has(written) && !self.lists_original(import, written);
        let mut binding: Vec<_> = imports.iter().filter(lists).collect();
        if binding.is_empty() {
            binding = imports.iter().filter(|import| self.renames_to(import, written)).collect();
        }
        if binding.is_empty() {
            return Ok(false);
        }
        for import in &binding {
            let there = self.own_value(import.aliases(model), written).unwrap_or(written);
            if !scope.library.binds(self, file, import.source.into(), there)? {
                return Ok(false);
            }
        }
        // Another import of the package may be the one that shows where its copy lies (`from turf_lib.grass import Blade`).
        let path_of = |import: &ImportInfo| import_segments(run.text(import.source));
        let heads: Vec<_> = binding.iter().filter_map(|import| path_of(import).first().copied()).collect();
        let of_package: Vec<_> = imports.iter().map(path_of).filter(|path| path.first().is_some_and(|head| heads.contains(head))).collect();
        for holder in files {
            let root = scope.project_root(self, *holder)?;
            if self.classes_named(*holder, name).any(|class| class.extension.is_some())
                || of_package.iter().any(|path| leads_into_file(path, run.path(*holder), root))
            {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// Whether a name of the file is that of a library's class and of no class of the project. `written` is what the file
    /// writes where that is not `name`, under which the class is declared (`Side` of `import { Club as Side }`): the import
    /// that binds it says whose class it is. All that read the name of a type ask this, most of them over the classes of the
    /// tables, whose answers are kept.
    // port: src/core/symbol-linker.ts#libraryImportLookup@c90e41aca8aa
    pub(crate) fn is_library_class(self, file: FileId, name: Text, written: Text, classes: ClassIndex) -> Res<bool> {
        let find = || self.names_library_class(file, name, written, classes);
        if std::ptr::eq(classes.files, &self.tables.class_files) && std::ptr::eq(classes.at, &self.tables.class_at) {
            self.caches.packages.library_classes.get_or_try((file, name, written), find)
        } else {
            find()
        }
    }

    // port: src/core/symbol-linker.ts#importedLibraryClass@8d036aaa19e6
    fn names_library_class(self, file: FileId, name: Text, written: Text, classes: ClassIndex) -> Res<bool> {
        let (run, model, language) = (self.run, self.run.model(), self.run.language_of(file));
        let Some(facts) = run.facts_for(language) else { return Ok(false) };
        // Where an import spells a package, the one that renames a class (`{Match => Game}`) says whose `Game` is and not what
        // `Match` means here.
        let renames = |import: &ImportInfo| self.own_value(import.aliases(model), written) == Some(name);
        let local = if nested_needs_owner(run, language) && run.imports_of(file).iter().any(renames) { written } else { name };
        if run.texts.get(name).contains('.') || local == name && classes.at.has(file, name) {
            return Ok(false);
        }
        let declaring = classes.files.of(name);
        // A name whose declarations no import of the file reaches is a library's.
        if run.states(language, |facts| facts.types_only_through_imports) {
            if declaring.is_empty() || declaring.len() >= MANY_FILES {
                return Ok(false);
            }
            let seen = self.tables.name_scope.reach.of(self, file)?;
            return Ok(seen.is_some_and(|seen| !declaring.iter().any(|file| seen.binary_search_by_key(&file.index(), |seen| seen.index()).is_ok())));
        }
        if (facts.imports_bind_names.is_some() || run.states(language, |facts| facts.imported_types_shadow))
            && self.bound_by_library_import(file, name, written, declaring)?
        {
            return Ok(true);
        }
        if let Some(evidence) = facts.class_names_by_evidence {
            return self.is_imported_from_other_namespace(file, name, written, run.text(evidence.of(model).separator), declaring);
        }
        if run.states(language, |facts| facts.nested_package_lookup) {
            return self.is_out_of_namespaces(file, name, declaring);
        }
        if !run.states(language, |facts| facts.imports_declared_packages) && !run.states(language, |facts| facts.single_type_imports_shadow_package) {
            return Ok(false);
        }
        if local == name && (self.has_no_package_in_sight(file, name, declaring)? || self.is_default_library_class(file, name, classes)?) {
            return Ok(true);
        }
        for import in run.imports_of(file) {
            if self.takes_from_library(file, import, local, classes)? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Whether the import names the class, and by a path on which no file of the project declares one: neither is its package
    /// one of the project, nor one around that with the rest as the path of a nested class. It does so by the path
    /// (`import org.thirdparty.Club`) or as one of the classes it lists, by their names in the file
    /// (`import org.thirdparty.{Match => Game, Club}`: `Game` is the `Match` of the package). A wildcard does where it takes the
    /// members of the type.
    fn takes_from_library(self, file: FileId, import: &ImportInfo, local: Text, classes: ClassIndex) -> Res<bool> {
        let (run, model, source) = (self.run, self.run.model(), self.run.text(import.source));
        let ends_in = |name: Text| source.strip_suffix(run.texts.get(name)).is_some_and(|before| before.ends_with('.'));
        let glob = import.glob(model).is_some();
        let of_members = glob && ends_in(local) && !self.star_yields(file, import, local, classes, ProjectWide::Ignored)?;
        if !of_members && (glob || import.is_namespace || import.in_scope.is_some()) {
            return Ok(false);
        }
        let alias = self.own_value(import.aliases(model), local);
        let (exported, listed) = (alias.unwrap_or(local), run.specifiers(import).has(local));
        let direct = ends_in(exported);
        if !listed && (!direct || alias.is_some()) {
            return Ok(false);
        }
        let path = if direct { source.to_string() } else { [source, ".", run.texts.get(exported)].concat() };
        let relative = run.states(run.language_of(file), |facts| facts.imports_relative_to_package);
        let roots = Vec::from_iter(enclosing_prefixes(if relative { self.package_of(file) } else { "" }));
        let own_in = |package: &str| classes.files.of(exported).iter().any(|file| self.is_in_package(*file, package));
        for path in self.paths_through(file, import, &path, run.imports_of(file)) {
            let dots = || path.match_indices('.').map(|(at, _)| at);
            for root in &roots {
                // `import Outer.Club` in `package league.home`: an object of that package.
                if !root.is_empty() && self.is_declared_in(&root[..root.len() - 1], first_part(&path), classes)? {
                    return Ok(false);
                }
                for dot in dots() {
                    let package = [root, &path[..dot]].concat();
                    // `import league.home.Outer.Club`: a package of the project on the path declares `Outer`. An object that no
                    // class stands for leaves its package only, and a relative path its own part of one.
                    if self.is_declared_in(&package, first_part(&path[dot + 1..]), classes)? || relative && own_in(&package) {
                        return Ok(false);
                    }
                }
                // A path of one name has an empty package part.
                if relative && !path.contains('.') && own_in(root) {
                    return Ok(false);
                }
            }
        }
        Ok(true)
    }

    /// Whether a file of the package declares the class.
    fn is_declared_in(self, package: &str, name: &str, classes: ClassIndex) -> Res<bool> {
        let texts = &self.run.texts;
        let files = texts.find(name).map_or(&[][..], |name| classes.files.of(name));
        if files.iter().any(|file| self.is_in_package(*file, package)) {
            return Ok(true);
        }
        if files.len() < MANY_FILES {
            return Ok(false);
        }
        let declared = self.tables.name_scope.declared_paths(self)?;
        Ok(texts.find(&[package, ".", name].concat()).is_some_and(|path| declared.contains(path)))
    }

    /// Whether the name is one of the library's classes that the language has in scope without an import, and nothing in the
    /// file reaches a class of the project: no import spells the name, no wildcard is one of a class, which brings those in it,
    /// the project declares nested classes of the name only, and the file inherits from none of their owners.
    // port: src/core/symbol-linker.ts#defaultImportedLibraryClass@9104e542528e
    fn is_default_library_class(self, file: FileId, name: Text, classes: ClassIndex) -> Res<bool> {
        let (run, model) = (self.run, self.run.model());
        let defaults = run.facts_for(run.language_of(file)).and_then(|facts| facts.default_imported_classes);
        if !run.texts.in_model(name).is_some_and(|name| defaults.is_some_and(|defaults| defaults.has(model, name))) {
            return Ok(false);
        }
        let reaches = |import: &ImportInfo| {
            let source = run.text(import.source);
            let ends = || source.strip_suffix(run.texts.get(name)).is_some_and(|before| before.ends_with('.'));
            let of_class = || source.rsplit('.').next().is_some_and(|last| last.starts_with(|first: char| first.is_ascii_uppercase()));
            let opens = import.glob(model).is_some() || import.is_namespace || run.specifiers(import).is_empty();
            self.binds(import, name) || ends() || opens && of_class()
        };
        let declaring = classes.files.of(name);
        if run.imports_of(file).iter().any(reaches) || declaring.is_empty() || declaring.len() >= MANY_FILES {
            return Ok(false);
        }
        for holder in declaring {
            if self.top_level_class(*holder, name)? {
                return Ok(false);
            }
        }
        Ok(!declaring.iter().any(|holder| self.inherits_from_owner(file, *holder, name, classes)))
    }

    /// Where a class goes by its namespace, whether an import of the file spells a class of the name in a namespace that none of
    /// its declarations states (`use Stadium\HttpClient;` beside `League\Api\HttpClient`). One that states no namespace leaves
    /// it open.
    // port: src/core/symbol-linker.ts#importedFromOtherNamespace@a749d5913f70
    fn is_imported_from_other_namespace(self, file: FileId, name: Text, written: Text, separator: &str, files: &[FileId]) -> Res<bool> {
        let run = self.run;
        let mut declaring = files.iter().filter(|holder| run.language_of(**holder) == run.language_of(file)).peekable();
        let Some(import) = self.type_import_of(file, name, written)?.filter(|_| declaring.peek().is_some()) else { return Ok(false) };
        if declaring.clone().count() >= MANY_FILES {
            return Ok(false);
        }
        let bare = |path: &str| path.strip_prefix(separator).unwrap_or(path).to_lowercase();
        let path = bare(run.text(import.source));
        Ok(declaring.all(|holder| {
            let of_file = || run.analysis(*holder).declared_namespace.map(Text::from);
            self.classes_named(*holder, name).all(|class| {
                let namespace = run.texts.get(run.class_namespace(class).or_else(of_file).unwrap_or(Text::EMPTY));
                !namespace.is_empty() && bare(&[namespace, separator, run.texts.get(name)].concat()) != path && bare(namespace) != path
            })
        }))
    }

    /// The files whose classes the file may mean by a name.
    fn of_type_space(self, file: FileId, files: &[FileId]) -> Vec<FileId> {
        files.iter().copied().filter(|holder| same_type_space(self.run, file, *holder)).collect()
    }

    /// Whether every declaration of the name is a class at the top of its file, which `hidden` says the file cannot see. A
    /// nested class, which goes by its owner, an import that binds the name, and a name that the file writes behind a qualifier
    /// too leave it open.
    // port: src/core/symbol-linker.ts#declaredOnlyOutOfSight@c69ef87f3113
    fn is_out_of_sight(self, file: FileId, name: Text, files: &[FileId], hidden: impl Fn(FileId) -> Res<bool>) -> Res<bool> {
        if files.len() >= MANY_FILES || self.import_binds_type(file, name)? {
            return Ok(false);
        }
        let declaring = self.of_type_space(file, files);
        for holder in &declaring {
            if !self.top_level_class(*holder, name)? || !hidden(*holder)? {
                return Ok(false);
            }
        }
        Ok(!declaring.is_empty() && !self.tables.name_scope.written_by_path(self, file)?.contains(name))
    }

    /// Whether the file gives a type its own name by its whole path (`using Club = Stadium.Club;`) and no declaration of the
    /// name lies on that path. The alias goes before a namespace that the file opens. A declaration in a namespace of the file
    /// or around it, or in none, goes before the alias or leaves it open, as does a second alias that leads into the project
    /// (the other branch of an `#if`).
    // port: src/core/symbol-linker.ts#aliasOfLibraryType@a8e00069fc16
    fn is_alias_of_library_type(self, file: FileId, name: Text, files: &[FileId]) -> bool {
        let (run, simple) = (self.run, self.run.texts.get(name));
        let aliases = |import: &&ImportInfo| !import.is_namespace && import.in_scope.is_none() && run.specifiers(import).has(name);
        let paths: Vec<&str> = run.imports_of(file).iter().filter(aliases).map(|import| run.text(import.source)).collect();
        let whole = |path: &&str| path.strip_suffix(simple).is_some_and(|before| before.ends_with('.'));
        if paths.is_empty() || !paths.iter().all(whole) || files.len() >= MANY_FILES {
            return false;
        }
        let is_at_or_below = |path: &str, package: &str| path.strip_prefix(package).is_some_and(|rest| rest.is_empty() || rest.starts_with('.'));
        let may_be_meant = |namespace: &str| {
            let declared = [".", namespace, ".", simple].concat();
            // The path may be written from a namespace around the file, and may go through an outer class.
            let on_path = |path: &&str| path.strip_prefix(namespace).is_some_and(|rest| rest.starts_with('.')) || declared.ends_with(&[".", path].concat());
            namespace.is_empty() || own_packages(self, file).any(|own| is_at_or_below(own, namespace)) || paths.iter().any(on_path)
        };
        let declaring = self.of_type_space(file, files);
        let outside = |holder: &FileId| self.classes_named(*holder, name).all(|class| !may_be_meant(package_at(run, run.analysis(*holder), Some(class.line))));
        !declaring.is_empty() && declaring.iter().all(outside)
    }

    /// Where a bare name is looked up through nested namespaces, whether no declaration of it is in sight of the file: each is a
    /// class at the top of a namespace that neither holds the file's own nor is opened by the file or its sub-project
    /// (`using System.Net.Http;` beside `League.Api.HttpClient`). One in no namespace leaves it open.
    // port: src/core/symbol-linker.ts#outOfNamespaceScope@be058c0dce75
    fn is_out_of_namespaces(self, file: FileId, name: Text, files: &[FileId]) -> Res<bool> {
        if self.is_alias_of_library_type(file, name, files) {
            return Ok(true);
        }
        let run = self.run;
        self.is_out_of_sight(file, name, files, |holder| {
            let visible = self.tables.name_scope.namespaces(self, file)?;
            let sees = |path: &str| run.texts.find(path).is_some_and(|path| visible.contains(path));
            Ok(self.classes_named(holder, name).all(|class| {
                let namespace = package_at(run, run.analysis(holder), Some(class.line));
                !namespace.is_empty() && !sees(namespace) && !sees(&[namespace, ".", run.texts.get(name)].concat())
            }))
        })
    }

    /// Where an import names a declared package, whether every declaration of the name is a class at the top of a package that
    /// the file neither shares nor imports (`import java.net.http.*;` beside an `HttpClient` of another package).
    // port: src/core/symbol-linker.ts#noPackageInSight@b3a7f1c98fb4
    fn has_no_package_in_sight(self, file: FileId, name: Text, files: &[FileId]) -> Res<bool> {
        let judged = !self.package_of(file).is_empty() && nested_needs_owner(self.run, self.run.language_of(file));
        Ok(judged && self.is_out_of_sight(file, name, files, |holder| Ok(!self.package_visible(file, holder, name, None)?))?)
    }
}

fn first_part(path: &str) -> &str {
    path.split('.').next().unwrap_or(path)
}

#[cfg(test)]
mod tests {
    use super::super::tests::{import, imports, type_references};
    use super::*;
    use crate::tests::{class, fields, list, with_shared, Given};
    use link_api::{Hooks, ImportedFile};

    /// An import names the file of its path.
    static HOOKS: Hooks = Hooks { imported_file: Some(|_, source, cx| cx.file(source).map_or(ImportedFile::Outside, ImportedFile::At)), ..Hooks::NONE };

    /// `stadium` is a library.
    const SHARED: &str = r#""externalModulePrefixes":["stadium"]"#;
    const OF_PACKAGE: &str = r#""importsDeclaredPackages":true"#;
    const RELATIVE: &str = r#""importsDeclaredPackages":true,"importsRelativeToPackage":true"#;
    const GLOB: &str = r#""glob":true"#;
    const NAMESPACE: &str = r#""isNamespace":true"#;

    fn with_files<T>(stated: &str, files: &[(&str, &str)], ask: impl FnOnce(Cx) -> T) -> T {
        with_shared(SHARED, Given { language: "scala", hooks: &HOOKS, stated, files, ..Given::default() }, |_, _| (), ask)
    }

    fn classes(rows: &[String]) -> String {
        list("classes", rows)
    }

    fn club(more: &str) -> String {
        class("Club", [2, 3], &[], more)
    }

    fn of(package: &str, holds: &[&str]) -> String {
        let package = format!(r#""packageName":"{package}""#);
        fields(&[&[package.as_str()], holds].concat())
    }

    /// Whether `Club`, which `a.scala` writes as `written`, is a library's.
    fn is_library_class(stated: &str, holds: &str, written: &str, others: &[(&str, String)]) -> bool {
        let files: Vec<(&str, &str)> = [("a.scala", holds)].into_iter().chain(others.iter().map(|(path, holds)| (*path, holds.as_str()))).collect();
        with_files(stated, &files, |cx| {
            let [name, written] = ["Club", written].map(|name| cx.name(name));
            let ask = || cx.is_library_class(cx.file_of("a.scala"), name, written, ClassIndex::of(cx)).unwrap();
            let first = ask();
            assert_eq!(ask(), first, "the kept answer");
            first
        })
    }

    #[test]
    fn a_path_of_an_import_has_parts() {
        assert_eq!(import_segments(r"stadium::Club.kit/size\last"), ["stadium", "Club", "kit", "size", "last"]);
        assert_eq!(import_segments("@stadium//clubs."), ["@stadium", "clubs"]);
        assert_eq!([import_segments(""), import_segments("a:b")], [vec![], vec!["a:b"]]);
    }

    #[test]
    fn a_path_leads_into_a_file_by_its_end_or_from_the_root_of_the_project() {
        let leads = |path: &[&str], file: &str, root: &str| leads_into_file(path, file, root);
        assert!(leads(&["turf", "grass"], "libs/turf/grass.py", "") && leads(&["turf", "grass"], "turf/grass.py", ""));
        assert!(!leads(&["turf", "grass"], "libs/myturf/grass.py", "") && !leads(&["turf", "grass"], "libs/turf/grass.a-b", ""));
        assert!(leads(&["turf", "grass"], "libs/turf/grass", ""), "a file without an ending");
        assert!(!leads(&["grass"], "libs/grass.py", ""), "a lone name may be that of a wrapper");
        assert!(leads(&["turf"], "turf/grass.py", "") && leads(&["turf"], "app/turf/grass.py", "app"));
        assert!(!leads(&["turf"], "app/turf/grass.py", "") && !leads(&["turf"], "apple/turf/grass.py", "app") && !leads(&["turf"], "app/turf.py", "app"));
        assert!(!leads(&[], "turf/grass.py", ""));
    }

    #[test]
    fn the_type_import_of_a_name_binds_what_the_file_writes() {
        let rows = [
            import("one", &["Club"], ""),
            import("two", &["Side"], r#""isType":true,"aliases":{"Side":"Club"}"#),
            import("three", &["Club"], r#""isType":true"#),
            import("four", &["Kit"], r#""isType":true,"aliases":{"Kit":"Club"}"#),
        ];
        with_files("", &[("a.scala", &imports(&rows))], |cx| {
            let file = cx.file_of("a.scala");
            let of = |name: &str, written: &str| cx.type_import_of(file, cx.name(name), cx.name(written)).unwrap().map(|import| cx.run.text(import.source));
            assert_eq!([of("Club", "Side"), of("Club", "Club"), of("Side", "Side"), of("Cup", "Cup")], [Some("two"), Some("three"), None, None]);
            let binds = ["Club", "Side", "Cup"].map(|name| cx.import_binds_type(file, cx.name(name)).unwrap());
            assert_eq!(binds, [true, true, false]);
        });
        with_files("", &[("a.scala", &imports(&[import("one", &["Side"], r#""aliases":{"Side":"Club"}"#)]))], |cx| {
            assert_eq!(cx.import_binds_type(cx.file_of("a.scala"), cx.name("Club")), Ok(true), "as what another name stands for");
        });
    }

    #[test]
    fn a_type_is_of_the_library_that_every_import_of_it_names() {
        let bound = |rows: &[String], written: &str, holder: (&str, &str)| {
            with_files("", &[("a.scala", &imports(rows)), holder], |cx| {
                let holders = [cx.file_of(holder.0)];
                cx.bound_by_library_import(cx.file_of("a.scala"), cx.name("Club"), cx.name(written), &holders).unwrap()
            })
        };
        let declared = classes(&[club("")]);
        let there = ("club.scala", declared.as_str());
        let from = |source: &str| import(source, &["Club"], "");
        assert!(bound(&[from("stadium.clubs")], "Club", there));
        assert!(!bound(&[], "Club", there) && !bound(&[from("league")], "Club", there) && !bound(&[from("stadium"), from("league")], "Club", there));
        let side = import("stadium", &["Side"], r#""aliases":{"Side":"Club"}"#);
        assert!(bound(std::slice::from_ref(&side), "Side", there) && bound(&[side], "Club", there), "no other one binds the name that is renamed");
        let renames = import("stadium", &["Club"], r#""aliases":{"Kit":"Club"}"#);
        assert!(!bound(&[renames, from("league")], "Club", there), "one that lists what it renames does not bind it");
        let part = classes(&[club(r#""extension":true"#)]);
        assert!(!bound(&[from("stadium")], "Club", ("club.scala", &part)), "a part of the type in the project");
        assert!(!bound(&[from("stadium")], "Club", ("stadium/club.scala", &declared)), "a copy of the package");
        assert!(!bound(&[from("stadium"), import("stadium.turf", &["Grass"], "")], "Club", ("libs/stadium/turf.scala", &declared)), "another import shows it");
        assert!(bound(&[from("stadium"), import("league.turf", &["Grass"], "")], "Club", ("libs/league/turf.scala", &declared)));
    }

    #[test]
    fn a_name_that_no_language_rule_reads_is_no_library_class() {
        let holds = imports(&[import("stadium", &["Club"], "")]);
        let there = || [("club.scala", classes(&[club("")]))];
        assert!(!is_library_class("", &holds, "Club", &there()));
        let shadow = r#""importedTypesShadow":true"#;
        assert!(is_library_class(shadow, &holds, "Club", &there()));
        assert!(is_library_class(r#""importsBindNames":{}"#, &holds, "Club", &there()));
        assert!(!is_library_class(shadow, &fields(&[&holds, &classes(&[club("")])]), "Club", &there()), "the file declares it");
        with_files(shadow, &[("a.scala", &imports(&[import("stadium", &["Cup.Club"], "")]))], |cx| {
            let name = cx.name("Cup.Club");
            assert_eq!(cx.is_library_class(cx.file_of("a.scala"), name, name, ClassIndex::of(cx)), Ok(false), "a path");
        });
    }

    #[test]
    fn a_name_that_no_import_reaches_is_a_librarys_where_types_come_through_imports() {
        let stated = r#""has":{"importedFile":true},"typesOnlyThroughImports":true"#;
        let holds = imports(&[import("kit.scala", &[], "")]);
        let club = classes(&[club("")]);
        let kit = |holds: &str| ("kit.scala", holds.to_string());
        assert!(is_library_class(stated, &holds, "Club", &[kit(""), ("club.scala", club.clone())]));
        assert!(!is_library_class(stated, &holds, "Club", &[kit(&club)]));
        assert!(!is_library_class(stated, &holds, "Club", &[kit("")]), "nobody declares it");
        assert!(
            !is_library_class(r#""typesOnlyThroughImports":true"#, &holds, "Club", &[kit(""), ("club.scala", club.clone())]),
            "what the file reaches is not known"
        );
        let many: Vec<(String, String)> = (0..8).map(|at| (format!("club{at}.scala"), club.clone())).collect();
        let many: Vec<(&str, String)> = many.iter().map(|(path, holds)| (path.as_str(), holds.clone())).collect();
        let few = [&[kit("")], &many[..7]].concat();
        assert_eq!([&few[..], &[&[kit("")], &many[..]].concat()].map(|others| is_library_class(stated, &holds, "Club", others)), [true, false]);
    }

    #[test]
    fn a_type_import_of_another_namespace_is_a_librarys() {
        let stated = r#""classNamesByEvidence":{"separator":"\\"}"#;
        let holds = |source: &str| imports(&[import(source, &["Club"], r#""isType":true"#)]);
        let there = |namespace: &str, more: &str| ("club.scala", fields(&[&classes(&[club(&format!(r#""namespace":"{namespace}""#))]), more]));
        let is = |source: &str, other: (&str, String)| is_library_class(stated, &holds(source), "Club", &[other]);
        assert!(is(r"Turf\\Club", there(r"League\\Api", "")));
        assert!(!is(r"\\league\\api\\Club", there(r"League\\Api", "")), "in any letter case, and with a separator before it");
        assert!(!is(r"League\\Api", there(r"League\\Api", "")), "the namespace itself");
        assert!(!is(r"Turf\\Club", there("", "")), "one that states no namespace leaves it open");
        assert!(is(r"Turf\\Club", ("club.scala", fields(&[&classes(&[club("")]), r#""declaredNamespace":"League""#]))));
        assert!(!is_library_class(stated, "", "Club", &[there("League", "")]), "no import says it");
        assert!(!is_library_class(stated, &holds(r"Turf\\Club"), "Club", &[]), "nobody declares it");
        let many: Vec<(String, String)> = (0..8).map(|at| (format!("club{at}.scala"), there("League", "").1)).collect();
        let many: Vec<(&str, String)> = many.iter().map(|(path, holds)| (path.as_str(), holds.clone())).collect();
        assert_eq!([7, 8].map(|count| is_library_class(stated, &holds(r"Turf\\Club"), "Club", &many[..count])), [true, false]);
    }

    #[test]
    fn a_name_out_of_the_namespaces_of_the_file_is_a_librarys() {
        let stated = r#""nestedPackageLookup":true"#;
        let there = |package: &str| [("club.scala", of(package, &[&classes(&[club("")])]))];
        let is = |more: &[&str], package: &str| is_library_class(stated, &of("League.Home", more), "Club", &there(package));
        assert!(is(&[], "Cup"));
        assert!(!is(&[], "League") && !is(&[], "League.Home"), "a namespace around the file");
        assert!(!is(&[&imports(&[import("Cup", &[], NAMESPACE)])], "Cup"));
        assert!(!is(&[&imports(&[import("Cup.Club", &[], NAMESPACE)])], "Cup"), "an import that opens the class");
        assert!(!is(&[&imports(&[import("Turf", &["Club"], "")])], "Cup"), "an import binds the name");
        assert!(!is(&[&type_references("a.scala", &["Cup.Club"])], "Cup"), "the file writes it behind a qualifier too");
        assert!(!is_library_class(stated, &of("League", &[]), "Club", &[("club.scala", classes(&[club("")]))]), "in no namespace");
        let nested = classes(&[class("Outer", [1, 9], &[], ""), club("")]);
        assert!(!is_library_class(stated, &of("League", &[]), "Club", &[("club.scala", of("Cup", &[&nested]))]), "a nested class");
        assert!(!is_library_class(stated, &of("League", &[]), "Club", &[]));
    }

    #[test]
    fn an_alias_of_a_whole_path_goes_before_a_namespace_that_the_file_opens() {
        let stated = r#""nestedPackageLookup":true"#;
        let alias = |path: &str| import(path, &["Club"], "");
        let is = |rows: &[String], package: &str| {
            is_library_class(stated, &of("League.Home", &[&imports(rows)]), "Club", &[("club.scala", of(package, &[&classes(&[club("")])]))])
        };
        let opens = import("Cup", &[], NAMESPACE);
        assert!(is(&[alias("Stadium.Club"), opens.clone()], "Cup"));
        assert!(!is(&[alias("Cup.Club")], "Cup") && !is(&[alias("Cup.Outer.Club")], "Cup") && !is(&[alias("Api.Club")], "Cup.Api"), "on the path");
        assert!(!is(&[alias("Stadium.Club")], "League") && !is(&[alias("Stadium.Club")], ""), "around the file, and in none");
        assert!(!is(&[alias("Stadium.Club"), alias("Cup.Club")], "Cup"), "a second one that leads into the project");
        assert!(!is(&[alias("Stadium.Kit"), opens], "Cup"), "another type under the name");
    }

    #[test]
    fn an_import_of_a_package_that_nobody_declares_takes_from_a_library() {
        let there = |package: &str| [("club.scala", of(package, &[&classes(&[club("")])]))];
        let is = |stated: &str, row: String, package: &str| is_library_class(stated, &of("league.home", &[&imports(&[row])]), "Club", &there(package));
        let by = |row: String| is(OF_PACKAGE, row, "league.home");
        assert!(by(import("org.stadium.Club", &[], "")) && by(import("org.stadium", &["Club"], "")));
        let members = import("org.stadium.Club", &[], GLOB);
        let nested = [("club.scala", of("league.home", &[&classes(&[class("Outer", [1, 9], &[], ""), club("")])]))];
        assert!(is_library_class(OF_PACKAGE, &of("league.home", &[&imports(std::slice::from_ref(&members))]), "Club", &nested));
        assert!(!by(members), "it yields to the class of the package");
        assert!(is(r#""singleTypeImportsShadowPackage":true"#, import("org.stadium.Club", &[], ""), "league.home"));
        assert!(!is(r#""importedTypesShadow":true"#, import("org.stadium.Club", &[], ""), "league.home"));
        assert!(!by(import("org.stadium.Clubs", &[], "")) && !by(import("org.stadium", &[], GLOB)) && !by(import("org.stadium.Club", &[], NAMESPACE)));
        assert!(!by(import("org.stadium.Club", &[], r#""inScope":{"module":"org"}"#)));
        assert!(!is(OF_PACKAGE, import("league.cup.Club", &[], ""), "league.cup"), "a file of the package declares it");
        assert!(!is(OF_PACKAGE, import("league.cup.Club.Inner", &["Club"], ""), "league.cup"), "and what is nested there");
        assert!(is(OF_PACKAGE, import("cup.Club", &[], ""), "league.cup") && !is(RELATIVE, import("cup.Club", &[], ""), "league.cup"), "a relative path");
        assert!(!is(RELATIVE, import("Club.Club", &[], ""), "league.home"), "an object of the package of the file");
    }

    #[test]
    fn an_import_that_renames_says_whose_class_the_new_name_is() {
        let renames = of("league.home", &[&imports(&[import("org.stadium", &["Side"], r#""aliases":{"Side":"Club"}"#)])]);
        let there = [("club.scala", of("league.home", &[&classes(&[club("")])]))];
        assert!(is_library_class(OF_PACKAGE, &renames, "Side", &there));
        assert!(!is_library_class(OF_PACKAGE, &renames, "Club", &there), "`Club` stays that of the package");
        let own = fields(&[&renames, &classes(&[club("")])]);
        assert!(is_library_class(OF_PACKAGE, &own, "Side", &[]), "whatever class of the name the file has");
    }

    #[test]
    fn a_class_that_many_files_declare_is_found_by_its_whole_path() {
        let many: Vec<(String, String)> = (0..9).map(|at| (format!("club{at}.scala"), of(&format!("league.p{at}"), &[&classes(&[club("")])]))).collect();
        let files: Vec<(&str, &str)> = many.iter().map(|(path, holds)| (path.as_str(), holds.as_str())).collect();
        with_files(OF_PACKAGE, &files, |cx| {
            let all = ClassIndex::of(cx);
            let declared = |package: &str, name: &str| cx.is_declared_in(package, name, all).unwrap();
            assert!(declared("league.p0", "Club") && declared("league.p8", "Club"));
            assert!(!declared("league", "Club") && !declared("league.p0", "Kit"));
            // The list of the files that declare a name may lack one.
            let mut some = crate::tables::ClassFiles::default();
            some.0.set(cx.name("Club"), cx.tables.class_files.of(cx.name("Club"))[..8].to_vec());
            let short = ClassIndex { files: &some, at: all.at };
            assert_eq!(cx.is_declared_in("league.p8", "Club", short), Ok(true));
        });
    }

    #[test]
    fn a_class_that_the_language_has_in_scope_is_the_librarys() {
        let stated = fields(&[OF_PACKAGE, r#""defaultImportedClasses":["Club"]"#]);
        let nested = || of("cup", &[&classes(&[class("Outer", [1, 9], &[], ""), club("")])]);
        let is = |more: &[&str]| is_library_class(&stated, &of("league", more), "Club", &[("club.scala", nested())]);
        assert!(is(&[]));
        assert!(!is_library_class(OF_PACKAGE, &of("league", &[]), "Club", &[("club.scala", nested())]), "the language has no such class");
        assert!(is(&[&imports(&[import("cup.kits", &[], GLOB)])]) && !is(&[&imports(&[import("cup.Outer", &[], GLOB)])]), "a wildcard of a class");
        assert!(!is(&[&imports(&[import("cup.Outer", &[], "")])]) && is(&[&imports(&[import("cup.Outer", &["tune"], "")])]));
        assert!(!is(&[&imports(&[import("cup.Outer", &["Club"], "")])]) && !is(&[&imports(&[import("cup.Outer.Club", &[], "")])]));
        assert!(!is(&[&classes(&[class("Match", [1, 5], &[], r#""extends":"Outer""#)])]), "inherited from the class around it");
        let top = [("club.scala", of("league", &[&classes(&[club("")])]))];
        assert!(!is_library_class(&stated, &of("league", &[]), "Club", &top) && !is_library_class(&stated, &of("league", &[]), "Club", &[]));
    }

    #[test]
    fn a_class_of_a_package_that_the_file_does_not_see_is_a_librarys() {
        let there = |holds: &str| [("club.scala", of("cup", &[holds]))];
        let top = classes(&[club("")]);
        let is = |package: &str, more: &[&str]| is_library_class(OF_PACKAGE, &of(package, more), "Club", &there(&top));
        assert!(is("league", &[]));
        assert!(!is("cup", &[]) && !is("", &[]), "a file of the package, and one without any");
        assert!(!is("league", &[&imports(&[import("cup", &[], GLOB)])]));
        assert!(!is("league", &[&type_references("a.scala", &["turf.Club"])]), "the file writes it behind a qualifier too");
        assert!(!is_library_class(r#""singleTypeImportsShadowPackage":true"#, &of("league", &[]), "Club", &there(&top)), "no rule on packages");
        assert!(!is_library_class(OF_PACKAGE, &of("league", &[]), "Club", &there(&classes(&[class("Outer", [1, 9], &[], ""), club("")]))));
    }
}
