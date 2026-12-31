//! The names that stand above and below a class, over the whole project and within one file.

use super::memo::{NamesakeBases, SupertypeNames};
use crate::basics::names::name_closure;
use crate::classes::declaration::declared_supertypes;
use crate::groups::Groups;
use crate::name_set::NameSet;
use crate::tables::{bare_class_name, last_name_of};
use crate::{Cx, Res, Told};
use js_regex::js_regex;
use link_api::{NumberMap, NumberSet, Text};
use link_shared::services::bases_of;
use model::{said, FileId, ValueFlowFact};
use std::rc::Rc;

/// The rows of a `Map<string, Set<string>>`.
fn sets(rows: Vec<(Text, Text)>) -> NumberMap<Text, NameSet> {
    let mut sets = NumberMap::default();
    for (key, names) in Groups::new(rows).by_key() {
        sets.insert(key, names.into_iter().collect());
    }
    sets
}

impl<'r> Cx<'r, '_> {
    /// Every class name that an object may also be on which a method of the class runs: the class, the classes below it, and all
    /// that stands above any of those. A supertype that the project does not have counts by its name.
    // port: src/core/symbol-linker.ts#classFamily@76e21dc5f5f3
    pub(crate) fn class_family(self, name: Text) -> Rc<NameSet> {
        let own = self.last_name(name);
        self.caches.rules.owners.class_families.get_or(own, || {
            let names = self.supertype_names();
            Rc::new(name_closure(&names.up, name_closure(&names.down, [own]).iter().copied()))
        })
    }

    /// The name of the class and of all that is written above it.
    // port: src/core/symbol-linker.ts#ancestorNames@761b53e4b7aa
    pub(crate) fn ancestor_names(self, name: Text) -> Rc<NameSet> {
        let own = self.last_name(name);
        self.caches.rules.owners.ancestor_names.get_or(own, || Rc::new(name_closure(&self.supertype_names().up, [own])))
    }

    pub(crate) fn last_name(self, name: Text) -> Text {
        self.run.texts.keep(last_name_of(self.run.texts.get(name)))
    }

    /// The supertypes that every class of the project writes, by their last names, in both directions.
    // port: src/core/symbol-linker.ts#supertypeNamesOf@0505338cfc22
    pub(crate) fn supertype_names(self) -> &'r SupertypeNames {
        let (run, model) = (self.run, self.run.model());
        self.caches.rules.owners.supertype_names.get_or_init(|| {
            let (mut up, mut down, mut given, mut rebound): (Vec<_>, Vec<_>, Vec<_>, Vec<_>) = Default::default();
            let mut open = NumberSet::default();
            let last = |name| run.texts.keep(last_name_of(run.text(name)));
            for file in run.files() {
                // `Sheet = KitTraining`, `export { KitTraining as Sheet }`: a base that is written `Sheet` is that class.
                for fact in file.module_value_flow.unwrap_or_default().of(model) {
                    let ValueFlowFact::Seed(seed) = fact else { continue };
                    let (seed, to) = (seed.of(model), seed.of(model).to.of(model));
                    if to.member.is_none() {
                        rebound.push((to.name.into(), last(seed.r#fn)));
                    }
                }
                for export in file.exports.of(model) {
                    if let Some(source) = said(export.source_name).filter(|source| *source != export.name) {
                        rebound.push((export.name.into(), source.into()));
                    }
                }
                if file.classes.is_empty() {
                    continue;
                }
                // `from desk import RowMixin as Rows`, then `class Both(Rows)`: the class is `RowMixin`.
                let mut aliases: NumberMap<Text, Text> = NumberMap::default();
                for alias in file.imports.of(model).iter().flat_map(|import| import.aliases(model).unwrap_or_default().rows(model)) {
                    aliases.insert(alias.key.into(), alias.value.into());
                }
                for class in file.classes.of(model) {
                    let own = run.texts.keep(last_name_of(run.texts.get(run.class_name(class))));
                    if class.open_members(model).is_some() {
                        open.insert(own);
                    }
                    given.extend(class.assigned_members(model).unwrap_or_default().of(model).iter().map(|member| (own, Text::from(*member))));
                    let mixins = class.mixins(model).unwrap_or_default().of(model).iter().map(|mixin| mixin.name.into());
                    let of_includer = class.includer_extends(model).unwrap_or_default().of(model).iter().map(|written| Text::from(*written));
                    for written in declared_supertypes(run, class, file).into_iter().chain(mixins).chain(of_includer) {
                        for local in named_in_base(run.texts.get(written)) {
                            let local = run.texts.keep(local);
                            let name = aliases.get(&local).copied().unwrap_or(local);
                            up.push((own, name));
                            down.push((name, own));
                        }
                    }
                }
            }
            SupertypeNames { up: sets(up), down: sets(down), open, given: sets(given), rebound: sets(rebound) }
        })
    }

    /// Whether the classes that an object of the class may be made of write `name` as a base and none of them means the file's own
    /// class of that name: the base is one of a library, or of another module, or one that an import renames. False where none
    /// writes it.
    // port: src/core/symbol-linker.ts#onlyNamesakeBase@bc4e753cd13a
    pub(crate) fn only_namesake_base(self, file: FileId, class: Text, name: Text) -> Res<bool> {
        let Some(bases) = self.namesake_bases(file)? else { return Ok(false) };
        let family = name_closure(&bases.up, name_closure(&bases.down, [class]).iter().copied());
        let written_by = |class: &Text| bases.foreign.get(class).is_some_and(|names| names.contains(name));
        Ok(!family.contains(name) && family.iter().any(written_by))
    }

    /// The bases of the classes of the file. None for the usual file, where no class writes a base that bears the name of another
    /// class of the file and is not that one.
    // port: src/core/symbol-linker.ts#namesakeBases@9160f4215e63
    fn namesake_bases(self, file: FileId) -> Res<Option<&'r NamesakeBases>> {
        let (run, model) = (self.run, self.run.model());
        let bases = self.caches.rules.owners.namesake_bases.of_or_try(run, file, || {
            let (mut up, mut down, mut foreign): (Vec<_>, Vec<_>, Vec<_>) = Default::default();
            for class in run.analysis(file).classes.of(model) {
                let own = run.class_name(class);
                for written in bases_of(class, run) {
                    let Some(name) = run.texts.find(bare_class_name(written)).and_then(Text::said) else { continue };
                    if !self.tables.class_at.has(file, name) {
                        // `extends KitClub` where an import calls another file's or a library's `Club` so.
                        let renamed = self.imported_type_ref(name, file, run.analysis(file).project_id.into())?;
                        if let Some((renamed, _)) = renamed.filter(|(name, at)| *at != Some(file) && self.tables.class_at.has(file, *name)) {
                            foreign.push((own, renamed));
                        }
                        continue;
                    }
                    match self.class_by_path(written, file, Some(own))? {
                        Told::Is(base) if base.file != file => foreign.push((own, name)),
                        Told::Nothing => foreign.push((own, name)),
                        Told::Is(_) | Told::Unsaid => {
                            up.push((own, name));
                            down.push((name, own));
                        }
                    }
                }
            }
            let any = !foreign.is_empty();
            Res::Ok(any.then(|| NamesakeBases { up: sets(up), down: sets(down), foreign: sets(foreign) }))
        })?;
        Ok(bases.as_ref())
    }
}

/// The names that a written supertype ends a path with: `Desk` of `views.Desk`, `Trained` and `Club` of `Trained(Club)`. A base
/// can be computed, so it is every name but those of the type arguments (`Repo[Player]`).
fn named_in_base(written: &str) -> impl Iterator<Item = &str> {
    let named = written.split('[').next().unwrap_or("");
    js_regex!(r"[\p{L}_$][\p{L}\p{N}_$]*(?![\p{L}\p{N}_$]|\s*(?:\.|::))", "gu").match_all(named).map(|name| name.as_str())
}
