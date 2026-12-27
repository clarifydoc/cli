use crate::shape::{behind, names_twin, NameShape, Recorded, HAS_COLONS};
use crate::{Cx, Link, LinkForm, MemberSide, Res, Site, SymbolDef};
use js_regex::js_regex;
use link_api::Text;
use model::{said, says, CallInfoKind, Confidence, FileAnalysis, FileId, FunctionInfo, Id, ImportInfo, ManifestFactsHas, Str};
use model::{SymbolLinkRelation, SymbolLinkStrategy};
use std::ops::ControlFlow;

/// A step of the question: it goes on with `T`, or it is answered here. `Break(None)` is "no link".
type Step<T> = ControlFlow<Option<Link>, T>;

/// What a call's name says of itself, read once for all the steps.
struct Asked<'m> {
    shape: NameShape,
    analysis: &'m FileAnalysis,
    /// `Garage.park` and longer.
    is_qualified: bool,
    of_two: bool,
    internal: bool,
    cross_file: bool,
    /// A name without a dot that is called, not read.
    bare_name: bool,
    /// In a language whose members are named through a receiver, a bare name is a function and never a member.
    bare_is_function: bool,
    /// The source of the import that the call goes through.
    imported_from: Option<Str>,
    /// What binds a name at this call: not an import that another function of the file holds.
    imports_here: &'m [ImportInfo],
}

/// The definition as far as it is found: each step takes it from the one before.
#[derive(Clone, Copy)]
struct Found<'r> {
    file: FileId,
    def: Option<&'r SymbolDef>,
    /// The name as the file of the definition has it.
    asked: Text,
    /// That file exports the definition under another name than its own.
    renamed_there: bool,
}

impl<'r, 'm> Cx<'r, 'm> {
    /// The definition that a call means.
    ///
    /// The tests are those of the TypeScript in its order, and so are the steps. The name is `site.name`, the text of the
    /// call until a rule asks again under another one.
    // port: src/core/symbol-linker.ts#resolveCallToDefinitionBody@1c40e0018e15
    pub fn resolve_call_to_definition_body(self, site: Site<'m>) -> Res<Option<Link>> {
        macro_rules! step {
            ($step:expr) => {
                match $step? {
                    ControlFlow::Continue(value) => value,
                    ControlFlow::Break(answer) => return Ok(answer),
                }
            };
        }
        let asked = step!(self.asked(site));
        step!(self.named_forms(site, &asked));
        step!(self.scopes_of_the_caller(site, &asked));
        let target_file = self.target_file(site, &asked)?;
        let found = self.named_in(site, &asked, target_file)?;
        let found = step!(self.which_of_several(site, &asked, found));
        let found = self.under_its_plain_name(site, &asked, found)?;
        let (found, owner_class) = self.member_of_the_callers_class(site, &asked, found)?;
        let found = self.behind_a_re_export(site, &asked, found)?;
        let def = step!(self.through_self_or_super(site, &asked, found));
        self.link_to(site, &asked, (found.file, def), owner_class).map(Some)
    }

    /// The kinds of calls that have rules of their own, and what the name says of itself.
    fn asked(self, site: Site<'m>) -> Res<Step<Asked<'m>>> {
        let model = self.run.model();
        let Site { file, call, name, reference, .. } = site;
        never!(call.entry(model).is_some(), 13958);
        never!(call.passed(model).is_some(), 13959);
        never!(call.read.is_some(), 13960);
        never!(call.with_subjects(model).is_some() && !reference, 13961);
        let shape = self.shape(name);
        if !reference {
            self.dispatch_map_call(site, shape)?;
            if self.record_call(site, shape)? == Recorded::NoLink {
                return Ok(ControlFlow::Break(None));
            }
        }
        never!(call.map_member(model).is_some(), 13975);
        never!(call.may_be_element(model).is_some(), 13981);
        never!(call.syntax(model).is_some(), 13988);

        let analysis = self.run.analysis(file);
        let is_qualified = shape.parts > 1;
        let bare_name = !is_qualified && !reference;
        Ok(ControlFlow::Continue(Asked {
            shape,
            analysis,
            is_qualified,
            of_two: shape.parts == 2,
            internal: call.kind == CallInfoKind::Internal,
            cross_file: call.kind == CallInfoKind::CrossFile,
            bare_name,
            bare_is_function: bare_name && self.run.states(analysis.language, |facts| facts.explicit_self_members),
            imported_from: said(call.target),
            imports_here: self.imports_at_line(file, Some(call.line))?,
        }))
    }

    /// What the form of the name settles: a path of types, a module's member, a name under which nothing is declared.
    fn named_forms(self, site: Site<'m>, asked: &Asked<'m>) -> Res<Step<()>> {
        let (model, Site { call, reference, .. }) = (self.run.model(), site);
        if asked.is_qualified && !reference {
            never!(self.is_associated_type_path(site)?, 14003);
            self.capitalized_module_call(site)?;
        }
        never!(call.own_export(model).is_some(), 14040);
        if asked.of_two && !reference {
            self.module_local_call(site, asked.shape)?;
        }
        if !reference && self.names_nothing_declared(call, asked.shape)? {
            return Ok(ControlFlow::Break(None));
        }
        if matches!(call.kind, CallInfoKind::ApiCall | CallInfoKind::Database) {
            never!(asked.of_two, 14065);
            never!(asked.is_qualified, 14069);
            return Ok(ControlFlow::Break(None));
        }
        Ok(ControlFlow::Continue(()))
    }

    /// What the function around the call binds the name to: a parameter, a function inside it, a local.
    fn scopes_of_the_caller(self, site: Site<'m>, asked: &Asked<'m>) -> Res<Step<()>> {
        let (model, Site { file, call, name, .. }) = (self.run.model(), site);
        let &Asked { internal, cross_file, bare_name, .. } = asked;
        // The callee is what the caller was given.
        if bare_name && cross_file {
            if let Some(caller) = self.find_enclosing_callable(site, site.symbol)? {
                if self.param_binds(caller, name) {
                    return Ok(ControlFlow::Break(None));
                }
            }
        }
        let nested = if bare_name && call.bound_outside(model).is_none() { self.nested_definition(site)? } else { None };
        if bare_name && self.run.states(asked.analysis.language, |facts| facts.lexical_call_scope) {
            let caller = self.callable_holding(site)?;
            self.local_class_definition(site)?;
            if let Some((nested, caller)) = nested.zip(caller) {
                let (inner, caller) = (nested.function.of(model), caller.of(model));
                if caller.line < inner.line && inner.end_line <= caller.end_line {
                    return Ok(ControlFlow::Break(Some(self.nested_link(site, nested.function)?)));
                }
            }
            never!(internal && caller.is_some_and(|caller| self.param_binds(caller, name)), 14102);
        }
        if let Some(nested) = nested {
            let link = self.nested_link(site, nested.function)?;
            return Ok(ControlFlow::Break(Some(Link { declared: nested.stated, ..link })));
        }
        if call.bound_locally(model).is_some() && bare_name {
            return Ok(ControlFlow::Break(None));
        }
        if !site.reference {
            self.bare_nested_construction(site, asked.shape)?;
        }
        let bound_elsewhere = || asked.imported_from.is_some_and(|target| self.run.imports_of(file).iter().any(|i| i.source == target && i.in_scope.is_none()));
        if bare_name && cross_file && !bound_elsewhere() {
            self.in_scope_member(site)?;
        }
        Ok(ControlFlow::Continue(()))
    }

    /// The file that is looked in: the one the import of the call names, else the caller's.
    fn target_file(self, site: Site<'m>, asked: &Asked<'m>) -> Res<FileId> {
        let (model, Site { file, call, name, .. }) = (self.run.model(), site);
        let Some(target) = asked.imported_from.filter(|_| asked.cross_file) else {
            never!(!asked.internal, 14204);
            return Ok(file);
        };
        never!(asked.is_qualified, 14130);
        let target = Text::from(target);
        self.foreign_import_member(file, target)?;
        let own_resolver = self.run.facts_for(asked.analysis.language).is_some_and(|facts| facts.has.get(model, ManifestFactsHas::ResolveImport).is_some());
        let found = if own_resolver {
            let member = if call.module_member.is_some() { call.member.map(Text::from) } else { Some(name) };
            self.resolve_import(file, target, member)?
        } else {
            self.import_path(target, file)?
        };
        self.imported_namespaced_function(target)?;
        let Some(found) = found else { outside!(14188) };
        Ok(found)
    }

    /// What that file defines under the name, or under the one it exports it by.
    fn named_in(self, site: Site<'m>, asked: &Asked<'m>, target_file: FileId) -> Res<Found<'r>> {
        let (model, Site { file, call, name, .. }) = (self.run.model(), site);
        let &Asked { shape, is_qualified, cross_file, .. } = asked;
        // Every file that is analyzed has symbols, so the look for a file without any is not made.
        let symbols = &self.tables.symbols;
        let renamed = |import: &ImportInfo| self.own_value(import.aliases(model), name).filter(|own| *own != Text::EMPTY);
        let exported = if !is_qualified && cross_file { asked.imports_here.iter().find_map(renamed).or(call.member.map(Text::from)) } else { None };
        let asked_name = exported.unwrap_or(name);
        let imported = target_file != file && call.member.is_none();
        let mut def: Option<&SymbolDef> = if is_qualified {
            // So `receiverRebound` is no part of any test below.
            never!(call.receiver_rebound(model).is_some(), 14226);
            symbols.get(target_file, name)
        } else if imported {
            self.member_symbol_in(target_file, asked_name, true)?
        } else {
            self.symbol_in(target_file, asked_name)?
        };
        let mut renamed_there = false;
        if imported && !is_qualified {
            let as_exported = self.exported_symbol(target_file, asked_name, def)?;
            (def, renamed_there) = (as_exported.def, as_exported.renamed);
        }
        // `Garage.open` where the class has a member of the instance and one of the class object under the name.
        if let (Some(_), true, Some(head), Some(tail)) = (def, asked.of_two && target_file == file, shape.head, shape.tail) {
            if self.tables.class_at.has(file, head) {
                def = self.class_level_key(head, tail).and_then(|key| symbols.get(file, key)).or(def);
            }
        }
        if let (false, Some(member), Some(via)) = (is_qualified, call.member, said(call.via(model))) {
            if cross_file && target_file != file {
                self.factory_member_def(target_file, via.into(), exported.unwrap_or(member.into()))?;
            }
        }
        if let Some(target) = asked.imported_from.filter(|_| asked.bare_name && cross_file && call.module_member.is_none()) {
            never!(self.imported_item_name_in(file, target.into(), asked_name, target_file)?.is_some_and(|item| item != Text::EMPTY), 14246);
        }
        Ok(Found { file: target_file, def, asked: asked_name, renamed_there })
    }

    /// Whether the call can mean the definition, and which one where the file declares several of the name.
    fn which_of_several(self, site: Site<'m>, asked: &Asked<'m>, found: Found<'r>) -> Res<Step<Found<'r>>> {
        let (model, texts, Site { file, call, name, .. }) = (self.run.model(), &self.run.texts, site);
        let &Asked { shape, analysis, is_qualified, of_two, bare_name, .. } = asked;
        let Found { file: target_file, def, .. } = found;
        if let Some(def) = def {
            never!(asked.bare_is_function && texts.get(def.name).contains('.'), 14249);
            never!(is_qualified && self.written_from_top(site)?, 14251);
            let counted = call.arg_kinds(model).is_some_and(|kinds| !kinds.is_empty());
            never!(bare_name && counted && self.direct_call_misfit(site, def)?, 14253);
            never!(is_qualified && target_file == file && of_two && self.run.states(analysis.language, |facts| facts.bare_member_receivers), 14255);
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
            let def = def.filter(|def| self.member_class_of(target_file, def).is_none());
            return Ok(if def.is_none() { ControlFlow::Break(None) } else { ControlFlow::Continue(Found { def, ..found }) });
        }
        Ok(ControlFlow::Continue(found))
    }

    /// The name as it is written, where the one the import states for it is not defined there.
    fn under_its_plain_name(self, site: Site<'m>, asked: &Asked<'m>, mut found: Found<'r>) -> Res<Found<'r>> {
        let (model, Site { file, name, .. }) = (self.run.model(), site);
        let &Asked { analysis, is_qualified, .. } = asked;
        if found.def.is_none() && !found.renamed_there && !is_qualified && !asked.bare_is_function {
            found.def = self.symbol_in(found.file, name)?;
            let hide_receivers = || self.run.states(analysis.language, |facts| facts.bare_calls_hide_receivers);
            if found.def.is_none() && self.several_there(name, asked, found) && asked.internal && found.file == file && hide_receivers() {
                let caller = self.find_enclosing_callable(site, site.symbol)?;
                let suite = caller.and_then(|caller| caller.of(model).test_case).map(|case| case.of(model).path).unwrap_or_default().of(model);
                never!(analysis.classes.of(model).iter().any(|class| suite.iter().any(|name| *name == self.run.class_name(class))), 14323);
            }
        }
        if found.def.is_some() && !is_qualified && found.file == file {
            never!(self.only_nested_in(file, name)?, 14329);
        }
        Ok(found)
    }

    /// `severalHere`: whether several declare the name of a bare call there, so that none is the definition.
    fn several_there(self, name: Text, asked: &Asked, found: Found) -> bool {
        asked.bare_name && self.tables.symbols.several_declared(found.file, name)
    }

    /// A member that a bare name reaches because the caller stands in its class, and that class: `Some(Text::EMPTY)` is an
    /// answer, the caller stands in none. `None` where the class was not asked for.
    fn member_of_the_callers_class(self, site: Site<'m>, asked: &Asked<'m>, mut found: Found<'r>) -> Res<(Found<'r>, Option<Text>)> {
        let (model, Site { file, call, name, .. }) = (self.run.model(), site);
        let &Asked { analysis, internal, .. } = asked;
        let owner_class = if asked.bare_name && !asked.bare_is_function && internal && found.file == file { self.caller_class(site)? } else { None };
        // The empty name does not count where the class is tested by itself.
        let in_class = owner_class.filter(|owner| *owner != Text::EMPTY);
        if let Some(owner) = in_class {
            let twins = || analysis.classes.of(model).iter().filter(|class| self.run.class_name(class) == owner);
            if twins().nth(1).is_some() && !twins().all(|class| class.partial(model).is_some()) {
                never!(twins().any(|class| class.line <= call.line && call.line <= class.end_line), 14373);
            }
        }
        if let Some(owner) = owner_class {
            let def = found.def;
            let is_member = def.is_some_and(|def| self.member_class_of(file, def).is_some());
            let beside = def.filter(|_| in_class.is_some() && !is_member);
            let hides = self.run.states(analysis.language, |facts| facts.bare_members_hide_functions);
            never!(beside.is_some() && hides && call.global_scope(model).is_none() && !says(call.namespace_qualified(model)), 14381);
            if def.is_none() || is_member || beside.is_some_and(|def| self.member_of_twin(file, def)) {
                if let Some(hit) = self.find_method_in_class(owner, file, name, file, self.caller_side(site)?, false)? {
                    never!(hit.file != file || !self.is_under(hit.symbol, owner), 14401);
                    if def.is_none_or(|def| def.name != hit.symbol || def.line != hit.line) {
                        found.def = self.symbol_in(file, hit.symbol)?;
                    }
                }
            }
        }
        never!(found.def.is_none() && in_class.is_some(), 14411);
        never!(found.def.is_none() && self.several_there(name, asked, found), 14422);
        if found.def.is_none_or(SymbolDef::reexport) && internal && !asked.is_qualified {
            never!(self.aliased_definition(found.file, name)?.is_some(), 14432);
        }
        Ok((found, owner_class))
    }

    /// The definition that the file of the import only hands on.
    fn behind_a_re_export(self, site: Site<'m>, asked: &Asked<'m>, mut found: Found<'r>) -> Res<Found<'r>> {
        let Some(target) = asked.imported_from.filter(|_| asked.cross_file && asked.shape.parts <= 2) else { return Ok(found) };
        never!(asked.imports_here.iter().any(|i| i.source == target && self.default_binding(i, site.name)), 14454);
        if found.def.is_none_or(SymbolDef::reexport) {
            if let Some(forwarded) = self.forwarded_definition(found.file, found.asked)? {
                never!(self.tables.class_at.get(forwarded.file, forwarded.def.name).is_some(), 14473);
                (found.file, found.def) = (forwarded.file, Some(forwarded.def));
            }
        }
        Ok(found)
    }

    /// The definition, looked for once more as a member of the caller's own class. Every rule for a name without one begins
    /// behind it.
    fn through_self_or_super(self, site: Site<'m>, asked: &Asked<'m>, found: Found<'r>) -> Res<Step<&'r SymbolDef>> {
        let (model, Site { file, call, name, .. }) = (self.run.model(), site);
        let mut def = found.def;
        if def.is_none() && asked.of_two && asked.internal && found.file == file {
            def = self.self_member(site)?;
        }
        if def.is_none() && asked.internal && self.run.texts.get(name) == "super" {
            // The receiver of `super.train()` is no call of its own.
            let called = |of: Id<FunctionInfo>| {
                of.of(model).calls.of(model).iter().any(|c| c.line == call.line && js_regex!(r"^super\s*(?:\([^]*\))?\s*\.").test(self.run.text(c.name)))
            };
            never!(!self.find_enclosing_callable(site, site.symbol)?.is_some_and(called), 14549);
            return Ok(ControlFlow::Break(None));
        }
        let Some(def) = def else { outside!(14562) };
        Ok(ControlFlow::Continue(def))
    }

    /// The link to the definition, and how sure it is.
    fn link_to(self, site: Site<'m>, asked: &Asked<'m>, target: (FileId, &SymbolDef), owner_class: Option<Text>) -> Res<Link> {
        let (model, Site { file, call, name, .. }, (target_file, def)) = (self.run.model(), site, target);
        let &Asked { internal, bare_name, .. } = asked;
        if internal && bare_name && target_file == file && !says(call.via(model)) {
            let made = |export: &model::ExportInfo| export.name == def.name && says(export.factory_of);
            never!(asked.analysis.exports.of(model).iter().any(made), 15627);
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
            confidence: if asked.cross_file { call.confidence } else { Some(Confidence::Extracted) },
            source_column: None,
            declared: false,
            form: LinkForm::General,
        };
        // A bare name in a class can be a member of a base that the files do not show.
        if link.confidence == Some(Confidence::Extracted) && bare_name && !asked.bare_is_function {
            let owner = if owner_class.is_some() { owner_class } else { self.caller_class(site)? };
            if let Some(owner) = owner.filter(|owner| *owner != Text::EMPTY) {
                let own = target_file == file && (self.is_under(def.name, owner) || self.member_class_of(target_file, def) == Some(owner));
                never!(!own && !self.tables.class_at.has(target_file, def.name) && self.unseen_ancestor(owner, file)?, 15668);
            }
        }
        if def.trait_ambiguous() {
            link.confidence = Some(Confidence::Ambiguous);
        }
        if site.reference {
            return Ok(link);
        }
        self.construction_link(link, call)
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
        never!(names_twin(self.run.texts.get(link.target_symbol)), 14037);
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
        behind(self.run.texts.get(symbol), self.run.texts.get(owner)).is_some()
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
