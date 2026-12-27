use link_api::{ImportedDirectory, Package};
use std::borrow::Cow;

// port: src/extractors/plugins/go/package-directory.ts#join@1f60e63fb703
fn join(root: &str, rest: &str) -> String {
    let between = if root.is_empty() || rest.is_empty() { "" } else { "/" };
    [root, between, rest].concat()
}

/// The name that an import of a directory binds: the one package clause of its files, where `_test` is the test package of
/// the same directory. `club/v2` with `package club` binds `club`, and with `package v2` it binds `v2`. With several
/// clauses (the `package main` of a generator beside the package) the names stay as they are read.
// port: src/extractors/plugins/go/package-directory.ts#goImportBindingNames@06134a387330
pub(crate) fn import_binding_names<'c>(_: &[&'c str], clauses: &[&'c str]) -> Option<Vec<Cow<'c, str>>> {
    let mut names = clauses.iter().map(|clause| clause.strip_suffix("_test").unwrap_or(clause));
    let name = names.next()?;
    (!name.is_empty() && name != "main" && names.all(|other| other == name)).then(|| vec![name.into()])
}

/// The directory that an import names: the module with the longest path that the import starts with, then the rest of the
/// import below the root of that module, or a copy in `vendor/` of the module that the importing file belongs to. Where no
/// module of the repository has the path, it is the standard library or a download, and so is a module that a `go.mod`
/// requires from below the path of a module here. Where no module is known, nobody can say.
// port: src/extractors/plugins/go/package-directory.ts#goPackageDirectory@5ff4342d5002
pub(crate) fn package_directory(importing: &str, source: &str, packages: &[&Package], has_directory: &dyn Fn(&str) -> bool) -> ImportedDirectory {
    if packages.is_empty() {
        return ImportedDirectory::Unknown;
    }
    let mut best: Option<(&Package, &str)> = None;
    for package in packages {
        let Some(rest) = source.strip_prefix(package.name).filter(|rest| rest.is_empty() || rest.starts_with('/')) else { continue };
        let longer = |best: &Package| package.name.len() > best.name.len() || package.name.len() == best.name.len() && best.external;
        if best.is_none_or(|(best, _)| longer(best)) {
            best = Some((package, rest));
        }
    }
    match best {
        Some((package, _)) if package.external => return ImportedDirectory::Outside,
        Some((package, rest)) => return ImportedDirectory::At(join(&package.root, rest.strip_prefix('/').unwrap_or(rest))),
        None => {}
    }
    let holds = |root: &str| root.is_empty() || importing.strip_prefix(root).is_some_and(|rest| rest.starts_with('/'));
    let vendored = |root: &str| join(root, &format!("vendor/{source}"));
    let own = packages.iter().map(|package| package.root.as_ref()).filter(|root| holds(root)).max_by_key(|root| root.len());
    own.map(vendored).filter(|dir| has_directory(dir)).map_or(ImportedDirectory::Outside, ImportedDirectory::At)
}
