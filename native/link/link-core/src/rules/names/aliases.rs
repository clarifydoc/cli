//! A type that is named by an alias.

use crate::calls::{ResolvedType, Via};
use crate::languages::{parts_in_directory_of, same_type_space};
use crate::lookup::pick::path_to;
use crate::members::package_written_alias;
use crate::tables::AliasTrail;
use crate::type_files::namespaced::ScopeOf;
use crate::{Cx, Res, Told, TypeRef};
use link_api::Text;
use link_shared::written::is_one_word;
use model::FileId;

impl<'m> Cx<'_, 'm> {
    /// The type that the name is an alias of; the name itself for none. An alias in front of a path is one too: for
    /// `League::Iterator` beside `typedef Table League;` it is the class that `Table` nests.
    // port: src/core/symbol-linker.ts#dealias@5b4fa8e2d429
    pub(crate) fn dealias(self, type_name: Text, file: FileId, via: Option<&mut Via>) -> Res<Text> {
        let (run, files) = (self.run, &self.tables.class_files);
        let Some(aliases) = &self.tables.type_aliases else { return Ok(type_name) };
        let is_class = |name: Text, near: FileId| Ok(files.of(name).iter().any(|holder| same_type_space(run, near, *holder)));
        let mut trail = AliasTrail::default();
        let whole = self.follow_type_alias(Some(aliases), type_name, file, is_class, Some(&mut trail))?;
        if let Some(via) = via.filter(|_| trail.file.is_some()) {
            (via.file, via.written) = (trail.file, trail.written);
            if let Some(steps) = &mut via.steps {
                steps.extend(trail.steps);
            }
        }
        let path = run.texts.get(type_name);
        if whole != type_name || !path.contains("::") || !files.of(type_name).is_empty() {
            return Ok(whole);
        }
        let cuts: Vec<usize> = path.match_indices("::").map(|(at, _)| at).collect();
        for cut in cuts.into_iter().rev() {
            let Some(head) = run.texts.find(&path[..cut]) else { continue };
            let target = self.follow_type_alias(Some(aliases), head, file, is_class, None)?;
            let nested = run.texts.find(&[run.texts.get(target), &path[cut..]].concat());
            if let Some(nested) = nested.filter(|nested| target != head && !files.of(*nested).is_empty()) {
                return Ok(nested);
            }
        }
        Ok(type_name)
    }

    /// The class behind an alias of a type that is written through its package (`type Expands = expand.Expand[Kind]`), where
    /// the parts of a type stand in its folder. The package is one of the file with the alias, so the class is looked for
    /// from there and not by the bare name. Nothing where the alias leads to none, unsaid where there is no such alias.
    pub(crate) fn aliased_written_type(self, type_name: Text, file: FileId, project: Text, scope: ScopeOf) -> Res<Told<TypeRef>> {
        Ok(match self.resolved_behind_alias(type_name, file, project, scope)? {
            Told::Is(found) => Told::Is(found.class),
            Told::Nothing => Told::Nothing,
            Told::Unsaid => Told::Unsaid,
        })
    }

    /// The same, and whether its owner led to it.
    // port: src/core/symbol-linker.ts#aliasedWrittenType@6484556e8562
    pub(super) fn resolved_behind_alias(self, type_name: Text, file: FileId, project: Text, scope: ScopeOf) -> Res<Told<ResolvedType>> {
        let run = self.run;
        if self.tables.type_aliases.is_none() || !parts_in_directory_of(run, run.language_of(file)) {
            return Ok(Told::Unsaid);
        }
        let mut via = Via::default();
        let followed = self.dealias(type_name, file, Some(&mut via))?;
        let (Some(declared_in), Some(text)) = (via.file.filter(|_| followed != type_name), via.written) else { return Ok(Told::Unsaid) };
        let Some(written) = package_written_alias(run.texts.get(text), run.texts.get(followed)) else { return Ok(Told::Unsaid) };
        self.type_ref_anew(followed, declared_in, project, scope, Some(written)).map(Told::or_nothing)
    }

    /// The class that the file itself calls so by a path (`Kit = Club.Kit`), where a class inside another one is an attribute
    /// of it: the bare name means that one there, and no class of the name at the top of a file.
    // port: src/core/symbol-linker.ts#nestedClassAlias@a1eceb8d30a8
    pub(super) fn nested_class_alias(self, name: Text, file: FileId, written: Option<&str>) -> Res<Option<TypeRef>> {
        let (run, model) = (self.run, self.run.model());
        if !self.nested_are_members(file) || path_to(written, run.texts.get(name)).len() > 1 {
            return Ok(None);
        }
        let aliases = run.analysis(file).type_aliases(model).unwrap_or_default().of(model);
        let Some(alias) = aliases.iter().find(|alias| Text::from(alias.name) == name) else { return Ok(None) };
        let path = run.text(alias.r#type);
        if !path.contains('.') || !path.split('.').all(is_one_word) {
            return Ok(None);
        }
        Ok(match self.class_by_path(path, file, None)? {
            Told::Is(class) => Some(class),
            Told::Nothing | Told::Unsaid => None,
        })
    }
}
