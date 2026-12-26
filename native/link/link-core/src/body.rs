use crate::shape::{says, Recorded, HAS_COLONS};
use crate::{Cx, Link, LinkForm, MemberSide, Res, Site, SymbolDef};
use js_regex::js_regex;
use link_api::Text;
use model::{CallInfoKind, Confidence, FunctionInfo, Id, ManifestFactsHas, SymbolLinkRelation, SymbolLinkStrategy};

impl<'r, 'm> Cx<'r, 'm> {
    /// The definition that a call means.
    ///
    /// The tests are those of the TypeScript in its order. The name is `site.name`, the text of the call
    /// until a rule asks again under another one.
    // port: src/core/symbol-linker.ts#resolveCallToDefinitionBody@1c40e0018e15
    pub fn resolve_call_to_definition_body(self, site: Site<'m>) -> Res<Option<Link>> {
        let (model, texts) = (self.run.model(), &self.run.texts);
        let Site { file, call, name, reference, .. } = site;
        never!(call.entry(model).is_some(), 13958);
        never!(call.passed(model).is_some(), 13959);
        never!(call.read.is_some(), 13960);
        never!(call.with_subjects(model).is_some() && !reference, 13961);
        let shape = self.shape(name);
        if !reference {
            self.dispatch_map_call(site, shape)?;
            if self.record_call(site, shape)? == Recorded::NoLink {
                return Ok(None);
            }
        }
        never!(call.map_member(model).is_some(), 13975);
        never!(call.may_be_element(model).is_some(), 13981);
        never!(call.syntax(model).is_some(), 13988);

        let analysis = self.run.analysis(file);
        let facts = self.run.facts_for(analysis.language);
        let is_qualified = shape.parts > 1;
        let of_two = shape.parts == 2;
        let (internal, cross_file) = (call.kind == CallInfoKind::Internal, call.kind == CallInfoKind::CrossFile);
        // What binds a name at this call: not an import that another function of the file holds.
        let imports_here = self.imports_at_line(file, Some(call.line))?;
        if is_qualified && !reference {
            never!(self.is_associated_type_path(site)?, 14003);
            self.capitalized_module_call(site)?;
        }
        // In a language whose members are named through a receiver, a bare name is a function and never a member.
        let bare_is_function = !is_qualified && !reference && facts.is_some_and(|facts| facts.explicit_self_members == Some(true));
        never!(call.own_export(model).is_some(), 14040);
        if of_two && !reference {
            self.module_local_call(site, shape)?;
        }
        if !reference && self.names_nothing_declared(call, shape)? {
            return Ok(None);
        }
        if matches!(call.kind, CallInfoKind::ApiCall | CallInfoKind::Database) {
            never!(of_two, 14065);
            never!(is_qualified, 14069);
            return Ok(None);
        }

        // The callee is what the caller was given.
        if !is_qualified && !reference && cross_file {
            if let Some(caller) = self.find_enclosing_callable(site, site.symbol)? {
                if self.param_binds(caller, name) {
                    return Ok(None);
                }
            }
        }
        let bare_name = !is_qualified && !reference;
        let nested = if bare_name && call.bound_outside(model).is_none() { self.nested_definition(site)? } else { None };
        if bare_name && facts.is_some_and(|facts| facts.lexical_call_scope == Some(true)) {
            let caller = self.callable_holding(site)?;
            self.local_class_definition(site)?;
            if let Some((nested, caller)) = nested.zip(caller) {
                let (inner, caller) = (nested.function.of(model), caller.of(model));
                if caller.line < inner.line && inner.end_line <= caller.end_line {
                    return self.nested_link(site, nested.function).map(Some);
                }
            }
            never!(internal && caller.is_some_and(|caller| self.param_binds(caller, name)), 14102);
        }
        if let Some(nested) = nested {
            let link = self.nested_link(site, nested.function)?;
            return Ok(Some(Link { declared: nested.stated, ..link }));
        }
        if call.bound_locally(model).is_some() && bare_name {
            return Ok(None);
        }
        if !reference {
            self.bare_nested_construction(site, shape)?;
        }
        let imported_from = call.target.filter(|target| says(Some(*target)));
        let bound_elsewhere = || imported_from.is_some_and(|target| self.run.imports_of(file).iter().any(|i| i.source == target && i.in_scope.is_none()));
        if bare_name && cross_file && !bound_elsewhere() {
            self.in_scope_member(site, name)?;
        }

        let mut target_file = file;
        if let Some(target) = imported_from.filter(|_| cross_file) {
            never!(is_qualified, 14130);
            let target = Text::from(target);
            self.foreign_import_member(file, target)?;
            let own_resolver = facts.is_some_and(|facts| facts.has.get(model, ManifestFactsHas::ResolveImport).is_some());
            let found = if own_resolver {
                let member = if call.module_member.is_some() { call.member.map(Text::from) } else { Some(name) };
                self.resolve_import(file, target, member)?
            } else {
                self.import_path(target, file)?
            };
            self.imported_namespaced_function(file, target, found)?;
            let Some(found) = found else { outside!(14188) };
            target_file = found;
        } else {
            never!(!internal, 14203);
        }

        // Every file that is analyzed has symbols, so the look for a file without any is not made.
        let symbols = &self.tables.symbols;
        let renamed = |import: &model::ImportInfo| self.own_value(import.aliases(model), name).filter(|own| *own != Text::EMPTY);
        let exported = if !is_qualified && cross_file { imports_here.iter().find_map(renamed).or(call.member.map(Text::from)) } else { None };
        let asked = exported.unwrap_or(name);
        let imported = target_file != file && call.member.is_none();
        let mut def: Option<&SymbolDef> = if is_qualified {
            // So `receiverRebound` is no part of any test below.
            never!(call.receiver_rebound(model).is_some(), 14226);
            symbols.get(target_file, name)
        } else if imported {
            self.member_symbol_in(target_file, asked, true)?
        } else {
            self.symbol_in(target_file, asked)?
        };
        let mut renamed_there = false;
        if imported && !is_qualified {
            let as_exported = self.exported_symbol(target_file, asked, def)?;
            (def, renamed_there) = (as_exported.def, as_exported.renamed);
        }
        // `Garage.open` where the class has a member of the instance and one of the class object under the name.
        if let (Some(_), true, Some(head), Some(tail)) = (def, of_two && target_file == file, shape.head, shape.tail) {
            if self.tables.class_at.has(file, head) {
                def = crate::class_level_key(self.run, head, tail).and_then(|key| symbols.get(file, key)).or(def);
            }
        }
        if let (false, Some(member), Some(via)) = (is_qualified, call.member, call.via(model).filter(|via| says(Some(*via)))) {
            if cross_file && target_file != file {
                self.factory_member_def(target_file, via.into(), exported.unwrap_or(member.into()))?;
            }
        }
        if let Some(target) = imported_from.filter(|_| bare_name && cross_file && call.module_member.is_none()) {
            never!(self.imported_item_name_in(file, target.into(), asked, target_file)?.is_some_and(|item| item != Text::EMPTY), 14246);
        }
        if let Some(def) = def {
            never!(bare_is_function && texts.get(def.name).contains('.'), 14249);
            never!(is_qualified && self.written_from_top(site)?, 14251);
            let counted = call.arg_kinds(model).is_some_and(|kinds| !kinds.is_empty());
            never!(bare_name && counted && self.direct_call_misfit(site, target_file, def)?, 14253);
            never!(is_qualified && target_file == file && of_two && facts.is_some_and(|facts| facts.bare_member_receivers == Some(true)), 14255);
        }
        never!(of_two && call.receiver_type.is_some_and(|receiver| self.run.text(receiver).contains('.')), 14260);
        if of_two && target_file == file && shape.is & HAS_COLONS == 0 {
            // A head that the run has no text of is no class that a table knows.
            let twin = |head| self.twins(file).function_twin(self.run, call.line, head, false).is_some();
            if let Some(head) = shape.head.filter(|head| def.is_some() || twin(*head)) {
                self.lexical_twin_key(site, head, file, head)?;
            }
        }
        if bare_name && target_file == file && def.is_some_and(|def| def.name == name) && self.tables.class_at.has(file, name) {
            self.lexical_twin_key(site, name, file, name)?;
        }
        if def.is_some() && is_qualified && target_file == file {
            never!(self.functions_named(file, name).len() > 1, 14296);
        }
        if call.module_member.is_some() {
            def = def.filter(|def| self.member_class_of(target_file, def).is_none());
            if def.is_none() {
                return Ok(None);
            }
        }

        let several_here = bare_name && symbols.several_declared(target_file, name);
        if def.is_none() && !renamed_there && !is_qualified && !bare_is_function {
            def = self.symbol_in(target_file, name)?;
            let hide_receivers = || facts.is_some_and(|facts| facts.bare_calls_hide_receivers == Some(true));
            if def.is_none() && several_here && internal && target_file == file && hide_receivers() {
                let caller = self.find_enclosing_callable(site, site.symbol)?;
                let suite = caller.and_then(|caller| caller.of(model).test_case).map_or(&[][..], |case| case.of(model).path.of(model));
                never!(analysis.classes.of(model).iter().any(|class| suite.contains(&class.name)), 14323);
            }
        }
        if def.is_some() && !is_qualified && target_file == file {
            never!(self.only_nested_in(file, name)?, 14329);
        }

        // `Some("")` is an answer: the caller stands in no class. It does not count where the class is tested by itself.
        let owner_class = if bare_name && !bare_is_function && internal && target_file == file { self.caller_class(site)? } else { None };
        let in_class = owner_class.filter(|owner| *owner != Text::EMPTY);
        if let Some(owner) = in_class {
            let twins = || analysis.classes.of(model).iter().filter(|class| Text::from(class.name) == owner);
            if twins().nth(1).is_some() && !twins().all(|class| class.partial(model).is_some()) {
                never!(twins().any(|class| class.line <= call.line && call.line <= class.end_line), 14373);
            }
        }
        if let Some(owner) = owner_class {
            let beside = def.filter(|def| in_class.is_some() && self.member_class_of(file, def).is_none());
            let hides = facts.is_some_and(|facts| facts.bare_members_hide_functions == Some(true));
            never!(beside.is_some() && hides && call.global_scope(model).is_none() && !says(call.namespace_qualified(model)), 14381);
            let may_be_own = match def {
                Some(def) => beside.is_some_and(|def| self.member_of_twin(file, def)) || self.member_class_of(file, def).is_some(),
                None => true,
            };
            if may_be_own {
                if let Some(hit) = self.find_method_in_class(owner, file, name, file, self.caller_side(site)?, false)? {
                    never!(hit.file != file || !self.is_under(hit.symbol, owner), 14401);
                    if def.is_none_or(|def| def.name != hit.symbol || def.line != hit.line) {
                        def = self.symbol_in(file, hit.symbol)?;
                    }
                }
            }
        }
        never!(def.is_none() && in_class.is_some(), 14411);
        never!(def.is_none() && several_here, 14422);
        if def.is_none_or(SymbolDef::reexport) && internal && !is_qualified {
            never!(self.aliased_definition(target_file, name)?.is_some(), 14432);
        }

        if let Some(target) = imported_from.filter(|_| cross_file && shape.parts <= 2) {
            never!(imports_here.iter().any(|i| i.source == target && self.default_binding(i, name)), 14454);
            if def.is_none_or(SymbolDef::reexport) {
                if let Some(forwarded) = self.forwarded_definition(target_file, asked)? {
                    never!(self.tables.class_at.get(forwarded.file, forwarded.def.name).is_some(), 14473);
                    (target_file, def) = (forwarded.file, Some(forwarded.def));
                }
            }
        }

        if def.is_none() && of_two && internal && target_file == file {
            def = self.self_member(site)?;
        }
        if def.is_none() && internal && texts.get(name) == "super" {
            // The receiver of `super.train()` is no call of its own.
            let called = |of: Id<FunctionInfo>| {
                of.of(model).calls.of(model).iter().any(|c| c.line == call.line && js_regex!(r"^super\s*(?:\([^]*\))?\s*\.").test(self.run.text(c.name)))
            };
            never!(!self.find_enclosing_callable(site, site.symbol)?.is_some_and(called), 14549);
            return Ok(None);
        }
        // Every rule for a name without a definition begins here.
        let Some(def) = def else { outside!(14562) };

        if internal && bare_name && target_file == file && !says(call.via(model)) {
            let made = |export: &model::ExportInfo| Text::from(export.name) == def.name && says(export.factory_of);
            never!(analysis.exports.of(model).iter().any(made), 15627);
        }
        let mut link = Link {
            source_file: file,
            source_symbol: site.symbol,
            source_line: call.line,
            call_name: name,
            target_file,
            target_symbol: def.name,
            target_line: def.line,
            strategy: SymbolLinkStrategy::Direct,
            relation: relation_for_strategy(SymbolLinkStrategy::Direct)?,
            confidence: if cross_file { call.confidence } else { Some(Confidence::Extracted) },
            source_column: None,
            declared: false,
            form: LinkForm::General,
        };
        // A bare name in a class can be a member of a base that the files do not show.
        if link.confidence == Some(Confidence::Extracted) && bare_name && !bare_is_function {
            if let Some(owner) = self.caller_class(site)?.filter(|owner| *owner != Text::EMPTY) {
                let own = target_file == file && (self.is_under(def.name, owner) || self.member_class_of(target_file, def) == Some(owner));
                never!(!own && !self.tables.class_at.has(target_file, def.name) && self.unseen_ancestor(owner, file)?, 15668);
            }
        }
        if def.trait_ambiguous() {
            link.confidence = Some(Confidence::Ambiguous);
        }
        if reference {
            return Ok(Some(link));
        }
        self.construction_link(link, call).map(Some)
    }

    /// `nestedLink`: the link to a function that stands inside another one of the file, before it is known who declares it.
    fn nested_link(self, site: Site<'m>, function: Id<FunctionInfo>) -> Res<Link> {
        let nested = function.of(self.run.model());
        let link = Link {
            source_file: site.file,
            source_symbol: site.symbol,
            source_line: site.call.line,
            call_name: site.name,
            target_file: site.file,
            target_symbol: nested.name.into(),
            target_line: nested.line,
            strategy: SymbolLinkStrategy::Direct,
            relation: relation_for_strategy(SymbolLinkStrategy::Direct)?,
            confidence: Some(Confidence::Extracted),
            source_column: site.call.column,
            declared: false,
            form: LinkForm::Made,
        };
        never!(self.namesake_of_class(site.file, function)?, 14036);
        let link = self.construction_link(link, site.call)?;
        never!(self.run.texts.get(link.target_symbol).contains("@L"), 14037);
        never!(nested.column(self.run.model()).is_some(), 14086);
        Ok(link)
    }

    /// `callerSide`: a caller of the class object reaches the members of the class object.
    fn caller_side(self, site: Site<'m>) -> Res<MemberSide> {
        let caller = self.find_enclosing_callable(site, site.symbol)?;
        let of_class = caller.is_some_and(|caller| caller.of(self.run.model()).class_level(self.run.model()).is_some());
        Ok(if of_class { MemberSide::Class } else { MemberSide::Instance })
    }

    /// The member of the caller's own class that `self.park()` or `this.park()` names.
    fn self_member(self, site: Site<'m>) -> Res<Option<&'r SymbolDef>> {
        let (texts, file) = (&self.run.texts, site.file);
        let Some((head, leaf)) = texts.get(site.name).split_once('.') else { return Ok(None) };
        never!(!matches!(head, "self" | "Self" | "this" | "cls"), 14498);
        never!(self.twins(file).held_twin_around(self.run, site.call.line).is_some(), 14505);
        let caller = texts.get(site.symbol);
        let class = caller.split_once('.').map(|(class, _)| class).filter(|class| !class.is_empty() && !caller.starts_with("route:"));
        let Some(class) = class else { outside!(14505) };
        let class = texts.find(class).filter(|class| self.tables.class_at.has(file, *class));
        let Some(class) = class else { outside!(14507) };
        let hit = self.find_method_in_class(class, file, texts.keep(leaf), file, self.caller_side(site)?, false)?;
        let Some(hit) = hit else { outside!(14513) };
        never!(hit.file != file || !self.is_under(hit.symbol, class), 14509);
        let def = self.definition_of(hit)?;
        never!(def.is_none(), 14527);
        Ok(def)
    }

    /// `symbol.startsWith(`${owner}.`)`.
    fn is_under(self, symbol: Text, owner: Text) -> bool {
        self.run.texts.get(symbol).strip_prefix(self.run.texts.get(owner)).is_some_and(|rest| rest.starts_with('.'))
    }
}

/// `calls` for the only way a definition is found so far.
// port: src/types/analysis.ts#relationForStrategy@835e36e14be7
fn relation_for_strategy(strategy: SymbolLinkStrategy) -> Res<SymbolLinkRelation> {
    never!(strategy != SymbolLinkStrategy::Direct, "types/analysis", 5904);
    Ok(SymbolLinkRelation::Calls)
}

#[cfg(test)]
mod tests;
