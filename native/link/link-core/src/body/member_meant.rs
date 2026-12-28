//! Whose member a call means that writes a class, where the name alone finds the member of another class of that file.

use crate::basics::names::name_closure;
use crate::classes::{Hit, MemberSide};
use crate::context::Told;
use crate::name_set::NameSet;
use crate::tables::{class_key, last_name_of, TypeRef};
use crate::{Cx, Res, SymbolDef};
use link_api::Text;
use model::{ClassInfo, FileId};

impl<'m> Cx<'_, 'm> {
    /// The member that the call means where it writes the class of the file and the leaf alone found `def`, a member of another
    /// class there. `Unsaid` where that one stands: it is of the class, or of none, or the declarations leave open whose it is.
    /// `Nothing` where no class of the family declares one.
    // port: src/core/symbol-linker.ts#memberMeant@7245ea657f4f
    pub(super) fn member_meant(self, file: FileId, class: Text, leaf: Text, def: SymbolDef) -> Res<Told<Hit>> {
        let (texts, tables) = (&self.run.texts, self.tables);
        let name = texts.get(def.name);
        let bare = name.find('(').map_or(def.name, |open| texts.keep(&name[..open]));
        let Some(owner) = self.member_part_of(file, SymbolDef { name: bare, ..def }) else { return Ok(Told::Unsaid) };
        // A value that the module binds under the name (`Kit = washed(Kit)`) may be any class.
        if owner == class || tables.extension_methods.get((file, def.name)).is_some() || self.module_assigns(file, class) {
            return Ok(Told::Unsaid);
        }
        let ancestors = self.ancestor_names(class);
        let own_name = self.last_name(owner);
        let in_family = ancestors.contains(own_name);
        let hits = self.members_of_twins(TypeRef { name: class, file }, leaf)?;
        if hits.iter().any(|hit| (hit.file, hit.symbol) == (file, def.name)) || self.held_as_a_value(TypeRef { name: class, file }, leaf, &ancestors)? {
            return Ok(Told::Unsaid);
        }
        if let [hit] = hits[..] {
            // Of two bases, one that overrides what the other inherits comes before it.
            let owner_of_hit = texts.get(hit.symbol).rsplit_once('.').map_or("", |(owner, _)| owner);
            let above = || texts.find(last_name_of(owner_of_hit)).is_some_and(|name| self.ancestor_names(owner).contains(name));
            if !(in_family && above()) {
                return Ok(Told::Is(hit));
            }
        }
        if !hits.is_empty() || in_family || !self.declares_own_type(file, owner)? {
            return Ok(Told::Unsaid);
        }
        let names = self.supertype_names();
        let may_be_owner = |name: Text| name_closure(&names.rebound, [name]).iter().any(|of| self.ancestor_names(*of).contains(own_name));
        if ancestors.iter().any(|name| names.open.contains_key(name) || tables.class_files.of(*name).is_empty() && may_be_owner(*name)) {
            return Ok(Told::Unsaid);
        }
        // A base that is a call (`extends timed(Training)`) is the class that the function declares.
        Ok(if ancestors.iter().any(|name| self.a_function_makes(file, *name, owner)) { Told::Unsaid } else { Told::Nothing })
    }

    /// The members that the class has under the name, on its instances or else on itself. A class and its companion object bear
    /// one name: each is asked.
    fn members_of_twins(self, class: TypeRef, leaf: Text) -> Res<Vec<Hit>> {
        let (run, TypeRef { name, file }) = (self.run, class);
        let keys: Vec<Text> = if self.twins(file).has(name) {
            let classes = run.analysis(file).classes.of(run.model()).iter();
            classes.filter(|class| run.class_name(class) == name).map(|class| class_key(run, class)).collect()
        } else {
            vec![name]
        };
        let mut hits: Vec<Hit> = Vec::new();
        for key in keys {
            let on_instances = self.instance_member(TypeRef { name: key, file }, leaf, None)?;
            let hit = match on_instances {
                Some(hit) => Some(hit),
                None => self.find_method_in_class(key, file, leaf, None, MemberSide::Class, false)?,
            };
            let Some(hit) = hit else { continue };
            match hits.iter_mut().find(|other| (other.file, other.symbol) == (hit.file, hit.symbol)) {
                Some(other) => *other = hit,
                None => hits.push(hit),
            }
        }
        Ok(hits)
    }

    /// Whether the family of the class holds a value under the name: `plan = KitTraining.plan` in a body, or `Warmup.plan =
    /// KitTraining.plan` below it. A base that is not in the chain of the class is known by its name alone.
    fn held_as_a_value(self, class: TypeRef, leaf: Text, ancestors: &NameSet) -> Res<bool> {
        let (run, model, any) = (self.run, self.run.model(), self.run.texts.find("*"));
        let assigned = |member: Text| member == leaf || Some(member) == any;
        let chain = self.base_chain(class)?;
        let chain: Vec<&ClassInfo> = chain.iter().filter_map(|class| self.class_info(*class)).collect();
        let holds = |class: &&ClassInfo| {
            class.properties.of(model).iter().any(|property| property.name == leaf)
                || class.assigned_members(model).unwrap_or_default().of(model).iter().any(|member| assigned((*member).into()))
        };
        if chain.iter().any(holds) {
            return Ok(true);
        }
        let given = &self.supertype_names().given;
        let is_placed = |name: Text| chain.iter().any(|class| last_name_of(run.texts.get(run.class_name(class))) == run.texts.get(name));
        let given_to = |name: &Text| given.get(name).is_some_and(|given| given.iter().any(|member| assigned(*member)));
        Ok(ancestors.iter().any(|name| given_to(name) && !is_placed(*name)))
    }

    /// Whether a function of the file has this name and a class `made` stands in it.
    fn a_function_makes(self, file: FileId, name: Text, made: Text) -> bool {
        let model = self.run.model();
        self.functions_named(file, name).map(|function| function.of(model)).any(|function| {
            let mut parts = self.class_parts_named(file).of(made).map(|class| class.of(model));
            parts.any(|class| function.line <= class.line && class.end_line <= function.end_line)
        })
    }
}
