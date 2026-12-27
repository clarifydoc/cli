//! What a bare name and a base mean where constants are looked up lexically.

use crate::context::Told;
use crate::groups::Groups;
use crate::lookup::constants::declaring_parts;
use crate::name_set::NameSet;
use crate::tables::TypeRef;
use crate::visible::project_of;
use crate::{Cx, Res};
use link_api::Text;
use model::{ClassInfo, FileId, Id, ManifestFactsHas};

impl<'r> Cx<'r, '_> {
    /// The files that declare the class which a bare name means in the file, where constants are looked up lexically: those
    /// that declare it in the innermost namespace of the file that holds one, else in what these inherit, else at the top level.
    /// A file may open several namespaces side by side, and no line is known here: where two that are not nested in each other
    /// each declare the name, both take part. `None` where the language looks names up otherwise, where the name is a path, and
    /// where no class is declared there.
    // port: src/core/symbol-linker.ts#lexicalNameFiles@0a26c992b2eb
    pub(super) fn lexical_name_files(self, name: Text, file: FileId) -> Res<Option<Vec<FileId>>> {
        let (run, texts) = (self.run, &self.run.texts);
        let looks_up = run.facts_for(run.language_of(file)).is_some_and(|facts| facts.has.get(run.model(), ManifestFactsHas::LexicalConstants).is_some());
        if !looks_up || texts.get(name).contains("::") || self.tables.class_files.of(name).len() < 2 {
            return Ok(None);
        }
        let paths = self.type_paths()?;
        let scope_of = |path: Text| texts.get(path).strip_suffix(texts.get(name))?.strip_suffix("::").filter(|scope| !scope.is_empty());
        let nesting: Vec<&str> = self.paths_ending_in(name)?.filter_map(scope_of).collect();
        let opened = self.opened_paths(file)?;
        let is_opened = |scope: &&str| opened.iter().any(|path| texts.get(*path) == *scope);
        let scopes: Vec<&str> = nesting.iter().copied().filter(is_opened).collect();
        let is_innermost = |scope: &&str| !scopes.iter().any(|other| other.strip_prefix(*scope).is_some_and(|rest| rest.starts_with("::")));
        let mut holders: Vec<&str> = scopes.iter().copied().filter(is_innermost).collect();
        if holders.is_empty() && !nesting.is_empty() {
            let inherited = self.inherited_paths(file)?;
            holders = nesting.into_iter().filter(|scope| texts.find(scope).is_some_and(|scope| inherited.contains(scope))).collect();
        }
        let meant = match holders[..] {
            [] => vec![name],
            _ => holders.iter().filter_map(|scope| texts.find(&[*scope, "::", texts.get(name)].concat())).collect(),
        };
        let mut files = Vec::new();
        for path in meant {
            let declared: Vec<_> = paths.get(path).into_iter().flatten().filter(|one| one.name == name).copied().collect();
            for one in declaring_parts(self, &declared)? {
                if !files.contains(&one.file) {
                    files.push(one.file);
                }
            }
        }
        Ok(Some(files).filter(|files| !files.is_empty()))
    }

    /// The paths of classes whose last name it is, in the order they are declared.
    // port: src/core/symbol-linker.ts#typePathsEndingIn@0d1e5e0699ab
    fn paths_ending_in(self, leaf: Text) -> Res<impl Iterator<Item = Text> + 'r> {
        let texts = &self.run.texts;
        let by_leaf = link_api::once_or_try(&self.caches.type_files.paths_by_leaf, || -> Res<Groups<Text>> {
            let leaf_of = |path: Text| texts.get(path).rsplit("::").next().map(|leaf| (texts.keep(leaf), path));
            Ok(Groups::new(self.type_paths()?.rows().iter().filter_map(|(path, _)| leaf_of(*path)).collect()))
        })?;
        Ok(by_leaf.of(leaf))
    }

    /// The paths of the classes that the file opens, and of what these descend from or mix in.
    fn inherited_paths(self, file: FileId) -> Res<&'r NameSet> {
        self.caches.type_files.inherited_paths.of_or_try(file, || {
            let mut inherited = Vec::new();
            for scope in self.opened_paths(file)? {
                inherited.extend(self.ancestor_paths_of(self.run.language_of(file), *scope)?.iter().copied());
            }
            Ok(NameSet::from_iter(inherited))
        })
    }

    /// The class that the base of the class `within` of the file names: read outside the class that it heads and never that
    /// class (`class Club < Club` in `module League` extends the one at the top). `None` where no class is declared at any path
    /// that it may mean.
    // port: src/core/symbol-linker.ts#lexicalBase@88b72600272d
    pub(super) fn lexical_base(self, written: &str, file: FileId, within: Text) -> Res<Option<TypeRef>> {
        self.caches.type_files.lexical_bases.get_or_try((file, within, self.run.texts.keep(written)), || {
            let Some(class) = self.class_of(TypeRef { name: within, file }) else { return Ok(None) };
            let Some(path) = self.base_path(written, file, class)? else { return Ok(None) };
            let from_the_top = ["::", self.run.texts.get(path)].concat();
            match self.lexical_path(&from_the_top, file, project_of(self.run, file), &self.tables.class_at)? {
                Told::Is(found) => Ok(Some(found)),
                Told::Nothing | Told::Unsaid => self.fullest_part(path),
            }
        })
    }

    /// The path of the constant that the base of the class names.
    fn base_path(self, written: &str, file: FileId, class: Id<ClassInfo>) -> Res<Option<Text>> {
        let (run, language) = (self.run, self.run.language_of(file));
        let Some(lexical) = run.ask(language).lexical_constants() else { return Ok(None) };
        let (Some(nesting), Some(path_of)) = (lexical.nesting()?, lexical.path_of()?) else { return Ok(None) };
        let (class, classes) = (class.of(run.model()), run.analysis(file).classes.of(run.model()));
        let path = self.superclass_path(language, written, &nesting(classes, class.line, run), &path_of(class, classes, run))?;
        Ok(path.filter(|path| *path != Text::EMPTY))
    }

    /// The class at the path, in the file that declares the most of it, where several open it and none is nearer. The first of
    /// those that declare as much.
    // port: src/core/symbol-linker.ts#fullestPart@cd86ad28eca3
    fn fullest_part(self, path: Text) -> Res<Option<TypeRef>> {
        let (run, model) = (self.run, self.run.model());
        let declared = self.type_paths()?.get(path).into_iter().flatten();
        let fullest = declared.reduce(|best, one| if one.class.of(model).methods.len() > best.class.of(model).methods.len() { one } else { best });
        Ok(fullest.map(|one| TypeRef { name: self.twins(one.file).class_key_in(run, one.class.of(model)), file: one.file }))
    }
}
