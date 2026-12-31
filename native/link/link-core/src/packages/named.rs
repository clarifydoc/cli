//! By which path a class goes, and which files can name it.

use crate::basics::names::after_last;
use crate::context::{ClassIndex, ProjectWide};
use crate::groups::add_once;
use crate::languages::{nested_needs_owner, of_type_space};
use crate::shape::{before, behind};
use crate::tables::stands_around;
use crate::type_files::inherits::holds_class;
use crate::Cx;
use js_regex::js_regex;
use link_api::Text;
use link_shared::written::ends_with_part;
use model::{FileId, ImportInfo};
use std::borrow::Borrow;

/// How many ways an import may be read through others.
const MOST_PATHS: usize = 8;

/// A path from the root of the packages, as Scala writes it (`_root_.league.Club`).
// port: src/core/symbol-linker.ts#fromImportRoot@efa6e04f5488
pub(crate) fn from_import_root(path: &str) -> &str {
    path.strip_prefix("_root_.").unwrap_or(path)
}

/// The packages around one and then itself, the outermost first (`league`, `league.home`). None for the empty name.
pub(crate) fn packages_around(package: &str) -> impl DoubleEndedIterator<Item = &str> {
    let ends = package.match_indices('.').map(|(at, _)| at).chain((!package.is_empty()).then_some(package.len()));
    ends.map(|end| &package[..end])
}

/// What an import may stand behind where it is read against the package of its file: nothing, and each package around it with
/// its dot (in `package league.home` an `import cup._` may mean `league.cup`).
// port: src/core/symbol-linker.ts#enclosingPrefixes@05879fbbaf09
pub(crate) fn enclosing_prefixes(package: &str) -> impl Iterator<Item = String> + '_ {
    std::iter::once(String::new()).chain(packages_around(package).map(|package| format!("{package}.")))
}

impl<'m> Cx<'_, 'm> {
    /// The package that the file states for all of itself, empty for none.
    pub(crate) fn package_of(self, file: FileId) -> &'m str {
        self.run.analysis(file).package_name(self.run.model()).map_or("", |name| self.run.text(name))
    }

    /// The package of the file or, where it states none, the namespace that it declares; empty for neither.
    pub(crate) fn package_or_namespace_of(self, file: FileId) -> &'m str {
        let analysis = self.run.analysis(file);
        analysis.package_name(self.run.model()).or(analysis.declared_namespace).map_or("", |name| self.run.text(name))
    }

    /// The path that an import names the class of the file by: its package, the classes around it and its name. `None` for a
    /// class that the file does not declare and for a file without a package.
    // port: src/core/symbol-linker.ts#declaredPathOf@109ccfa1d667
    pub(crate) fn declared_path_of(self, holder: FileId, name: Text) -> Option<Text> {
        let (run, package) = (self.run, self.package_of(holder));
        let own = self.first_class(holder, name).filter(|_| !package.is_empty())?;
        let mut owners: Vec<_> = run.analysis(holder).classes.of(run.model()).iter().filter(|class| holds_class(class, own)).collect();
        owners.sort_by_key(|class| class.line);
        let mut path = package.to_string();
        for part in owners.into_iter().map(|class| run.class_name(class)).chain([name]) {
            path.push('.');
            path.push_str(run.texts.get(part));
        }
        Some(run.texts.keep(&path))
    }

    /// Whether the import, whose path ends in the name, brings what that type holds and never the name: a wildcard, or where
    /// a package holds its top-level classes only, a list of other names (`import league.Club.{tune}`).
    // port: src/core/symbol-linker.ts#importsMembersOf@66bcf35edd66
    fn imports_members_of(self, file: FileId, import: &ImportInfo, name: Text) -> bool {
        let before = self.run.text(import.source).strip_suffix(self.run.texts.get(name));
        if !before.is_some_and(|before| before.ends_with(['\\', '/', '.', ':'])) {
            return false;
        }
        let others = || !self.run.specifiers(import).is_empty() && !self.names(import, name);
        import.glob(self.run.model()).is_some() || others() && nested_needs_owner(self.run, self.run.language_of(file))
    }

    /// Whether the import of a type's members (`import static league.Club.*;`) leaves the name that its path ends in to
    /// another class: one that the file declares, that another import names, that its package or a wildcard of a package holds
    /// at top level, or that the look-up through nested namespaces finds. The class of the import stays where the file sees no
    /// other one, and where a class of the file inherits the name: that hides the one of the package.
    // port: src/core/symbol-linker.ts#starYields@ff78b0dc3367
    pub(crate) fn star_yields(self, file: FileId, import: &ImportInfo, name: Text, classes: ClassIndex, project_wide: ProjectWide) -> bool {
        if !self.imports_members_of(file, import, name) {
            return false;
        }
        let (run, model, imports) = (self.run, self.run.model(), self.run.imports_of(file));
        let declaring = classes.files.of(name);
        let is_own = |holder: &FileId| self.declared_path_of(*holder, name) == Some(import.source.into());
        let own: Vec<FileId> = declaring.iter().copied().filter(is_own).collect();
        if own.contains(&file) || own.iter().any(|holder| self.inherits_from_owner(file, *holder, name, classes)) {
            return false;
        }
        if run.analysis(file).classes.of(model).iter().any(|class| class.extension.is_none() && run.class_name(class) == name) {
            return true;
        }
        let names_it =
            |other: &ImportInfo| run.specifiers(other).has(name) || !self.imports_members_of(file, other, name) && self.spelled_path(other, name).is_some();
        if imports.iter().any(|other| !other.is_namespace && names_it(other)) {
            return true;
        }
        if run.states(run.language_of(file), |facts| facts.nested_package_lookup) {
            let mut top_level = of_type_space(run, file, declaring);
            top_level.retain(|holder| self.top_level_class(*holder, name));
            let seen = self.nested_package_level(file, &top_level, |holder| self.package_of(holder), project_wide, self.package_of(file));
            return !seen.is_empty() && !seen.iter().any(|holder| own.contains(holder));
        }
        let may_hold = |holder: &FileId| nested_needs_owner(run, run.language_of(*holder)) && !own.contains(holder) && self.top_level_class(*holder, name);
        declaring.iter().filter(|holder| may_hold(holder)).any(|holder| {
            // Two files without a package share the one that has no name.
            let package = self.package_of(*holder);
            package == self.package_of(file) || imports.iter().any(|import| import.glob(model).is_some() && run.text(import.source) == package)
        })
    }

    /// The path that the import spells for the name (`import league.Outer.Inner`, `import league.Outer.{Inner}`). `None` where
    /// it gives the name to another one. The path of a wildcard is not the name of a class where it yields
    /// ([`Cx::star_yields`]).
    // port: src/core/symbol-linker.ts#spelledPath@cee17356ab32
    pub(crate) fn spelled_path(self, import: &ImportInfo, name: Text) -> Option<Text> {
        let (source, own) = (self.run.text(import.source), self.run.texts.get(name));
        if self.run.renames_to(import, name) {
            return None;
        }
        if after_last(source, ".") == own {
            return Some(import.source.into());
        }
        self.run.specifiers(import).has(name).then(|| self.run.texts.keep(&[source, ".", own].concat()))
    }

    /// Whether the import lists the name, ends in it or gives it to another one. A wildcard that ends in it may still yield
    /// ([`Cx::star_yields`]).
    // port: src/core/symbol-linker.ts#importNamesType@4c3aa955a549
    pub(crate) fn import_names_type(self, import: &ImportInfo, name: Text) -> bool {
        let last = self.run.text(import.source).rsplit(['\\', '/', '.', ':']).next();
        self.names(import, name) || last == Some(self.run.texts.get(name))
    }

    /// Whether the import brings other names only where `written`, the name that the file writes for the type, is bound without
    /// it: by an import that renames the type (`written` is its alias), or by a declaration of the file itself (`own`), which a
    /// part that only adds to a type is not. Anywhere else such an import is still the best trace of the type.
    // port: src/core/symbol-linker.ts#bringsAnother@a18f4909fa47
    pub(crate) fn brings_another(self, import: &ImportInfo, name: Text, written: Text, own: bool) -> bool {
        (written != name || own) && self.run.binds_other_names(import, written)
    }

    /// Whether an import of the file gives a namesake of the class it declares itself (`own`) another name (`import { Club as
    /// Side }` beside `class Club`): the two are different types, and the bare name is the file's own.
    // port: src/core/symbol-linker.ts#ownBesideNamesake@b87b1b938843
    pub(crate) fn own_beside_namesake(self, file: FileId, name: Text, written: Text, own: bool) -> bool {
        let renamed = |import: &ImportInfo| self.import_names_type(import, name) && self.run.binds_other_names(import, name);
        written == name && own && self.run.imports_of(file).iter().any(renamed)
    }

    /// The files at the first level of the packages around the file that holds any: its own package, each one around that, the
    /// innermost first, the one without a name, then those that its namespace imports name and those of its sub-project. Only
    /// that last level may hold several packages. `package_of` is the package of one of `files`, and `own` that of the place
    /// that is asked about: the package of the file, unless the class around the place has another one.
    // port: src/core/symbol-linker.ts#nestedPackageLevel@330bd91830d5
    pub(crate) fn nested_package_level(
        self,
        file: FileId,
        files: &[FileId],
        package_of: impl Fn(FileId) -> &'m str,
        project_wide: ProjectWide,
        own: &str,
    ) -> Vec<FileId> {
        for level in packages_around(own).rev().chain([""]) {
            let hits: Vec<FileId> = files.iter().copied().filter(|file| package_of(*file) == level).collect();
            if !hits.is_empty() {
                return hits;
            }
        }
        let of_project = match project_wide {
            ProjectWide::Read => self.project_imports_of(file),
            ProjectWide::Ignored => &[],
        };
        let imports = self.run.imports_of(file);
        let imported = |package: &str| {
            imports.iter().any(|import| import.is_namespace && self.run.text(import.source) == package)
                || of_project.iter().any(|source| self.run.texts.get(*source) == package)
        };
        files.iter().copied().filter(|file| imported(package_of(*file))).collect()
    }

    /// Whether the file declares a class of the name that no other one encloses: a member of its package.
    // port: src/core/symbol-linker.ts#topLevelClass@3d7e4b9211b3
    pub(crate) fn top_level_class(self, file: FileId, name: Text) -> bool {
        let Some(own) = self.first_class(file, name) else { return false };
        !self.run.analysis(file).classes.of(self.run.model()).iter().any(|class| stands_around(class, own))
    }

    /// Whether the file states this package for all of itself and declares the class at its top level.
    pub(crate) fn declares_in_package(self, file: FileId, package: &str, name: Text) -> bool {
        self.is_in_package(file, package) && self.top_level_class(file, name)
    }

    /// Where a package holds its top-level classes only, whether the file can name such a class of `holder` bare: it is of the
    /// same package, an import names the package or the class, or goes through a declaration of `holder`, or the file writes
    /// the type through its package. A file without a package and a nested class are not judged. `written` is the name that
    /// the file writes, where it is known: an import that gives the class another name brings it only under that.
    pub(crate) fn package_visible(self, file: FileId, holder: FileId, name: Text, written: Option<Text>) -> bool {
        self.package_visible_through(file, holder, name, written, self.run.imports_of(file))
    }

    /// The same, as if the file had these imports only.
    // port: src/core/symbol-linker.ts#packageVisible@dfa3416382a3
    pub(crate) fn package_visible_through<I: Borrow<ImportInfo>>(self, file: FileId, holder: FileId, name: Text, written: Option<Text>, imports: &[I]) -> bool {
        let (run, model) = (self.run, self.run.model());
        let (own, package) = (self.package_of(file), self.package_of(holder));
        if own.is_empty() || own == package || !self.top_level_class(holder, name) {
            return true;
        }
        if package.is_empty() {
            return false;
        }
        let (simple, prefixes) = (run.texts.get(name), Vec::from_iter(enclosing_prefixes(own)));
        for import in imports.iter().map(I::borrow) {
            let source = run.text(import.source);
            let source = source.strip_suffix(".*").or(source.strip_suffix("._")).unwrap_or(source);
            for from in self.paths_through(file, import, source, imports) {
                for full in prefixes.iter().map(|prefix| [prefix, from.as_str()].concat()) {
                    if full == package {
                        if self.lists_name(import, name, written) {
                            return true;
                        }
                        continue;
                    }
                    let Some(rest) = behind(&full, package) else { continue };
                    let declares = || run.analysis(holder).classes.of(model).iter().any(|class| run.texts.get(run.class_name(class)) == rest);
                    // The class of one owner, whether or not a record of the owner is there: an empty object leaves none.
                    let of_owner = || before(rest, ".", simple).is_some_and(|owner| !owner.contains('.'));
                    if rest == simple || declares() || of_owner() {
                        return true;
                    }
                }
            }
        }
        let path = [package, ".", simple].concat();
        let written = run.analysis(file).type_references.unwrap_or_default().of(model);
        written.iter().any(|reference| run.text(reference.raw_type).split(['?', '<']).next() == Some(&path))
    }

    /// Whether an import of a package brings the class of the name: it lists it, or lists no names, the package's own one, or
    /// one that cannot be read.
    // port: src/core/symbol-linker.ts#listsName@7c6895c2bf11
    fn lists_name(self, import: &ImportInfo, name: Text, written: Option<Text>) -> bool {
        let (run, model, names) = (self.run, self.run.model(), self.run.specifiers(import));
        let unread = |listed: Text| !js_regex!(r"^[\w$]+$").test(run.texts.get(listed));
        let of_package = || names.len() == 1 && names.first().map(|listed| run.texts.get(listed)) == run.text(import.source).rsplit('.').next();
        if import.glob(model).is_some() || names.is_empty() || names.iter().any(unread) || of_package() {
            return true;
        }
        let means = |listed: Text| self.own_value(import.aliases(model), listed).unwrap_or(listed) == name;
        match written {
            Some(written) => names.has(written) && means(written),
            None => names.iter().any(means),
        }
    }

    /// The whole paths that an import may spell: the one as written, and where an import is read relative to a package, the
    /// ones through another import of the file that binds its first name (`import league.service.Fixtures`, then
    /// `import Fixtures.Kickoff`).
    // port: src/core/symbol-linker.ts#pathsThroughImports@b0e90cf24bfd
    pub(super) fn paths_through<I: Borrow<ImportInfo>>(self, file: FileId, import: &ImportInfo, path: &str, imports: &[I]) -> Vec<String> {
        let (run, mut paths) = (self.run, vec![from_import_root(path).to_string()]);
        if !run.states(run.language_of(file), |facts| facts.imports_relative_to_package) {
            return paths;
        }
        let mut at = 0;
        while at < paths.len() && paths.len() < MOST_PATHS {
            let end = paths[at].find('.').unwrap_or(paths[at].len());
            let (head, rest) = (run.texts.find(&paths[at][..end]), paths[at][end..].to_string());
            at += 1;
            let Some(head) = head else { continue };
            for other in imports.iter().map(I::borrow) {
                if std::ptr::eq(other, import) || other.is_namespace || !run.specifiers(other).has(head) {
                    continue;
                }
                let from = from_import_root(run.text(other.source));
                let exported = run.texts.get(self.own_value(other.aliases(run.model()), head).unwrap_or(head));
                let read = if ends_with_part(from, exported, ".") { [from, &rest].concat() } else { [from, ".", exported, &rest].concat() };
                add_once(&mut paths, read);
            }
        }
        paths
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{import, packaged, type_references};
    use super::*;
    use crate::tests::{borrowed, class, classes, fields, imports, paths, with_run, with_tables, Given};
    use crate::Tables;
    use link_api::Run;

    /// A package holds its top-level classes only.
    const OF_PACKAGE: &str = r#""importsDeclaredPackages":true"#;
    /// And an import goes on from the package of its file.
    const RELATIVE: &str = r#""importsDeclaredPackages":true,"importsRelativeToPackage":true"#;
    const GLOB: &str = r#""glob":true"#;
    const NAMESPACE: &str = r#""isNamespace":true"#;

    fn given<'a>(stated: &'a str, files: &'a [(&'a str, &'a str)]) -> Given<'a> {
        Given { language: "scala", stated, files, ..Given::default() }
    }

    fn club(line: u32) -> String {
        class("Club", [line, line], &[], "")
    }

    #[test]
    fn an_import_may_stand_behind_each_package_around_its_file() {
        let prefixes = |package: &str| enclosing_prefixes(package).collect::<Vec<_>>();
        assert_eq!(prefixes("com.league.home"), ["", "com.", "com.league.", "com.league.home."]);
        assert_eq!([prefixes("league"), prefixes("")], [vec!["", "league."], vec![""]]);
        assert_eq!(["_root_.league.Club", "league._root_.Club", "_root_"].map(from_import_root), ["league.Club", "league._root_.Club", "_root_"]);
    }

    #[test]
    fn a_class_is_declared_by_the_path_through_the_classes_around_it() {
        let nested = classes(&[class("Inner", [2, 8], &[], ""), club(4), class("Outer", [1, 9], &[], ""), class("Beside", [10, 12], &[], ""), club(20)]);
        let files = [("a.scala", packaged("league", &[&nested])), ("b.scala", nested.clone())];
        with_run(given("", &borrowed(&files)), |cx| {
            let path = |file: &str, name: &str| cx.declared_path_of(cx.file_of(file), cx.name(name)).map(|path| cx.run.texts.get(path));
            assert_eq!(["Club", "Beside", "None"].map(|name| path("a.scala", name)), [Some("league.Outer.Inner.Club"), Some("league.Beside"), None]);
            assert_eq!(path("b.scala", "Club"), None, "a file without a package");
            let top = |name: &str| cx.top_level_class(cx.file_of("a.scala"), cx.name(name));
            assert_eq!(["Outer", "Beside", "Inner", "Club", "None"].map(top), [true, true, false, false, false], "the first of the name says it");
        });
    }

    #[test]
    fn a_class_on_the_lines_of_another_one_is_at_the_top() {
        let twins = classes(&[class("Outer", [1, 1], &[], ""), club(1)]);
        with_run(given("", &[("a.scala", &twins)]), |cx| assert!(cx.top_level_class(cx.file_of("a.scala"), cx.name("Club"))));
    }

    #[test]
    fn an_import_spells_the_path_of_a_name() {
        let rows = [
            import("league.Club", &[], ""),
            import("league.Outer", &["Club", "Kit"], ""),
            import("league", &["Side"], r#""aliases":{"Side":"Club"}"#),
            import(r"League\\Club", &[], ""),
            import("league.Clubs", &[], ""),
        ];
        with_run(given("", &[("a.scala", &imports(&rows))]), |cx| {
            let (name, rows) = (cx.name("Club"), cx.run.imports_of(cx.file_of("a.scala")));
            let spelled: Vec<_> = rows.iter().map(|import| cx.spelled_path(import, name).map(|path| cx.run.texts.get(path))).collect();
            assert_eq!(spelled, [Some("league.Club"), Some("league.Outer.Club"), None, None, None], "one that gives the class another name spells no `Club`");
            let named: Vec<bool> = rows.iter().map(|import| cx.import_names_type(import, name)).collect();
            assert_eq!(named, [true, true, true, true, false]);
        });
    }

    /// Whether the first import of `a.scala` leaves `Club` to another class.
    fn yields(stated: &str, holds: &str, others: &[(&str, String)]) -> bool {
        let files: Vec<(&str, &str)> = [("a.scala", holds)].into_iter().chain(others.iter().map(|(path, holds)| (*path, holds.as_str()))).collect();
        with_run(given(stated, &files), |cx| {
            let file = cx.file_of("a.scala");
            cx.star_yields(file, &cx.run.imports_of(file)[0], cx.name("Club"), ClassIndex::of(cx), ProjectWide::Read)
        })
    }

    #[test]
    fn the_import_of_the_members_of_a_class_leaves_its_name_to_one_in_sight() {
        let there = || ("cup.scala", packaged("cup", &[&classes(&[club(1)])]));
        let mate = || ("mate.scala", packaged("league", &[&classes(&[club(1)])]));
        let of_club = |more: &[String]| packaged("league", &[&imports(&[&[import("cup.Club", &[], GLOB)], more].concat())]);
        assert!(yields(OF_PACKAGE, &of_club(&[]), &[there(), mate()]), "its package has another one");
        assert!(!yields(OF_PACKAGE, &of_club(&[]), &[there()]), "no other one is in sight");
        assert!(!yields("", &of_club(&[]), &[there(), mate()]), "the language says nothing of its packages");
        let nested = classes(&[class("Outer", [1, 9], &[], ""), club(2)]);
        assert!(!yields(OF_PACKAGE, &of_club(&[]), &[there(), ("mate.scala", packaged("league", &[&nested]))]), "a nested one goes by its owner");
        let away = || ("away.scala", packaged("away", &[&classes(&[club(1)])]));
        assert!(!yields(OF_PACKAGE, &of_club(&[]), &[there(), away()]));
        assert!(yields(OF_PACKAGE, &of_club(&[import("away", &[], GLOB)]), &[there(), away()]), "a wildcard of its package brings it");
        let bare = imports(&[import("cup.Club", &[], GLOB)]);
        assert!(yields(OF_PACKAGE, &bare, &[there(), ("mate.scala", classes(&[club(1)]))]), "two files without a package share one");

        let own = |more: &str| fields(&[&of_club(&[]), &classes(&[class("Outer", [1, 9], &[], ""), class("Club", [2, 3], &[], more)])]);
        assert!(yields(OF_PACKAGE, &own(""), &[there()]), "the file declares it");
        assert!(!yields(OF_PACKAGE, &own(r#""extension":true"#), &[there()]), "a part of it is none");
        let same = packaged("cup", &[&imports(&[import("cup.Club", &[], GLOB)]), &classes(&[club(1)])]);
        assert!(!yields(OF_PACKAGE, &same, &[mate()]), "the class of the import is the file's own");
    }

    #[test]
    fn only_an_import_of_members_leaves_a_name() {
        let others = [("mate.scala", packaged("league", &[&classes(&[club(1)])]))];
        let first = |row: String| yields(OF_PACKAGE, &packaged("league", &[&imports(&[row])]), &others);
        assert!(first(import("cup.Club", &["tune"], "")), "a list of other names");
        assert!(!first(import("cup.Club", &["Club"], "")));
        assert!(!first(import("cup.Club", &["Side"], r#""aliases":{"Side":"Club"}"#)));
        assert!(!first(import("cup.Club", &[], "")));
        assert!(!first(import("cup.Kit", &[], GLOB)));
        assert!(!first(import("cup.FootballClub", &[], GLOB)), "the path ends in a longer name");
        let bare = |row: String| yields("", &fields(&[&imports(&[row]), &classes(&[club(1)])]), &[]);
        assert!(bare(import("cup::Club", &[], GLOB)) && !bare(import("cup::Club", &["tune"], "")), "a list is one where a package holds its top level only");
    }

    #[test]
    fn another_import_of_the_name_goes_before_the_members_of_a_class() {
        let with = |other: String| yields(OF_PACKAGE, &packaged("league", &[&imports(&[import("cup.Club", &[], GLOB), other])]), &[]);
        assert!(with(import("away", &["Club"], "")) && with(import("away.Club", &[], "")));
        assert!(!with(import("away.Club", &[], NAMESPACE)), "one of a namespace names no class");
        assert!(!with(import("away.Club", &[], GLOB)), "another one of members");
        assert!(!with(import("away", &["Side"], r#""aliases":{"Side":"Club"}"#)));
    }

    #[test]
    fn an_inherited_class_stays_that_of_the_import() {
        let there = ("cup.scala", packaged("cup", &[&classes(&[class("Outer", [1, 9], &[], ""), club(2)])]));
        let mate = ("mate.scala", packaged("league", &[&classes(&[club(1)])]));
        let with = |base: &str| {
            let holds = [imports(&[import("cup.Outer.Club", &[], GLOB)]), classes(&[class("Match", [1, 5], &[], &format!(r#""extends":"{base}""#))])];
            yields(OF_PACKAGE, &packaged("league", &[&holds[0], &holds[1]]), &[(there.0, there.1.clone()), (mate.0, mate.1.clone())])
        };
        assert_eq!([with("Outer"), with("Other")], [false, true]);
    }

    #[test]
    fn nested_namespaces_say_which_class_is_in_sight() {
        let stated = r#""nestedPackageLookup":true"#;
        let there = || ("cup.scala", packaged("Cup", &[&classes(&[club(1)])]));
        let around = || ("around.scala", packaged("League", &[&classes(&[club(1)])]));
        let with = |more: &[String]| packaged("League.Home", &[&imports(&[&[import("Cup.Club", &[], GLOB)], more].concat())]);
        assert!(yields(stated, &with(&[]), &[there(), around()]));
        assert!(!yields(stated, &with(&[]), &[there()]), "none is");
        assert!(!yields(stated, &with(&[import("Cup", &[], NAMESPACE)]), &[there()]), "the one of the import is");
        let nested = classes(&[class("Outer", [1, 9], &[], ""), club(2)]);
        assert!(!yields(stated, &with(&[]), &[there(), ("around.scala", packaged("League", &[&nested]))]));
    }

    #[test]
    fn the_innermost_package_that_holds_a_file_is_the_level() {
        let uses = fields(&[r#""projectId":"app""#, &imports(&[import("Cup", &[], NAMESPACE), import("Away", &[], "")])]);
        let files = [
            ("a.scala", uses),
            ("home.scala", packaged("League.Home", &[])),
            ("league.scala", packaged("League", &[])),
            ("none.scala", String::new()),
            ("cup.scala", packaged("Cup", &[])),
            ("away.scala", packaged("Away", &[])),
            ("wide.scala", packaged("Wide", &[])),
        ];
        let build = |run: &Run, tables: &mut Tables| tables.implicit_imports.set(run.texts.keep("app"), [run.texts.keep("Wide")].into());
        with_tables(given("", &borrowed(&files)), build, |cx| {
            let level = |names: &[&str], own: &str, wide| {
                let asked: Vec<FileId> = names.iter().map(|name| cx.file_of(&format!("{name}.scala"))).collect();
                paths(cx, cx.nested_package_level(cx.file_of("a.scala"), &asked, |file| cx.package_of(file), wide, own)).join(" ")
            };
            let all = ["home", "league", "none", "cup", "away", "wide"];
            let read = |names: &[&str], own: &str| level(names, own, ProjectWide::Read);
            assert_eq!(
                ["League.Home", "League.Home.Deep", "League", "Other", ""].map(|own| read(&all, own)),
                ["home.scala", "home.scala", "league.scala", "none.scala", "none.scala"]
            );
            assert_eq!(read(&all[3..], "League"), "cup.scala wide.scala", "the imports of namespaces, its own and those of its sub-project");
            assert_eq!(level(&all[3..], "League", ProjectWide::Ignored), "cup.scala");
            assert_eq!(read(&[], "League"), "");
        });
    }

    /// Whether `a.scala` of the package `league.home` sees `Club` of the package `league.cup`.
    fn visible(stated: &str, holds: &[&str], written: Option<&str>) -> bool {
        let files = [("a.scala", packaged("league.home", holds)), ("cup.scala", packaged("league.cup", &[&classes(&[club(1)])]))];
        with_run(given(stated, &borrowed(&files)), |cx| {
            let [file, holder] = ["a.scala", "cup.scala"].map(|path| cx.file_of(path));
            cx.package_visible(file, holder, cx.name("Club"), written.map(|name| cx.name(name)))
        })
    }

    #[test]
    fn a_class_of_another_package_is_seen_through_an_import_of_it() {
        let by = |row: String| visible(OF_PACKAGE, &[&imports(&[row])], None);
        assert!(!visible(OF_PACKAGE, &[], None));
        assert!(by(import("league.cup.Club", &[], "")) && by(import("league.cup.*", &[], "")) && by(import("league.cup._", &[], "")));
        assert!(by(import("league.cup", &["Club"], "")) && by(import("league.cup", &[], GLOB)) && by(import("league.cup", &["Kit", "{given}"], "")));
        assert!(by(import("league.cup", &["cup"], "")), "the one name is that of the package");
        assert!(!by(import("league.cup", &["Kit"], "")) && !by(import("league.cup", &["Kit", "cup"], "")));
        assert!(by(import("cup.Club", &[], "")) && !by(import("home.cup", &["Club"], "")), "read from a package around the file");
        assert!(by(import("league.cup.Owner.Club", &[], "")) && !by(import("league.cup.Owner.Inner.Club", &[], "")), "of one owner");
        assert!(!by(import("league.cups.Club", &[], "")) && !by(import("league.cup.Kit", &[], "")));
        assert!(by(import("_root_.league.cup.Club", &[], "")));
        assert!(
            visible(OF_PACKAGE, &[&type_references("a.scala", &["league.cup.Club<Kit>"])], None)
                && visible(OF_PACKAGE, &[&type_references("a.scala", &["league.cup.Club?"])], None)
        );
        assert!(!visible(OF_PACKAGE, &[&type_references("a.scala", &["cup.Club"])], None));
    }

    #[test]
    fn an_import_that_renames_a_class_brings_it_under_that_name() {
        let renamed = imports(&[import("league.cup", &["Side"], r#""aliases":{"Side":"Club"}"#)]);
        let see = |written: Option<&str>| visible(OF_PACKAGE, &[&renamed], written);
        assert_eq!([see(None), see(Some("Side")), see(Some("Club"))], [true, true, false]);
        let other = imports(&[import("league.cup", &["Club"], r#""aliases":{"Club":"Kit"}"#)]);
        assert_eq!([None, Some("Club")].map(|written| visible(OF_PACKAGE, &[&other], written)), [false, false], "`Club` is another class there");
    }

    #[test]
    fn a_file_without_a_package_and_a_nested_class_are_not_judged() {
        let nested = classes(&[class("Outer", [1, 9], &[], ""), club(2), class("Kit", [10, 12], &[], "")]);
        let files = [
            ("bare.scala", nested.clone()),
            ("a.scala", packaged("league", &[&imports(&[import("cup.Outer", &[], "")])])),
            ("mate.scala", packaged("league", &[&nested])),
            ("cup.scala", packaged("cup", &[&nested])),
        ];
        with_run(given(OF_PACKAGE, &borrowed(&files)), |cx| {
            let sees = |file: &str, holder: &str, name: &str| cx.package_visible(cx.file_of(file), cx.file_of(holder), cx.name(name), None);
            assert!(sees("bare.scala", "cup.scala", "Kit") && sees("a.scala", "mate.scala", "Kit") && sees("a.scala", "cup.scala", "Club"));
            assert!(!sees("a.scala", "bare.scala", "Kit"), "no package can name what lies in none");
            assert!(sees("a.scala", "cup.scala", "Kit"), "an import that goes through a declaration of the file");
            let none: &[ImportInfo] = &[];
            assert!(!cx.package_visible_through(cx.file_of("a.scala"), cx.file_of("cup.scala"), cx.name("Kit"), None, none), "without its imports");
        });
    }

    #[test]
    fn an_import_goes_on_from_what_another_one_binds() {
        let rows = [
            import("Fixtures.Kickoff", &[], ""),
            import("league.service.Fixtures", &["Fixtures"], ""),
            import("_root_.cup.plan", &["Fixtures"], r#""aliases":{"Fixtures":"Plan"}"#),
            import("away", &["league"], ""),
            import("Fixtures", &["Fixtures"], NAMESPACE),
        ];
        let read = |stated: &str, path: &str| {
            with_run(given(stated, &[("a.scala", &imports(&rows))]), |cx| {
                let file = cx.file_of("a.scala");
                let rows = cx.run.imports_of(file);
                cx.paths_through(file, &rows[0], path, rows)
            })
        };
        let expected = ["Fixtures.Kickoff", "league.service.Fixtures.Kickoff", "cup.plan.Plan.Kickoff", "away.league.service.Fixtures.Kickoff"];
        assert_eq!(read(RELATIVE, "Fixtures.Kickoff"), expected);
        assert_eq!(read(OF_PACKAGE, "_root_.Fixtures.Kickoff"), ["Fixtures.Kickoff"], "an import of the language is a whole path");
        assert_eq!(read(RELATIVE, "never.written"), ["never.written"]);
    }

    #[test]
    fn an_import_is_read_in_eight_ways_at_most() {
        let rows: Vec<String> = (0..12).map(|at| import(&format!("way{at}"), &["Club"], "")).collect();
        let round = [import("Kit.x", &["Kit"], "")];
        let count = |rows: &[String], path: &str| {
            with_run(given(RELATIVE, &[("a.scala", &imports(rows))]), |cx| {
                let file = cx.file_of("a.scala");
                let elsewhere = cx.run.imports_of(file)[0];
                cx.paths_through(file, &elsewhere, path, cx.run.imports_of(file)).len()
            })
        };
        assert_eq!(count(&rows, "Club"), 13, "all of one name are read before the number is");
        assert_eq!(count(&round, "Kit"), 8, "an import that goes through itself");
    }
}
