use lookup::LookupMap;
use model::{said, Model, PackageEcosystem, Str, SubProject};
use std::borrow::Cow;

/// A package that a sub-project declares or requires (`PackageRoot`, with the registry it is one of).
#[derive(Clone)]
pub struct Package<'m> {
    pub ecosystem: PackageEcosystem,
    pub name: &'m str,
    pub root: Cow<'m, str>,
    /// Required from outside, so its root is that of who requires it.
    pub external: bool,
}

/// The packages that a language can import. A rule takes the first of two that fit alike, so who must know whether the answer
/// hangs on their order asks it with both lists.
pub struct Importable<'m> {
    pub in_order: Box<[Package<'m>]>,
    pub last_first: Box<[Package<'m>]>,
}

/// The packages of a run's sub-projects.
pub(crate) struct Packages<'m> {
    pub rows: Vec<Package<'m>>,
    /// The places in `rows` of the packages of one name.
    by_name: LookupMap<(PackageEcosystem, &'m str), Vec<usize>>,
}

impl<'m> Packages<'m> {
    /// Those of one registry come in the order in which TypeScript lists them. A declared package is left out where an
    /// earlier row, declared or required, has its name and root, a required one where any row has its name.
    // port: src/core/import-directories.ts#packageRootsOf@0b87b1628d78
    pub fn new(sub_projects: &[SubProject], model: &'m Model) -> Self {
        let text = |string: Str| model.strings.get(string);
        let mut packages = Packages { rows: Vec::new(), by_name: LookupMap::new() };
        for project in sub_projects {
            let root = root_of(text(project.root));
            if let (Some(name), Some(ecosystem)) = (said(project.package_name).map(text), project.package_ecosystem) {
                packages.declare(ecosystem, name, root.clone());
            }
            for package in project.required_packages.unwrap_or_default().of(model) {
                let name = text(package.name);
                if !packages.by_name.contains_key(&(package.ecosystem, name)) {
                    packages.add(Package { ecosystem: package.ecosystem, name, root: root.clone(), external: true });
                }
            }
            for package in project.packages.unwrap_or_default().of(model) {
                let own = package.root.map(|own| Cow::Borrowed(text(own)));
                packages.declare(package.ecosystem, text(package.name), own.unwrap_or_else(|| root.clone()));
            }
        }
        packages
    }

    fn declare(&mut self, ecosystem: PackageEcosystem, name: &'m str, root: Cow<'m, str>) {
        if !self.by_name.get(&(ecosystem, name)).is_some_and(|known| known.iter().any(|place| self.rows[*place].root == root)) {
            self.add(Package { ecosystem, name, root, external: false });
        }
    }

    fn add(&mut self, package: Package<'m>) {
        self.by_name.entry((package.ecosystem, package.name)).or_default().push(self.rows.len());
        self.rows.push(package);
    }

    /// The root of the first package of a name, a required one too.
    pub fn first_root(&self, ecosystem: PackageEcosystem, name: &str) -> Option<&str> {
        self.by_name.get(&(ecosystem, name)).map(|places| self.rows[places[0]].root.as_ref())
    }

    /// The one root of the declared packages of a name; `None` where they have several.
    pub fn root(&self, ecosystem: PackageEcosystem, name: &str) -> Option<&str> {
        let mut declared = self.by_name.get(&(ecosystem, name))?.iter().copied().filter(|place| !self.rows[*place].external);
        let first = declared.next()?;
        declared.all(|other| self.rows[other].root == self.rows[first].root).then(|| self.rows[first].root.as_ref())
    }
}

/// The root of a sub-project with `/` and none at its end.
fn root_of(written: &str) -> Cow<'_, str> {
    if written.contains('\\') {
        Cow::Owned(written.replace('\\', "/").trim_end_matches('/').to_string())
    } else {
        Cow::Borrowed(written.trim_end_matches('/'))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use model::List;

    fn packages(sub_projects: &str) -> Vec<String> {
        let mut model = Model::default();
        let projects: List<SubProject> = model::read(&mut model, sub_projects).unwrap();
        let packages = Packages::new(projects.of(&model), &model);
        let external = |package: &Package| if package.external { ", from outside" } else { "" };
        packages.rows.iter().map(|package| format!("{} in {}{}", package.name, package.root, external(package))).collect()
    }

    #[test]
    fn a_root_has_slashes_and_none_at_its_end() {
        let of = |root: &str| packages(&format!(r#"[{{"root":"{root}","packageName":"club","packageEcosystem":"npm"}}]"#));
        let roots = ["web/", r"web\\club\\", "/", "", "web//"].map(|root| of(root).remove(0));
        assert_eq!(roots, ["club in web", "club in web/club", "club in ", "club in ", "club in web"]);
    }

    #[test]
    fn a_package_that_is_listed_is_not_listed_again() {
        let rows = packages(
            r#"[
                {"root":"web","packageName":"club","packageEcosystem":"npm",
                 "requiredPackages":[{"ecosystem":"npm","name":"kit"},{"ecosystem":"npm","name":"club"},{"ecosystem":"npm","name":"kit"}],
                 "packages":[{"ecosystem":"npm","name":"club"},{"ecosystem":"npm","name":"kit"},{"ecosystem":"npm","name":"kit","root":"kits/"}]},
                {"root":"cup","packageName":"","packageEcosystem":"npm","packages":[{"ecosystem":"npm","name":"club"},{"ecosystem":"pypi","name":"kit"}]}
            ]"#,
        );
        assert_eq!(rows, ["club in web", "kit in web, from outside", "kit in kits/", "club in cup", "kit in cup"]);
    }

    #[test]
    fn a_name_with_several_roots_has_none() {
        let mut model = Model::default();
        let json = r#"[
            {"root":"web","packageName":"club","packageEcosystem":"npm","requiredPackages":[{"ecosystem":"npm","name":"kit"}]},
            {"root":"a","packageName":"cup","packageEcosystem":"npm"},{"root":"b","packageName":"cup","packageEcosystem":"npm"}
        ]"#;
        let projects: List<SubProject> = model::read(&mut model, json).unwrap();
        let packages = Packages::new(projects.of(&model), &model);
        let names = ["club", "kit", "cup", "none"];
        assert_eq!(names.map(|name| packages.root(PackageEcosystem::Npm, name)), [Some("web"), None, None, None]);
        assert_eq!(names.map(|name| packages.first_root(PackageEcosystem::Npm, name)), [Some("web"), Some("web"), Some("a"), None]);
    }
}
