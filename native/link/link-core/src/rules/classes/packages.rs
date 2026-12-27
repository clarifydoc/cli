//! What a path through a declared package leads to.

use super::memo::{PackageIndex, PackageMembers};
use crate::calls::PathOwner;
use crate::groups::{add_once, Groups};
use crate::packages::packages_around;
use crate::{Cx, Res, TypeRef};
use link_api::{NumberMap, NumberTable, Text};
use link_shared::extension_family;
use link_shared::written::{is_capitalized, is_word};
use model::{says, trim, ClassInfo, FileAnalysis, FileId, Id};
use std::cmp::Reverse;

impl<'r, 'm> Cx<'r, 'm> {
    /// Whether the type is written with a package path of two names or more, all in small letters, that is not the package of
    /// the class: a library has a type of that name.
    // port: src/core/symbol-linker.ts#writtenThroughOtherPackage@fa598d6782d9
    pub(crate) fn written_through_other_package(self, written: Text, class: TypeRef) -> Res<bool> {
        let head = trim(self.run.texts.get(written).split(['<', '[']).next().unwrap_or_default());
        let Some((package, name)) = head.rsplit_once('.') else { return Ok(false) };
        let path = package.contains('.') && name == self.run.texts.get(class.name) && package.split('.').all(is_package_name);
        Ok(path && !self.qualifier_fits(head, class.file))
    }

    /// The class of a declared package that a path of names leads to. `names` ends with the last owner, and the answer says
    /// which of them the class is. Where the language completes a path from the packages around the caller, those count too.
    /// None where no package bears the path out, and where two classes do.
    // port: src/core/symbol-linker.ts#packagePathOwner@c4efb8885be1
    pub(crate) fn package_path_owner(self, file: FileId, names: &[Text]) -> Res<Option<PathOwner>> {
        let (run, model, texts) = (self.run, self.run.model(), &self.run.texts);
        let analysis = run.analysis(file);
        let capitals = names.iter().skip(1).rev().take_while(|name| is_capitalized(texts.get(**name))).count();
        if capitals == 0 {
            return Ok(None);
        }
        let mut roots = Vec::new();
        let nested = run.states(analysis.language, |facts| facts.nested_package_lookup);
        if nested || run.states(analysis.language, |facts| facts.imports_relative_to_package) {
            roots.extend(packages_around(self.package_of(file)));
        }
        roots.push("");
        if nested {
            roots.extend(run.imports_of(file).iter().filter(|import| import.is_namespace).map(|import| run.text(import.source)));
        }
        let path: Vec<&str> = names.iter().map(|name| texts.get(*name)).collect();
        for k in (names.len() - capitals..names.len()).rev() {
            let Some(holders) = self.tables.class_name_index.get(names[k]) else { continue };
            let qualifier = path[..k].join(".");
            let package_in = |holder: FileId| run.analysis(holder).package_name(model).map(|name| run.text(name));
            let wanted = |package: &str| roots.iter().any(|root| completes(package, root, &qualifier));
            let declares = |holder: &FileId| package_in(*holder).is_some_and(wanted) && self.tables.class_at.has(*holder, names[k]);
            let declaring: Vec<FileId> = holders.iter().copied().filter(declares).collect();
            if declaring.is_empty() {
                continue;
            }
            let near: Vec<FileId> = declaring.iter().copied().filter(|holder| run.analysis(*holder).project_id == analysis.project_id).collect();
            let [file] = if near.is_empty() { declaring } else { near }[..] else { return Ok(None) };
            return Ok(Some(PathOwner { k, file, relative: package_in(file) != Some(&*qualifier) }));
        }
        Ok(None)
    }

    /// The file of the class that the head of a chain names through a whole package path
    /// (`com.example.league.Fixtures.open().time`), up to the first call. None for a head that a local shadows.
    // port: src/core/symbol-linker.ts#packagePathChainFile@3421d61f8c2a
    pub(crate) fn package_path_chain_file(self, file: FileId, parts: &[Text], shadowed: bool) -> Res<Option<FileId>> {
        let first_call = parts.iter().position(|part| self.run.texts.get(*part).contains('('));
        match first_call {
            Some(at) if at >= 3 && !shadowed => Ok(self.package_path_owner(file, &parts[..at])?.map(|owner| owner.file)),
            _ => Ok(None),
        }
    }

    /// Each package that a file of the project declares with its members by name, and the names that a class has as a member.
    // port: src/core/symbol-linker.ts#packageIndex@0f2117b6ef2b
    pub(super) fn package_index(self) -> &'r PackageIndex {
        self.caches.rules.classes.package_index.get_or_init(|| {
            let (run, model) = (self.run, self.run.model());
            let mut member_names = NumberMap::default();
            let mut of_packages: NumberTable<(Text, Text), Vec<&'m FileAnalysis>> = NumberTable::default();
            for file in run.files() {
                let family = self.family_text(file.file_path);
                for class in file.classes.of(model) {
                    member_names.insert((family, run.class_name(class)), ());
                    for property in class.properties.of(model) {
                        member_names.insert((family, property.name.into()), ());
                    }
                }
                if let Some(package) = file.package_name(model).filter(|name| says(*name)) {
                    of_packages.get_or_set((family, package.into()), Vec::new).push(file);
                }
            }
            let mut packages = NumberMap::default();
            for (key, files) in of_packages.rows() {
                packages.insert(*key, self.package_members(files));
            }
            PackageIndex { packages, member_names }
        })
    }

    fn package_members(self, files: &[&'m FileAnalysis]) -> PackageMembers {
        let (run, model) = (self.run, self.run.model());
        let (mut functions, mut classes, mut values) = (Vec::new(), Vec::new(), Vec::<Text>::new());
        for file in files {
            for id in file.functions.ids() {
                let function = id.of(model);
                if function.synthetic(model).is_none() && !function.params.of(model).iter().any(|param| param.is_receiver(model).is_some()) {
                    functions.push((function.name.into(), (file.file_path, id)));
                }
            }
            classes.extend(self.top_level_classes(file).into_iter().map(|id| (run.class_name(id.of(model)), (file.file_path, id))));
            let bindings = file.module_bindings(model).unwrap_or_default().of(model);
            values.extend(bindings.iter().filter(|binding| binding.exported).map(|binding| Text::from(binding.name)));
        }
        PackageMembers { functions: Groups::new(functions), classes: Groups::new(classes), values: values.into_iter().collect() }
    }

    /// The classes of a file that no other class of it is around, one for each name.
    // port: src/core/symbol-linker.ts#topLevelClasses@4a012ad1acf7
    fn top_level_classes(self, file: &'m FileAnalysis) -> Vec<Id<ClassInfo>> {
        let model = self.run.model();
        let mut ordered: Vec<Id<ClassInfo>> = file.classes.ids().collect();
        ordered.sort_by_key(|id| (id.of(model).line, Reverse(id.of(model).end_line)));
        let mut outer: Option<&ClassInfo> = None;
        let mut found: Vec<Id<ClassInfo>> = Vec::new();
        for id in ordered {
            let class = id.of(model);
            let nested = outer.is_some_and(|outer| class.end_line <= outer.end_line && (outer.line < class.line || class.end_line < outer.end_line));
            if outer.is_none_or(|outer| class.end_line > outer.end_line) {
                outer = Some(class);
            }
            let name = self.run.class_name(class);
            if !nested && !found.iter().any(|known| self.run.class_name(known.of(model)) == name) {
                found.push(id);
            }
        }
        found
    }

    /// The files that are of a package, each with it, and declare a class of the name; no cap cuts them short.
    pub(crate) fn packaged_files_of(self, class: Text) -> impl Iterator<Item = FileId> + 'r {
        let index = self.caches.rules.classes.packaged_classes.get_or_init(|| {
            let mut rows = Vec::new();
            for file in self.run.files().iter().filter(|file| !self.package_or_namespace_of(file.file_path).is_empty()) {
                let mut names = Vec::new();
                file.classes.of(self.run.model()).iter().for_each(|class| add_once(&mut names, self.run.class_name(class)));
                rows.extend(names.into_iter().map(|name| (name, file.file_path)));
            }
            Groups::new(rows)
        });
        index.of(class)
    }

    /// The language family of the file as a key, empty where its ending has none.
    pub(super) fn family_text(self, file: FileId) -> Text {
        extension_family(self.run.path(file), self.run).map_or(Text::EMPTY, |family| self.run.texts.keep(family))
    }
}

/// `/^[a-z_]\w*$/`.
fn is_package_name(name: &str) -> bool {
    name.starts_with(|first: char| first.is_ascii_lowercase() || first == '_') && name.chars().all(is_word)
}

/// Whether the package is the qualifier behind the root.
pub(super) fn completes(package: &str, root: &str, qualifier: &str) -> bool {
    if root.is_empty() {
        return package == qualifier;
    }
    package.strip_prefix(root).and_then(|rest| rest.strip_prefix('.')) == Some(qualifier)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{class, classes, fields, function, import, imports, list, with_run, Given};

    fn asked<T>(stated: &str, files: &[(&str, &str)], test: impl FnOnce(Cx) -> T) -> T {
        with_run(Given { language: "scala", stated, files, ..Given::default() }, test)
    }

    fn package(name: &str) -> String {
        format!(r#""packageName":"{name}""#)
    }

    fn names(cx: Cx, path: &str) -> Vec<Text> {
        path.split('.').map(|name| cx.name(name)).collect()
    }

    #[test]
    fn a_type_behind_another_package_is_no_class_of_the_project() {
        let club = fields(&[&package("com.example.league"), &classes(&[class("Club", [1, 9], &[], "")])]);
        asked("", &[("Club.scala", &club)], |cx| {
            let ask =
                |written: &str| cx.written_through_other_package(cx.name(written), TypeRef { name: cx.name("Club"), file: cx.file_of("Club.scala") }).unwrap();
            assert!(ask("org.cars.Club") && ask("org.cars.Club<com.example.league.Kit>[]") && ask("_org.cars.Club "));
            assert!(!ask("com.example.league.Club") && !ask("com.example.league.Club[]"));
            assert!(!ask("cars.Club") && !ask("Club") && !ask("org.Cars.Club") && !ask("org.cars.Kit") && !ask("org.1cars.Club"));
        });
    }

    fn owner(cx: Cx, file: &str, path: &str) -> Option<(usize, String, bool)> {
        cx.package_path_owner(cx.file_of(file), &names(cx, path)).unwrap().map(|owner| (owner.k, cx.run.path(owner.file).to_string(), owner.relative))
    }

    #[test]
    fn a_path_leads_to_the_class_of_a_declared_package() {
        let table = fields(&[&package("com.example.league.models"), &classes(&[class("Table", [1, 9], &[], ""), class("Row", [2, 3], &[], "")])]);
        let caller = fields(&[&package("com.example.app"), &imports(&[import("com.example.league", r#""isNamespace":true"#), import("com.example", "")])]);
        let ask = |stated: &str, path: &str| asked(stated, &[("app.scala", &caller), ("Table.scala", &table)], |cx| owner(cx, "app.scala", path));
        let found = |k, relative| Some((k, "Table.scala".to_string(), relative));
        assert_eq!(ask("", "com.example.league.models.Table"), found(4, false));
        assert_eq!(ask("", "com.example.league.models.Table.Cell"), found(4, false), "the last name is none of the package");
        assert_eq!(ask("", "com.example.league.models.Table.Row"), found(4, false));
        assert_eq!(ask("", "com.example.league.models.Table.row"), None);
        assert_eq!(ask("", "Table"), None);
        assert_eq!(ask("", "com.example.league.Table"), None);
        assert_eq!(ask("", "league.models.Table"), None);
        assert_eq!(ask(r#""importsRelativeToPackage":true"#, "league.models.Table"), found(2, true));
        assert_eq!(ask(r#""importsRelativeToPackage":true"#, "models.Table"), None);
        assert_eq!(ask(r#""nestedPackageLookup":true"#, "models.Table"), found(1, true), "the namespace is imported");
        assert_eq!(ask(r#""nestedPackageLookup":true"#, "com.example.league.models.Table"), found(4, false));
    }

    #[test]
    fn of_two_classes_of_one_path_the_one_of_the_project_is_meant() {
        let table = |project: &str| fields(&[&package("cup.home"), &format!(r#""projectId":"{project}""#), &classes(&[class("Table", [1, 9], &[], "")])]);
        let (app, league) = (table("app"), table("league"));
        asked("", &[("a.scala", &app), ("b.scala", &league), ("c.scala", r#""projectId":"league""#), ("d.scala", r#""projectId":"other""#)], |cx| {
            assert_eq!(owner(cx, "c.scala", "cup.home.Table"), Some((2, "b.scala".to_string(), false)));
            assert_eq!(owner(cx, "d.scala", "cup.home.Table"), None);
        });
    }

    #[test]
    fn a_chain_leads_to_the_class_before_its_first_call() {
        let fixtures = fields(&[&package("cup.home"), &classes(&[class("Fixtures", [1, 9], &[], "")])]);
        asked("", &[("app.scala", ""), ("Fixtures.scala", &fixtures)], |cx| {
            let ask = |path: &str, shadowed| cx.package_path_chain_file(cx.file_of("app.scala"), &names(cx, path), shadowed).unwrap();
            assert_eq!(ask("cup.home.Fixtures.open().time", false), Some(cx.file_of("Fixtures.scala")));
            assert_eq!(ask("cup.home.Fixtures.open().time", true), None);
            assert_eq!(ask("cup.home.fixtures.open().time", false), None);
            assert_eq!(ask("cup.Fixtures.open().time", false), None, "two names are no package path");
            assert_eq!(ask("cup.home.Fixtures.time", false), None);
        });
    }

    #[test]
    fn a_package_holds_the_top_level_names_of_its_files() {
        let first = fields(&[
            &package("cup"),
            &list(
                "functions",
                &[
                    function("whistle", [1, 2], ""),
                    function("made", [3, 3], r#""synthetic":true"#),
                    function("grow", [4, 4], r#""params":[{"name":"kit","isReceiver":true}]"#),
                ],
            ),
            &classes(&[
                class("Club", [10, 20], &[], r#""properties":[{"name":"coach"}]"#),
                class("Badge", [11, 12], &[], ""),
                class("Club", [30, 31], &[], ""),
                class("Kit", [20, 25], &[], ""),
            ]),
            r#""moduleBindings":[{"name":"score","exported":true},{"name":"own","exported":false}]"#,
        ]);
        let second = fields(&[&package("cup"), &list("functions", &[function("whistle", [7, 8], "")])]);
        asked("", &[("a.scala", &first), ("b.scala", &second), ("c.scala", &classes(&[class("Tram", [1, 1], &[], "")]))], |cx| {
            let index = cx.package_index();
            let family = cx.family_text(cx.file_of("a.scala"));
            assert!(index.packages.get(&(family, Text::EMPTY)).is_none());
            let cup = index.packages.get(&(family, cx.name("cup"))).unwrap();
            assert_eq!(["whistle", "made", "grow"].map(|name| cup.functions.of(cx.name(name)).len()), [2, 0, 0]);
            assert_eq!(["Club", "Badge", "Kit"].map(|name| cup.classes.of(cx.name(name)).len()), [1, 0, 1]);
            assert_eq!(["score", "own"].map(|name| cup.values.contains(cx.name(name))), [true, false]);
            assert_eq!(
                ["Club", "coach", "Badge", "Tram", "whistle"].map(|name| index.member_names.contains_key(&(family, cx.name(name)))),
                [true, true, true, true, false]
            );
        });
    }
}
