//! The packages that the project declares, and a class behind one that it does not.

use crate::name_set::NameSet;
use crate::{Cx, Res, Site};
use link_api::Text;
use link_shared::written::is_word;

/// Every run of names inside a path with dots.
fn runs_of(path: &str) -> impl Iterator<Item = &str> {
    let starts = std::iter::once(0).chain(path.match_indices('.').map(|(at, _)| at + 1));
    starts.flat_map(move |start| {
        let ends = path[start..].match_indices('.').map(move |(at, _)| start + at).chain([path.len()]);
        ends.map(move |end| &path[start..end])
    })
}

impl<'r, 'm> Cx<'r, 'm> {
    /// Whether the path of a class (`java.nio.file.Files`) begins at a package that no file of the project spells. A head that
    /// is a value is no package, and a run of names inside a package of the project may be written relative to one around it.
    // port: src/core/symbol-linker.ts#writtenLibraryPackage@df1a614e743c
    pub(crate) fn written_library_package(self, site: Site<'m>, path: &[Text]) -> Res<bool> {
        if !self.spells_a_package(path) || self.shadowed_by_scope(site.file, site.symbol, path[0])? {
            return Ok(false);
        }
        let packages: Vec<&str> = path[..path.len() - 1].iter().map(|name| self.run.texts.get(*name)).collect();
        // The set is made first: it is what gives a run of names its number.
        let known = self.package_runs();
        Ok(!self.run.texts.find(&packages.join(".")).is_some_and(|packages| known.contains(packages)))
    }

    /// Every run of names inside the packages that the files declare (`league.cup` of `com.example.league.cup`).
    fn package_runs(self) -> &'r NameSet {
        let (run, model) = (self.run, self.run.model());
        self.caches.rules.classes.package_runs.get_or_init(|| {
            let packages = run.files().iter().filter_map(|file| file.package_name(model).or(file.declared_namespace));
            let packages: NameSet = packages.map(Text::from).collect();
            packages.iter().flat_map(|package| runs_of(run.texts.get(*package))).map(|names| run.texts.keep(names)).collect()
        })
    }

    /// Whether the names are those of packages (`java.nio.file`) and the last one is that of a class.
    fn spells_a_package(self, names: &[Text]) -> bool {
        let is_package = |name: &str| name.starts_with(|c: char| c.is_ascii_lowercase()) && name.chars().all(|c| matches!(c, 'a'..='z' | '0'..='9' | '_'));
        let Some((class, packages)) = names.split_last() else { return false };
        let class = self.run.texts.get(*class);
        let is_class = class.starts_with(|c: char| c.is_ascii_uppercase()) && class.chars().all(is_word) && class.contains(|c: char| c.is_ascii_lowercase());
        is_class && packages.iter().all(|name| is_package(self.run.texts.get(*name)))
    }
}
