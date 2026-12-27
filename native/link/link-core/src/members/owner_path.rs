//! Types that are written with the classes around them (`HomeTable.Entry`), and what else a written type says beside its
//! name.

use super::class_path::Classes;
use crate::languages::nested_needs_owner;
use crate::lookup::evidence::declared_package_at;
use crate::lookup::pick::path_to;
use crate::tables::{OwnerPackage, TypeRef, CLASS_FILES_CAP};
use crate::{Cx, Res};
use js_regex::js_regex;
use link_api::{Run, Text};
use model::{is_space, trim, FileAnalysis, FileId, FunctionInfo, ImportInfo, Language, ManifestFactsHas, Str};

/// How many supertypes an owner path is followed through.
const OWNER_BASE_HOPS: u32 = 3;

/// What `ownerHead` gives.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct OwnerHead {
    /// The type with the owner under the name that its package gives it.
    pub written: String,
    /// The package that the file takes the owner from, `None` where the file does not say it or says two.
    pub path: Option<OwnerPackage>,
}

/// What an owner path is read against (`OwnerPathEnv`): `buildMemberTypes` answers from the index it makes, the main loop
/// from the tables.
pub(crate) trait OwnerPathEnv {
    /// The file that the name of an owner means from the written place.
    fn file_of(&self, name: Text) -> Res<Option<FileId>>;
    fn files_named(&self, name: Text) -> Res<Vec<FileId>>;
    /// The class that a type means that a file writes.
    fn type_of(&self, written: &str, file: FileId) -> Res<Option<TypeRef>>;
}

impl<'r> Cx<'r, '_> {
    /// The path `written` with its first name as its package spells it (`Away.Entry` beside `import league.{AwayTable =>
    /// Away}` is `AwayTable.Entry`), and that package: by the names in front of the path (`qualifier`, empty for none), else
    /// by the import that binds the name. No package where the file says none, where two imports bind the name, or where
    /// the qualifier begins at a value (`shop.HomeTable.Entry` on a parameter `shop`).
    // port: src/core/symbol-linker.ts#ownerHead@c8fe6d4d142a
    pub(crate) fn owner_head(self, file: FileId, written: &str, qualifier: &str) -> Res<OwnerHead> {
        let (run, model) = (self.run, self.run.model());
        let source = run.analysis(file);
        let imports = source.imports.of(model);
        let unsaid = |written: &str| OwnerHead { written: written.to_string(), path: None };
        let packaged = nested_needs_owner(run, source.language);
        if !qualifier.is_empty() {
            if !packaged {
                return Ok(unsaid(written));
            }
            let first = qualifier.split('.').next().unwrap_or_default();
            let path = match self.binding(imports, first)[..] {
                [] if holds_value(run, source, first) => return Ok(unsaid(written)),
                [] => qualifier.to_string(),
                [import] => self.bound_path(import, first) + &qualifier[first.len()..],
                _ => return Ok(unsaid(written)),
            };
            return Ok(OwnerHead { written: written.to_string(), path: Some(OwnerPackage { path, source: file, inline: true, maybe: false }) });
        }
        // (Every place that asks has a path. Of a bare name the TypeScript would cut the last letter off.)
        let Some((head, rest)) = written.split_once('.') else { outside!(23068) };
        if Classes::of(run, file).has(head) {
            return Ok(unsaid(written));
        }
        let bound = self.binding(imports, head);
        let exported = bound.iter().filter_map(|import| self.alias_of(import, head)).find(|name| js_regex!(r"^[A-Z]\w*$").test(*name));
        // `Shop.Entry` beside `import league.Shop as LeagueShop`: that import does not bind `Shop`, the file's own package may.
        let renamed_away = || imports.iter().any(|import| self.gives_as_alias(import, head));
        let package = source.package_name(model).map_or("", |package| run.text(package));
        if packaged && bound.is_empty() && !package.is_empty() && renamed_away() {
            let path = OwnerPackage { path: package.to_string(), source: file, inline: false, maybe: true };
            return Ok(OwnerHead { written: written.to_string(), path: Some(path) });
        }
        let named = exported.map_or_else(|| written.to_string(), |exported| [exported, ".", rest].concat());
        let path = match bound[..] {
            [import] if packaged && import.in_scope.is_none() && import.scope(model).is_none() => {
                let full = self.bound_path(import, head);
                let path = full.rsplit_once('.').map_or("", |(package, _)| package).to_string();
                Some(OwnerPackage { path, source: file, inline: false, maybe: false })
            }
            _ => None,
        };
        Ok(OwnerHead { written: named, path })
    }

    /// The imports that bind the name. One that lists the exported name beside its rename (`import league.Shop as
    /// LeagueShop`) binds the new name only.
    fn binding<'i>(self, imports: &'i [ImportInfo], name: &str) -> Vec<&'i ImportInfo> {
        let (run, model) = (self.run, self.run.model());
        let Some(text) = run.texts.find(name) else { return Vec::new() };
        let lists = |import: &ImportInfo| run.specifiers(import).has(text) && !self.gives_as_alias(import, name);
        imports.iter().filter(|import| import.glob(model).is_none() && (self.alias_of(import, name).is_some() || lists(import))).collect()
    }

    /// The exported name that the import binds as `name`.
    fn alias_of(self, import: &ImportInfo, name: &str) -> Option<&'r str> {
        let name = self.run.texts.find(name)?;
        self.own_value(import.aliases(self.run.model()), name).map(|exported| self.run.texts.get(exported))
    }

    /// Whether the import gives the exported `name` another one.
    fn gives_as_alias(self, import: &ImportInfo, name: &str) -> bool {
        let model = self.run.model();
        import.aliases(model).is_some_and(|aliases| aliases.rows(model).iter().any(|alias| self.run.text(alias.value) == name))
    }

    /// The full path that the import binds the name to.
    fn bound_path(self, import: &ImportInfo, name: &str) -> String {
        let exported = self.alias_of(import, name).unwrap_or(name);
        let source = self.run.text(import.source);
        if source.rsplit('.').next() == Some(exported) {
            source.to_string()
        } else {
            [source, ".", exported].concat()
        }
    }

    /// The files of `files` whose `name` is in the package path of `said`: the package of the file is the path, or the rest
    /// of the path is a class of the file (`import league.Tables.HomeTable`). Where imports are spelled relative to the
    /// packages around (`importsRelativeToPackage`) the innermost one that completes the path decides, then every package
    /// that ends in it (a wildcard import of the package above).
    // port: src/core/symbol-linker.ts#filesAlong@cb7d9441b71b
    fn files_along(self, files: &[FileId], name: Text, said: &OwnerPackage) -> Vec<FileId> {
        let run = self.run;
        let line = |file: &FileAnalysis| file.classes.of(run.model()).iter().find(|class| run.class_name(class) == name).map(|class| class.line);
        let package = |file: FileId| declared_package_at(run, run.analysis(file), || line(run.analysis(file)));
        let packages: Vec<(FileId, &str)> = files.iter().map(|file| (*file, package(*file))).collect();
        let holding = |path: &str| -> Vec<FileId> {
            let leaf = path.rsplit('.').next().unwrap_or_default();
            let around = |package: &str| package.is_empty() || path.strip_prefix(package).is_some_and(|rest| rest.starts_with('.'));
            let holds = |file: FileId, package: &str| package == path || (around(package) && Classes::of(run, file).has(leaf));
            packages.iter().filter(|(file, package)| holds(*file, package)).map(|(file, _)| *file).collect()
        };
        let source = run.analysis(said.source);
        if !run.states(source.language, |facts| facts.imports_relative_to_package) {
            return holding(&said.path);
        }
        let own = source.package_name(run.model()).map(|package| run.text(package));
        let around: Vec<&str> = own.map_or_else(Vec::new, |package| package.split('.').collect());
        for depth in (0..=around.len()).rev() {
            let path: Vec<&str> = around[..depth].iter().copied().chain([said.path.as_str()]).collect();
            let hits = holding(&path.join("."));
            if !hits.is_empty() {
                return hits;
            }
        }
        let ends = |package: &str| package.strip_suffix(said.path.as_str()).is_some_and(|package| package.ends_with('.'));
        packages.iter().filter(|(_, package)| ends(package)).map(|(file, _)| *file).collect()
    }

    /// The class at the end of an owner path. The file of the owner is the one that its name means from the written place;
    /// where that decides nothing it is the one file with both the owner and a class nested in it. A nested type that the
    /// owner inherits is read through its supertypes, and an owner that names the type for another one (`object Types { type
    /// Player = league.Player }`) means that one. Several answers decide nothing. `namespaces`: names of namespaces may
    /// stand in front. `said`: the package of the owner, which no namesake of another one stands in for.
    // port: src/core/symbol-linker.ts#ownerPathIn@a5a51af1c504
    pub(crate) fn owner_path(self, written: &str, env: &dyn OwnerPathEnv, namespaces: bool, said: Option<&OwnerPackage>) -> Res<Option<TypeRef>> {
        if namespaces {
            self.path_behind_namespaces(written, env)
        } else {
            self.path_of_owner(written, env, 0, said)
        }
    }

    /// The longest tail of the path that some owner bears out.
    fn path_behind_namespaces(self, written: &str, env: &dyn OwnerPathEnv) -> Res<Option<TypeRef>> {
        let Some((space, leaf)) = written.rsplit_once('.') else { return Ok(None) };
        let mut tail = written;
        while tail.contains('.') {
            if let Some(hit) = self.path_of_owner(tail, env, 0, None)? {
                return Ok(Some(hit));
            }
            // `Demo.League.CupRules` where a file declares `CupRules` in that namespace: no class `League` of another one is asked.
            if tail.len() == written.len() && space.contains('.') && self.in_namespace(space, leaf, env)? {
                return Ok(None);
            }
            tail = tail.split_once('.').map_or("", |(_, rest)| rest);
        }
        Ok(None)
    }

    /// Whether a file declares the class at the top of the namespace, or of one that ends in it.
    fn in_namespace(self, space: &str, leaf: &str, env: &dyn OwnerPathEnv) -> Res<bool> {
        let run = self.run;
        let leaf_name = run.texts.keep(leaf);
        for file in env.files_named(leaf_name)? {
            let package = declared_package_at(run, run.analysis(file), || Classes::of(run, file).first(leaf).map(|class| class.line));
            let named = package.strip_suffix(space).is_some_and(|around| around.is_empty() || around.ends_with('.'));
            if named && self.top_level_class(file, leaf_name)? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// `depth` is how many supertypes were taken so far.
    fn path_of_owner(self, written: &str, env: &dyn OwnerPathEnv, depth: u32, said: Option<&OwnerPackage>) -> Res<Option<TypeRef>> {
        let run = self.run;
        let segments: Vec<&str> = written.split('.').collect();
        let (owner, leaf) = (segments[0], segments[segments.len() - 1]);
        let (owner_name, leaf_name) = (run.texts.keep(owner), run.texts.keep(leaf));
        let named = env.files_named(owner_name)?;
        // The files of the package that the owner is taken from: by its own name, else by the class it holds on its own line.
        let along = match said {
            Some(said) => {
                let mut along = self.files_along(&named, owner_name, said);
                if along.is_empty() {
                    along = self.files_along(&env.files_named(leaf_name)?, leaf_name, said);
                }
                // (An index of the first few files of a name may miss the one that is meant.)
                let unsure = along.is_empty() && (said.maybe || named.len() >= CLASS_FILES_CAP);
                if along.is_empty() && !unsure && said.inline {
                    return Ok(None);
                }
                (!unsure).then_some(along)
            }
            None => None,
        };
        let seen = env.file_of(owner_name)?;
        let owner_file = match along.as_deref() {
            None | Some([]) => seen,
            Some(along) => seen.filter(|seen| along.contains(seen)).or(if let [file] = along { Some(*file) } else { None }),
        };
        let Some(owner_file) = owner_file else {
            // An owner that an import takes from where no file of the project declares it is a library's.
            if along.as_ref().is_some_and(Vec::is_empty) {
                return Ok(None);
            }
            // An owner that no file lists as a class (`object HomeTable { case class Entry(…) }` on one line) is stated by the
            // class it holds.
            let files = match along {
                Some(along) => along,
                None if named.is_empty() => env.files_named(leaf_name)?,
                None => named,
            };
            let holders = files.iter().filter_map(|file| self.nested_class_by_path(*file, written).map(|name| TypeRef { name, file: *file }));
            return Ok(the_one(holders));
        };
        if let Some(name) = self.nested_class_by_path(owner_file, written) {
            return Ok(Some(TypeRef { name, file: owner_file }));
        }
        if depth >= OWNER_BASE_HOPS {
            return Ok(None);
        }
        let (model, classes) = (run.model(), Classes::of(run, owner_file));
        let between = segments[1..].split_last().map_or(&[][..], |(_, between)| between);
        let holders = classes.at_owner_path(owner, between.iter().copied());
        let alias = |class: &u32| self.own_value(classes.at(*class).type_members(model), leaf_name).filter(|alias| *alias != Text::EMPTY);
        if let Some(alias) = holders.iter().find_map(alias) {
            return env.type_of(run.texts.get(alias), owner_file);
        }
        let declared = classes.written_as(owner);
        let [declared] = declared[..] else { return Ok(None) };
        let declared = classes.at(declared);
        let mut hits: Vec<TypeRef> = Vec::new();
        for base in declared.extends.iter().chain(declared.implements.of(model)) {
            let Some(base) = owner_of_base(run, *base) else { continue };
            let path = [&[base], &segments[1..]].concat().join(".");
            if let Some(hit) = self.path_of_owner(&path, env, depth + 1, None)? {
                if !hits.contains(&hit) {
                    hits.push(hit);
                }
            }
        }
        Ok(the_one(hits.into_iter()))
    }

    /// The name of a declared type for a place that resolves it: with the path of the owners and, where constants are looked
    /// up lexically (`lexicalConstants`), still with the `::` in front when it is written so (`::Club`): the class that is
    /// declared there, never the `League::Club` of the namespace around the caller.
    // port: src/core/symbol-linker.ts#scopedTypeName@c9c06fa544f1
    pub(crate) fn scoped_type_name(self, written: Option<&str>, language: Language) -> Res<Option<Text>> {
        let Some(written) = written else { return Ok(None) };
        self.caches.members.scoped_names.get_or_try((self.run.texts.keep(written), language), || self.read_scoped_type_name(written, language))
    }

    fn read_scoped_type_name(self, written: &str, language: Language) -> Res<Option<Text>> {
        let Some(name) = self.receiver_type_name(Some(written), language, true)?.filter(|name| *name != Text::EMPTY) else { return Ok(None) };
        let lexical = || self.run.facts_for(language).is_some_and(|facts| facts.has.get(self.run.model(), ManifestFactsHas::LexicalConstants).is_some());
        if !written.contains("::") || !lexical() {
            return Ok(Some(name));
        }
        let leaf = self.run.texts.get(name).rsplit(':').next().unwrap_or_default();
        let absolute = js_regex!(r"(?<![\w:])(?:::[A-Z]\w*)+(?![\w:])").exec(written, 0);
        let is_the_name = |path: &&str| path.strip_suffix(leaf).is_some_and(|around| around.ends_with("::"));
        Ok(Some(absolute.as_ref().map(|found| found.as_str()).filter(is_the_name).map_or(name, |path| self.run.texts.keep(path))))
    }

    /// The path with `::` that a written type spells for the name (`league::Club` in `const league::Club&`). None where the
    /// path is one of the library of the language.
    // port: src/core/symbol-linker.ts#writtenTypePath@6608398474ce
    pub(crate) fn written_type_path(self, written: Option<&str>, name: &str, language: Language) -> Res<Option<String>> {
        let Some(written) = written.filter(|written| written.contains("::")) else { return Ok(None) };
        let leaf = name.split("::").last();
        for found in js_regex!(r"(?<![\w:])(?:::\s*)?((?:[A-Za-z_]\w*\s*::\s*)+[A-Za-z_]\w*)", "g").match_all(written) {
            let path: String = found.get(1).unwrap_or_default().chars().filter(|c| !is_space(*c)).collect();
            if path.split("::").last() == leaf && !in_library_namespace(self.run, language, &path) {
                return Ok(Some(path));
            }
        }
        Ok(None)
    }
}

/// The one of them, `None` for none and for several.
fn the_one(mut of: impl Iterator<Item = TypeRef>) -> Option<TypeRef> {
    of.next().filter(|_| of.next().is_none())
}

/// The name that a supertype has as an owner: without its arguments and what stands in front of it.
fn owner_of_base<'m>(run: &Run<'m>, base: Str) -> Option<&'m str> {
    let base = run.text(base).split('<').next().unwrap_or_default();
    let name = trim(base.rsplit('.').next().unwrap_or_default());
    name.starts_with(|c: char| c.is_ascii_uppercase()).then_some(name)
}

/// Whether the file binds the name to a value: a parameter or a field.
// port: src/core/symbol-linker.ts#holdsValue@7c626c5ae4cc
fn holds_value(run: &Run, source: &FileAnalysis, name: &str) -> bool {
    let model = run.model();
    let takes = |function: &FunctionInfo| function.params.of(model).iter().any(|param| run.text(param.name) == name);
    let of_class = |class: &model::ClassInfo| {
        class.properties.of(model).iter().any(|property| run.text(property.name) == name) || class.methods.of(model).iter().any(takes)
    };
    source.functions.of(model).iter().any(takes) || source.classes.of(model).iter().any(of_class)
}

/// Whether the path (`std::vector`) is inside a namespace that the library of the language owns (`libraryNamespaces`).
// port: src/core/symbol-linker.ts#inLibraryNamespace@809472b50bd3
pub(super) fn in_library_namespace(run: &Run, language: Language, path: &str) -> bool {
    let owned = run.facts_for(language).and_then(|facts| facts.library_namespaces);
    let holds = |space: &str| path.strip_prefix(space).is_some_and(|rest| rest.is_empty() || rest.starts_with("::"));
    owned.is_some_and(|spaces| spaces.of(run.model()).iter().any(|space| holds(run.text(*space))))
}

/// The names in front of the owner path in a type as it is written (`league` of `league.HomeTable.Entry`), empty for none.
// port: src/core/symbol-linker.ts#ownerQualifier@511a539d613f
pub(crate) fn owner_qualifier(as_written: Option<&str>, path: &str) -> Res<String> {
    let Some(as_written) = as_written.filter(|as_written| !as_written.is_empty() && *as_written != path) else { return Ok(String::new()) };
    let mut names = path_to(Some(as_written), path)?;
    names.pop();
    Ok(names.join("."))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{class, fields, function, list, with_run, Given};

    /// The class of a name is the one of the file that is seen, and a type that a file writes is the class of that file.
    struct Seen<'r, 'm> {
        cx: Cx<'r, 'm>,
        /// The file that the names mean from the written place.
        near: Option<FileId>,
    }

    impl OwnerPathEnv for Seen<'_, '_> {
        fn file_of(&self, name: Text) -> Res<Option<FileId>> {
            let files = self.files_named(name)?;
            Ok(self.near.filter(|near| files.contains(near)).or(if let [file] = files[..] { Some(file) } else { None }))
        }
        fn files_named(&self, name: Text) -> Res<Vec<FileId>> {
            let has = |file: &FileId| Classes::of(self.cx.run, *file).has(self.cx.run.texts.get(name));
            Ok(self.cx.run.files().iter().map(|file| file.file_path).filter(has).collect())
        }
        fn type_of(&self, written: &str, file: FileId) -> Res<Option<TypeRef>> {
            Ok(Some(TypeRef { name: self.cx.name(&format!("type {written}")), file }))
        }
    }

    const PACKAGED: &str = r#""importsNamePackages":true"#;

    /// Asks about files in packages: each is its path, its package and the rest of its fields.
    fn in_packages<T>(stated: &str, files: &[(&str, &str, &str)], ask: impl FnOnce(Cx) -> T) -> T {
        let own: Vec<String> = files.iter().map(|(_, package, more)| fields(&[&format!(r#""packageName":"{package}""#), more])).collect();
        let files: Vec<(&str, &str)> = files.iter().zip(&own).map(|((path, ..), own)| (*path, own.as_str())).collect();
        with_run(Given { stated, files: &files, ..Given::default() }, ask)
    }

    fn classes(classes: &[String]) -> String {
        list("classes", classes)
    }

    fn head(cx: Cx, written: &str, qualifier: &str) -> (String, Option<(String, bool, bool)>) {
        let head = cx.owner_head(cx.file_of("club.go"), written, qualifier).unwrap();
        (head.written, head.path.map(|path| (path.path, path.inline, path.maybe)))
    }

    fn told(written: &str, path: &str) -> (String, Option<(String, bool, bool)>) {
        (written.to_string(), Some((path.to_string(), false, false)))
    }

    fn unsaid(written: &str) -> (String, Option<(String, bool, bool)>) {
        (written.to_string(), None)
    }

    #[test]
    fn the_import_of_an_owner_says_its_name_and_its_package() {
        let imports = r#""imports":[{"source":"league.tables","specifiers":["Home"]},{"source":"league.AwayTable","specifiers":["Away"],"aliases":{"Away":"AwayTable"}},
            {"source":"league","specifiers":["Twice"]},{"source":"cup","specifiers":["Twice"]},{"source":"league","specifiers":["All"],"glob":true},
            {"source":"Kit","specifiers":["Kit"]},{"source":"league","specifiers":["Low"],"aliases":{"Low":"low"}}]"#;
        let own = fields(&[imports, &classes(&[class("Own", [1, 2], &[], "")])]);
        in_packages(PACKAGED, &[("club.go", "shop", &own)], |cx| {
            assert_eq!(head(cx, "Home.Entry", ""), told("Home.Entry", "league.tables"));
            assert_eq!(head(cx, "Away.Entry.Row", ""), told("AwayTable.Entry.Row", "league"));
            assert_eq!(head(cx, "Low.Entry", ""), told("Low.Entry", "league"));
            assert_eq!(head(cx, "Kit.Entry", ""), told("Kit.Entry", ""));
            for unknown in ["Twice.Entry", "All.Entry", "Own.Entry", "None.Entry"] {
                assert_eq!(head(cx, unknown, ""), unsaid(unknown));
            }
        });
        in_packages("", &[("club.go", "shop", &own)], |cx| {
            assert_eq!(head(cx, "Away.Entry", ""), unsaid("AwayTable.Entry"));
            assert_eq!(head(cx, "Home.Entry", ""), unsaid("Home.Entry"));
        });
    }

    #[test]
    fn a_name_that_its_import_renames_is_of_the_own_package_perhaps() {
        let imports = r#""imports":[{"source":"league.Shop","specifiers":["Shop","LeagueShop"],"aliases":{"LeagueShop":"Shop"}}]"#;
        in_packages(PACKAGED, &[("club.go", "cup", imports)], |cx| {
            assert_eq!(head(cx, "Shop.Entry", ""), ("Shop.Entry".to_string(), Some(("cup".to_string(), false, true))));
            assert_eq!(head(cx, "LeagueShop.Entry", ""), told("Shop.Entry", "league"));
        });
        in_packages(PACKAGED, &[("club.go", "", imports)], |cx| assert_eq!(head(cx, "Shop.Entry", ""), unsaid("Shop.Entry")));
    }

    #[test]
    fn an_import_inside_a_body_says_no_package() {
        let imports = r#""imports":[{"source":"league","specifiers":["Home"],"scope":{"line":1,"endLine":9}}]"#;
        in_packages(PACKAGED, &[("club.go", "cup", imports)], |cx| assert_eq!(head(cx, "Home.Entry", ""), unsaid("Home.Entry")));
    }

    #[test]
    fn the_names_in_front_of_an_owner_are_its_package() {
        let imports = r#""imports":[{"source":"league","specifiers":["cup"]},{"source":"a","specifiers":["twice"]},{"source":"b","specifiers":["twice"]}]"#;
        let functions = list("functions", &[function("play", [3, 4], r#""params":[{"name":"shop"}]"#)]);
        let garage = classes(&[class("Garage", [5, 9], &[function("park", [6, 7], r#""params":[{"name":"van"}]"#)], r#""properties":[{"name":"car"}]"#)]);
        let own = fields(&[imports, &functions, &garage]);
        in_packages(PACKAGED, &[("club.go", "x", &own)], |cx| {
            let inline = |path: &str| ("Home.Entry".to_string(), Some((path.to_string(), true, false)));
            assert_eq!(head(cx, "Home.Entry", "cup.old"), inline("league.cup.old"));
            assert_eq!(head(cx, "Home.Entry", "away.old"), inline("away.old"));
            for value in ["twice", "shop", "van.x", "car"] {
                assert_eq!(head(cx, "Home.Entry", value), unsaid("Home.Entry"));
            }
        });
        in_packages("", &[("club.go", "x", &own)], |cx| assert_eq!(head(cx, "Home.Entry", "cup"), unsaid("Home.Entry")));
    }

    /// The class at the path as `file:name`, from the file `near`.
    fn at(cx: Cx, written: &str, near: &str, namespaces: bool, said: Option<&OwnerPackage>) -> String {
        let env = Seen { cx, near: cx.run.file(near) };
        let found = cx.owner_path(written, &env, namespaces, said).unwrap();
        found.map_or(String::new(), |found| format!("{}:{}", cx.run.path(found.file), cx.run.texts.get(found.name)))
    }

    fn table(owner: &str, more: &str) -> String {
        classes(&[class(owner, [1, 9], &[], more), class("Entry", [2, 3], &[], "")])
    }

    #[test]
    fn an_owner_path_is_read_in_the_file_of_the_owner() {
        let (home, away) = (table("Home", ""), table("Away", ""));
        in_packages("", &[("home.go", "a", &home), ("away.go", "b", &away), ("club.go", "a", &away)], |cx| {
            assert_eq!(at(cx, "Home.Entry", "club.go", false, None), "home.go:Entry");
            assert_eq!(at(cx, "Away.Entry", "club.go", false, None), "club.go:Entry");
            // Two files have both, and neither is the one that is seen.
            assert_eq!(at(cx, "Away.Entry", "home.go", false, None), "");
            assert_eq!(at(cx, "Home.Row", "home.go", false, None), "");
        });
    }

    #[test]
    fn an_owner_that_no_file_lists_is_stated_by_the_class_it_holds() {
        let stated = classes(&[class("Entry", [1, 1], &[], r#""owner":"Home""#)]);
        in_packages("", &[("home.go", "a", &stated), ("club.go", "a", "")], |cx| assert_eq!(at(cx, "Home.Entry", "club.go", false, None), "home.go:Entry"));
    }

    #[test]
    fn a_nested_type_is_read_through_the_supertypes_of_the_owner() {
        let cup = classes(&[class("Cup", [1, 9], &[], r#""extends":"kit.Home<Entry>","implements":["lower","Away"]"#)]);
        let (home, final_) = (table("Home", ""), classes(&[class("Final", [1, 2], &[], r#""extends":"Cup""#)]));
        in_packages("", &[("home.go", "a", &home), ("cup.go", "a", &cup), ("final.go", "a", &final_)], |cx| {
            assert_eq!(at(cx, "Cup.Entry", "", false, None), "home.go:Entry");
            assert_eq!(at(cx, "Final.Entry", "", false, None), "home.go:Entry");
        });
        // Two supertypes that hold one each decide nothing.
        in_packages("", &[("home.go", "a", &home), ("cup.go", "a", &cup), ("away.go", "a", &table("Away", ""))], |cx| {
            assert_eq!(at(cx, "Cup.Entry", "", false, None), "");
        });
    }

    #[test]
    fn supertypes_are_followed_three_hops() {
        let heir = |name: &str, base: &str| classes(&[class(name, [1, 2], &[], &format!(r#""extends":"{base}""#))]);
        let files = [table("A", ""), heir("B", "A"), heir("C", "B"), heir("D", "C"), heir("E", "D")];
        in_packages("", &[("a.go", "", &files[0]), ("b.go", "", &files[1]), ("c.go", "", &files[2]), ("d.go", "", &files[3]), ("e.go", "", &files[4])], |cx| {
            assert_eq!(at(cx, "D.Entry", "", false, None), "a.go:Entry");
            assert_eq!(at(cx, "E.Entry", "", false, None), "");
        });
    }

    #[test]
    fn an_owner_may_name_a_type_for_another() {
        let types = classes(&[class("Types", [1, 9], &[], r#""typeMembers":{"Player":"league.Player"}"#)]);
        in_packages("", &[("types.go", "a", &types)], |cx| assert_eq!(at(cx, "Types.Player", "", false, None), "types.go:type league.Player"));
    }

    #[test]
    fn namespaces_may_stand_in_front_of_an_owner() {
        in_packages("", &[("home.go", "a", &table("Home", ""))], |cx| {
            assert_eq!(at(cx, "League.Home.Entry", "", true, None), "home.go:Entry");
            assert_eq!(at(cx, "League.Home.Row", "", true, None), "");
            assert_eq!(at(cx, "Entry", "", true, None), "");
            assert_eq!(at(cx, "League.Home.Entry", "", false, None), "");
        });
    }

    fn package(cx: Cx, path: &str, source: &str) -> OwnerPackage {
        OwnerPackage { path: path.to_string(), source: cx.file_of(source), inline: false, maybe: false }
    }

    #[test]
    fn the_package_of_an_owner_tells_its_namesakes_apart() {
        let home = table("Home", "");
        in_packages("", &[("a.go", "league", &home), ("b.go", "cup", &home), ("club.go", "cup", "")], |cx| {
            let from = |path: &str| at(cx, "Home.Entry", "b.go", false, Some(&package(cx, path, "club.go")));
            assert_eq!(from("league"), "a.go:Entry");
            assert_eq!(from("cup"), "b.go:Entry");
            // The rest of the path is a class of the file.
            assert_eq!(from("league.Home"), "a.go:Entry");
            // Where the package has no file, what the name means from the written place decides, but not for a path that is
            // written out.
            assert_eq!(from("shop"), "b.go:Entry");
            assert_eq!(at(cx, "Home.Entry", "b.go", false, Some(&OwnerPackage { inline: true, ..package(cx, "shop", "club.go") })), "");
            assert_eq!(at(cx, "Home.Entry", "", false, Some(&package(cx, "shop", "club.go"))), "");
            assert_eq!(at(cx, "Home.Entry", "", false, Some(&OwnerPackage { inline: true, maybe: true, ..package(cx, "shop", "club.go") })), "");
        });
    }

    #[test]
    fn an_owner_on_one_line_is_found_by_the_package_of_the_class_it_holds() {
        let stated = classes(&[class("Entry", [1, 1], &[], r#""owner":"Home""#)]);
        in_packages("", &[("a.go", "league", &stated), ("b.go", "cup", &stated), ("club.go", "cup", "")], |cx| {
            assert_eq!(at(cx, "Home.Entry", "", false, Some(&package(cx, "league", "club.go"))), "a.go:Entry");
        });
    }

    #[test]
    fn a_path_may_be_relative_to_the_packages_around() {
        let home = table("Home", "");
        let files = [
            ("a.go", "league.cup.kit", home.as_str()),
            ("b.go", "kit", &home),
            ("c.go", "far.old.kit", &home),
            ("club.go", "league.cup", ""),
            ("shop.go", "shop", ""),
        ];
        in_packages(r#""importsRelativeToPackage":true"#, &files, |cx| {
            let from = |path: &str, source: &str| at(cx, "Home.Entry", "", false, Some(&package(cx, path, source)));
            assert_eq!(from("kit", "club.go"), "a.go:Entry");
            assert_eq!(from("kit", "shop.go"), "b.go:Entry");
            assert_eq!(from("old.kit", "shop.go"), "c.go:Entry");
            assert_eq!(from("new.kit", "shop.go"), "");
        });
    }

    #[test]
    fn a_written_path_is_given_where_it_ends_in_the_name() {
        with_run(Given { stated: r#""libraryNamespaces":["std"]"#, files: &[("club.go", "")], ..Given::default() }, |cx| {
            let path = |written: &str, name: &str| cx.written_type_path(Some(written), name, Language::Go).unwrap().unwrap_or_default();
            assert_eq!(path("const league::Club&", "Club"), "league::Club");
            assert_eq!(path("::league :: cup::Club *", "cup::Club"), "league::cup::Club");
            assert_eq!(path("std::map<int, league::Club>", "map"), "");
            assert_eq!(path("std::map<int, league::Club>", "Club"), "league::Club");
            assert_eq!(path("stdx::map", "map"), "stdx::map");
            assert_eq!(path("Club", "Club"), "");
            assert_eq!(cx.written_type_path(None, "Club", Language::Go), Ok(None));
            assert!(in_library_namespace(cx.run, Language::Go, "std") && !in_library_namespace(cx.run, Language::Php, "std"));
        });
    }

    #[test]
    fn a_name_from_the_top_keeps_its_path_where_scopes_are_searched() {
        let name = |stated: &str, written: &str| {
            with_run(Given { stated, files: &[("club.go", "")], ..Given::default() }, |cx| {
                let name = cx.scoped_type_name(Some(written), Language::Go).unwrap();
                name.map(|name| cx.run.texts.get(name).to_string()).unwrap_or_default()
            })
        };
        const LEXICAL: &str = r#""has":{"lexicalConstants":true}"#;
        assert_eq!(name(LEXICAL, "::Club"), "::Club");
        assert_eq!(name(LEXICAL, "::League::Club"), "::League::Club");
        assert_eq!(name(LEXICAL, ""), "");
        assert_eq!(name(LEXICAL, "Club"), "Club");
        // Only a path that begins at the top does, and only one that ends in the name.
        assert_eq!(name(LEXICAL, "League::Club"), name("", "League::Club"));
        assert_eq!(name("", "::Club"), "Club");
    }

    #[test]
    fn what_stands_in_front_of_an_owner_is_read_off_the_written_type() {
        let before = |written: Option<&str>| owner_qualifier(written, "Home.Entry").unwrap();
        assert_eq!([None, Some(""), Some("Home.Entry"), Some("Entry")].map(before), [""; 4]);
        assert_eq!([Some("league.Home.Entry"), Some("league.cup.Home.Entry[]")].map(before), ["league", "league.cup"]);
    }
}
