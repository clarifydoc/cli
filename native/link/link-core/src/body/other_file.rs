//! A member of what another file defines: the class that an import names, one it inherits (strategies 3 and 3a). It can find
//! the definition and leave the link to the end.

use super::{Asked, Found, Step};
use crate::classes::Hit;
use crate::context::Told;
use crate::{Cx, Link, MemberSide, Res, Site, SymbolDef};
use js_regex::js_regex;
use link_api::Text;
use model::{Confidence, ExportInfoKind, FileId, ImportInfo, SymbolLinkStrategy};
use std::ops::ControlFlow;

impl<'m> Cx<'_, 'm> {
    /// `prisma.user.findMany`, where `prisma` is imported: what the file of the import defines under an end of the name, else
    /// what the class that the head stands for inherits.
    pub(super) fn in_the_other_file(self, site: Site<'m>, asked: &Asked<'m>, found: Found) -> Res<Step<Found>> {
        if !asked.cross_file || !asked.is_qualified {
            return Ok(ControlFlow::Continue(found));
        }
        let (texts, symbols) = (&self.run.texts, &self.tables.symbols);
        let parts = self.dotted_parts(site.name);
        let (head, leaf, file) = (parts[0], parts[parts.len() - 1], found.file);
        let imports = &asked.imports_here;
        // The file was found from the name of the head and not from a binding of the file: a member that the leaf alone finds
        // is evidenced by the first part, while the method is called on the last.
        let binds_head = || imports.iter().any(|import| self.run.specifiers(import).has(head) || self.default_binding(import, head));
        let head_guessed = parts.len() > 2 && !binds_head();
        let written = || self.class_written(site, asked, &found, &parts);
        let mut lacked = found.lacked;
        let mut suffix = texts.get(site.name);
        for behind in 1..parts.len() {
            suffix = suffix.split_once('.').map_or("", |(_, rest)| rest);
            let is_last = behind == parts.len() - 1;
            let by_suffix = texts.find(suffix).and_then(|suffix| symbols.get(file, suffix));
            let Some(def) = by_suffix.or_else(|| symbols.get(file, leaf)) else {
                // Two classes of the file declare the leaf: the path that is written names the one it is of.
                never!(is_last && parts.len() > 2 && symbols.several_declared(file, leaf), 14781);
                continue;
            };
            let is_member = texts.get(def.name).contains('.');
            if asked.of_two && !is_member {
                self.head_is_no_function(asked, file, head)?;
            }
            // The path that is written may end with a class that owns the member, where the bare name is that of another.
            never!(by_suffix.is_none() && parts.len() > 2 && !head_guessed, 14756);
            // Found by the leaf alone: another class overrides what the written one inherits, or has what that one lacks.
            if by_suffix.is_none() || is_last {
                if let Some(written) = written()? {
                    match self.member_meant(file, written, *def)? {
                        Told::Is(meant) => return Ok(ControlFlow::Break(Some(self.inherited_link(site, meant, written, file)?))),
                        Told::Nothing if !site.head_is_subject => {
                            lacked = Some(*def);
                            break;
                        }
                        _ => {}
                    }
                }
            }
            if is_member && (head_guessed && (by_suffix.is_none() || is_last) || self.receiver_type_refuses(site, leaf, (file, def.name))?) {
                break;
            }
            // `chain.begin()` on the module itself, which gives another value under the name than the `begin` it keeps.
            if asked.of_two && self.exported_by_module(imports, head, (file, leaf), def)?.is_none() {
                return Ok(ControlFlow::Break(None));
            }
            // A name that the file only imports and passes on: its definition.
            let passed_on = if def.reexport() && def.name == leaf { self.forwarded_definition(file, leaf)? } else { None };
            let (file_of, def) = match passed_on.filter(|passed_on| !passed_on.namespace) {
                Some(passed_on) => (passed_on.file, Some(passed_on.def)),
                None => (file, Some(*def)),
            };
            if is_member {
                self.names_no_twin(file, &parts)?;
            }
            return Ok(ControlFlow::Continue(Found { file: file_of, def, strategy: SymbolLinkStrategy::DeepQualified, ..found }));
        }
        // `MonitorsAPI.update(id)`, where the class of the other file has the member from its base.
        let class = if asked.of_two { self.instance_class(site, asked, &found, head)? } else { written()? };
        if let Some(class) = class.and_then(Text::said) {
            if let Some(inherited) = self.find_method_in_class(class, file, leaf, None, MemberSide::Instance, false)? {
                return Ok(ControlFlow::Break(Some(self.inherited_link(site, inherited, class, file)?)));
            }
        }
        Ok(ControlFlow::Continue(Found { lacked, ..found }))
    }

    /// The class of the other file that the call writes before the member. None for a receiver that is bound again on the way,
    /// and for a head that stands for the module itself.
    fn class_written(self, site: Site<'m>, asked: &Asked<'m>, found: &Found, parts: &[Text]) -> Res<Option<Text>> {
        if site.call.receiver_rebound(self.run.model()).is_some() {
            return Ok(None);
        }
        let written = if parts.len() > 2 {
            self.class_written_before_member(&asked.imports_here, found.file, parts)?
        } else if self.binds_whole_module(&asked.imports_here, parts[0], found.file) {
            None
        } else {
            self.instance_class(site, asked, found, parts[0])?
        };
        Ok(written.and_then(Text::said))
    }

    /// The class of the other file that the head names: the class itself, or the one that the default export is an instance of
    /// (`export default new Agents()`). A name that is no class there is answered where the import does not take the default.
    fn instance_class(self, site: Site<'m>, asked: &Asked<'m>, found: &Found, head: Text) -> Res<Option<Text>> {
        let (run, model, file) = (self.run, self.run.model(), found.file);
        let has_class = |name: Text| self.tables.class_at.has(file, name);
        let bound = match found.bound_name {
            Some(name) => name,
            None => {
                let from = |import: &&ImportInfo| site.target.is_some_and(|target| import.source == target) && run.specifiers(import).has(head);
                let import = asked.imports_here.iter().find(from);
                let imported = import.and_then(|import| self.own_value(import.aliases(model), head)).unwrap_or(head);
                self.exported_class_name(file, imported)?
            }
        };
        if has_class(bound) {
            return Ok(Some(bound));
        }
        if !found.bound_default && !asked.imports_here.iter().any(|import| self.default_binding(import, head)) {
            return Ok(None);
        }
        let default = run.analysis(file).exports.of(model).iter().find(|export| export.kind == ExportInfoKind::Default);
        Ok(default.and_then(|export| export.instance_of).map(Text::from).filter(|class| has_class(*class)))
    }

    /// The link to a member of the class, its own or one that it inherits, which the link says.
    pub(super) fn inherited_link(self, site: Site<'m>, member: Hit, class: Text, file: FileId) -> Res<Link> {
        let confidence = if site.confidence == Some(Confidence::Ambiguous) { Confidence::Ambiguous } else { Confidence::Inferred };
        let own = self.is_under(member.symbol, class);
        let strategy = if own { SymbolLinkStrategy::ClassName } else { SymbolLinkStrategy::Inheritance };
        let link = self.make_link(site, (member.file, member.symbol, member.line), confidence, strategy)?;
        Ok(if own { link } else { Link { via_type: Some(class), via_type_file: Some(file), ..link } })
    }

    /// The member that the call means where it writes the class of the file and the leaf alone found `def`, a member of another
    /// class there. `Unsaid` where that one stands: it is of the class, or of none, or the declarations leave open whose it is.
    /// `Nothing` where no class of the family declares one.
    // port: src/core/symbol-linker.ts#memberMeant@7245ea657f4f
    pub(super) fn member_meant(self, file: FileId, class: Text, def: SymbolDef) -> Res<Told<Hit>> {
        let texts = &self.run.texts;
        let name = texts.get(def.name);
        let bare = name.find('(').map_or(def.name, |open| texts.keep(&name[..open]));
        let Some(owner) = self.member_part_of(file, SymbolDef { name: bare, ..def }) else { return Ok(Told::Unsaid) };
        if owner == class || self.tables.extension_methods.get((file, def.name)).is_some() || self.module_assigns(file, class) {
            return Ok(Told::Unsaid);
        }
        outside!(15717)
    }

    /// An import of a package can bind one of its functions where a module of the same name stands in it: what else that module
    /// has is no attribute of the function. No language of so far has modules that are members of their package.
    fn head_is_no_function(self, asked: &Asked<'m>, file: FileId, head: Text) -> Res<()> {
        let model = self.run.model();
        let Some(import) = asked.imports_here.iter().find(|import| self.run.specifiers(import).has(head)) else { return Ok(()) };
        let name = self.own_value(import.aliases(model), head).unwrap_or(head);
        let bound = self.tables.symbols.get(file, name);
        if bound.is_some_and(|bound| self.function_at(file, *bound).is_some()) {
            self.member_module_stems(asked.analysis.language)?;
        }
        Ok(())
    }

    /// The file declares no two classes of the name that is written before the member, so the path has none to tell apart.
    fn names_no_twin(self, file: FileId, parts: &[Text]) -> Res<()> {
        let written = &parts[..parts.len() - 1];
        let is_path = || written.iter().all(|part| js_regex!(r"^\w+$").test(self.run.texts.get(*part)));
        let twins = self.twins(file).names.as_ref();
        never!(twins.is_some_and(|twins| twins.contains(written[written.len() - 1])) && is_path(), 14798);
        Ok(())
    }
}
