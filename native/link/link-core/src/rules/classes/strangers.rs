//! Members of a file that are found by their bare name for a call on the caller's own instance, although that instance cannot
//! have them.

use crate::tables::{classes_open_at, last_name_of};
use crate::{Cx, Res, SymbolDef};
use link_api::Text;
use model::{said, trim, ClassInfo, FileId};

impl Cx<'_, '_> {
    /// Whether the definition is a member of a class that is neither the caller's, or one around the call, nor in the family of
    /// either. Asked only where the facts of a class hold every base, and never of a family with a class that answers more
    /// than they say.
    // port: src/core/symbol-linker.ts#unrelatedMember@285406ec405b
    pub(crate) fn unrelated_member(self, file: FileId, class: Text, line: u32, def: SymbolDef) -> Res<bool> {
        let (run, model) = (self.run, self.run.model());
        let analysis = run.analysis(file);
        if !run.states(analysis.language, |facts| facts.bases_stated_on_class) {
            return Ok(false);
        }
        let Some(owner) = self.member_class_of(file, &def) else { return Ok(false) };
        if class == Text::EMPTY || !self.tables.class_at.has(file, class) {
            return Ok(false);
        }
        let target = run.texts.keep(last_name_of(run.texts.get(owner)));
        let classes = analysis.classes.of(model);
        let around = classes_open_at(model, classes, line, false).into_iter().map(|open| run.class_name(&classes[open as usize]));
        for class in [class].into_iter().chain(around) {
            if self.only_namesake_base(file, class, target)? {
                continue;
            }
            let family = self.class_family(class);
            if family.contains(target) || family.iter().any(|name| self.supertype_names().open.contains_key(name)) {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// `unrelated_member` for a language whose types get their members from blocks apart from the declaration: whether the
    /// definition, found for a call on `head` in a block of `class`, belongs to a type that is neither the caller's nor one
    /// that its value forwards to. Asked only between two types that the project declares. A block of an alias, of a renamed
    /// import or of a library's wrapper may be another type's own. An interface may give its member to every type. And a
    /// function of no type may stand in a block that a macro writes for this one.
    // port: src/core/symbol-linker.ts#otherTypesMember@410a4cb55d9d
    pub(crate) fn other_types_member(self, file: FileId, head: &str, class: Text, line: u32, def: SymbolDef) -> Res<bool> {
        let (run, model, texts) = (self.run, self.run.model(), &self.run.texts);
        let language = run.language_of(file);
        let Some(blocks) = run.facts_for(language).and_then(|facts| facts.member_blocks).map(|blocks| blocks.of(model)) else { return Ok(false) };
        let of_type = run.text(blocks.self_type) == head;
        if !of_type && run.text(blocks.self_) != head {
            return Ok(false);
        }
        // `Self::Goal(…)` is the enum's own variant, never the type `Goal` beside it.
        if of_type && self.tables.class_at.get(file, def.name).is_some_and(|class| class.of(model).line == def.line) {
            return Ok(true);
        }
        if class == Text::EMPTY {
            return Ok(false);
        }
        // `Club.fmt(fmt.Display)`: the interface in the name is no part of the member's path.
        let plain = texts.get(def.name).split('(').next().unwrap_or("");
        let Some(owner) = self.member_part_of(file, SymbolDef { name: texts.keep(plain), ..def }) else { return Ok(false) };
        if owner == class || !self.declares_own_type(file, class)? || !self.declares_own_type(file, owner)? {
            return Ok(false);
        }
        let members = || self.class_parts_named(file).of(owner).flat_map(|part| part.of(model).methods.of(model));
        // The call stands in a block of `owner` itself, written inside a function of the caller.
        if members().any(|member| line >= member.line && line <= member.end_line) {
            return Ok(false);
        }
        if of_type {
            return Ok(true);
        }
        let files = self.tables.class_files.of(class).iter().copied().filter(|file| run.language_of(*file) == language);
        let parts: Vec<&ClassInfo> = files.flat_map(|file| self.class_parts_named(file).of(class).map(|part| part.of(model))).collect();
        if !parts.iter().any(|part| part.open_members(model).is_some()) {
            return Ok(true);
        }
        // A value that forwards to another type still answers an interface that it implements itself
        // (`#[derive(Clone)] struct Car(Engine)`).
        let from = members().find(|member| member.line == def.line).and_then(|member| said(member.trait_impl(model)));
        let implements = |from: &str| parts.iter().flat_map(|part| part.implements.of(model)).any(|own| interface_leaf(run.text(*own)) == interface_leaf(from));
        Ok(from.is_some_and(|from| implements(run.text(from))))
    }
}

/// `std::convert::From<Club>` → `From`.
// port: src/core/symbol-linker.ts#interfaceLeaf@1ec434955eae
pub(super) fn interface_leaf(written: &str) -> &str {
    last_name_of(trim(written.split('<').next().unwrap_or("")))
}
