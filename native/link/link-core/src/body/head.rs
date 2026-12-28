//! From the kind of the call to the definition in the file it leads to, up to `super(…)`. Whose member a bare name is, what a
//! local is bound to, and which of several definitions the call means are all settled here.

use super::own_class::is_super;
use super::{Asked, Step};
use crate::classes::{plain_symbol, Hit};
use crate::scopes::Nested;
use crate::{Cx, Dropped, Link, LinkForm, Res, Site, Told};
use link_api::Text;
use model::{CallInfoKind, CallInfoOwnExport, ClassInfo, Confidence, FileId, FunctionInfo, Id, List, Str, SymbolLinkRelation, SymbolLinkStrategy};
use std::cell::OnceCell;
use std::ops::ControlFlow;

impl<'r, 'm> Cx<'r, 'm> {
    /// The kinds of calls that have rules of their own, and what the name says of itself.
    pub(super) fn asked(self, site: Site<'m>) -> Res<Step<Asked<'m>>> {
        let model = self.run.model();
        let Site { file, call, name, reference, .. } = site;
        if let Some(entry) = call.entry(model) {
            return Ok(ControlFlow::Break(self.resolve_entry_call(site, entry)?));
        }
        if site.passed(model).is_some() {
            return Ok(ControlFlow::Break(self.passed_name_link(site, 0)?));
        }
        if site.read().is_some() {
            return Ok(ControlFlow::Break(self.resolve_read_name(site)?));
        }
        if let Some(subjects) = site.with_subjects(model).filter(|_| !reference) {
            let link = self.subjects_member(site, subjects)?;
            // Written with the dot of the subject (`.save()`), the name is a member of it and no bare name.
            if link.is_some() || site.call.with_member(model).is_some() {
                return Ok(ControlFlow::Break(link));
            }
        }
        let shape = self.shape(name);
        if !reference {
            step!(self.dispatch_map_call(site, shape));
            step!(self.record_call(site, shape));
        }
        // What a rule only guessed is no answer for a value that can be one of several things.
        if site.map_member(model).is_some() {
            let link = self.resolve_call_to_definition(site.without(Dropped::MAP_MEMBER))?;
            return Ok(ControlFlow::Break(link.filter(|link| !link.is_guess())));
        }
        if site.may_be_element(model).is_some() {
            let link = self.resolve_call_to_definition(site.without(Dropped::MAY_BE_ELEMENT))?;
            return Ok(ControlFlow::Break(link.filter(|link| !link.is_guess() && link.relation == SymbolLinkRelation::Calls)));
        }
        if site.syntax(model).is_some() {
            return Ok(ControlFlow::Break(self.syntax_call(site)?));
        }

        let analysis = self.run.analysis(file);
        let is_qualified = shape.parts > 1;
        let bare_name = !is_qualified && !reference;
        Ok(ControlFlow::Continue(Asked {
            shape,
            analysis,
            is_qualified,
            of_two: shape.parts == 2,
            internal: site.kind == CallInfoKind::Internal,
            cross_file: site.kind == CallInfoKind::CrossFile,
            bare_name,
            bare_is_function: bare_name && self.run.states(analysis.language, |facts| facts.explicit_self_members),
            imported_from: site.target.and_then(Text::said),
            imports_here: self.imports_at_line(file, Some(site.line)),
            name,
            parts: OnceCell::new(),
        }))
    }

    /// A bare name inside `with Club do Save;`: the member of the subject, where the type that the subject is declared with has
    /// it. A subject of another type, or of one that nobody knows, decides nothing, and neither does a guess by the name.
    // port: src/core/symbol-linker.ts#resolveWithSubjectMember@3a9eecd0101d
    fn subjects_member(self, site: Site<'m>, subjects: List<Str>) -> Res<Option<Link>> {
        let (model, texts) = (self.run.model(), &self.run.texts);
        // `.Captain.Save()` was cut before its first dot, where the subject stands.
        let cut = if site.call.with_member(model).is_some() { Dropped::RECEIVER_CUT } else { Dropped::NONE };
        let bare = Site { receiver_type: None, head_is_subject: true, of_record: false, ..site.without(Dropped::SUBJECTS.and(cut)) };
        for subject in subjects.of(model) {
            let name = texts.keep(&[self.run.text(*subject), ".", texts.get(site.name)].concat());
            let extra = &self.caches.calls.extra;
            let before = extra.borrow().len();
            let link = self.resolve_call_to_definition(Site { name, ..bare })?;
            // What is kept beside the link is of the same call.
            for beside in extra.borrow_mut()[before..].iter_mut().filter(|beside| beside.link.call_name == name) {
                beside.link.call_name = site.name;
            }
            if let Some(link) = link.filter(|link| !link.is_guess() && texts.get(link.target_symbol).contains('.')) {
                return Ok(Some(Link { call_name: site.name, ..link }));
            }
        }
        Ok(None)
    }

    /// What the form of the name settles: a path of types, a module's member, a name under which nothing is declared.
    pub(super) fn named_forms(self, site: Site<'m>, asked: &Asked<'m>) -> Res<Step<()>> {
        let (model, Site { call, reference, .. }) = (self.run.model(), site);
        if asked.is_qualified && !reference {
            if self.is_associated_type_path(site)? {
                return Ok(ControlFlow::Break(None));
            }
            if let Some(module_call) = self.capitalized_module_call(site)? {
                return Ok(ControlFlow::Break(self.resolve_call_to_definition(module_call)?));
            }
        }
        if let Some(own) = call.own_export(model) {
            return Ok(ControlFlow::Break(self.own_export_link(site, own.of(model))?));
        }
        if asked.of_two && !reference {
            if let Some(link) = self.module_local_call(site, asked.shape)? {
                return Ok(ControlFlow::Break(Some(link)));
            }
        }
        if !reference && self.names_nothing_declared(site, asked.shape) {
            return Ok(ControlFlow::Break(None));
        }
        if matches!(site.kind, CallInfoKind::ApiCall | CallInfoKind::Database) {
            return Ok(ControlFlow::Break(self.by_the_receiver_alone(site, asked)?));
        }
        Ok(ControlFlow::Continue(()))
    }

    /// The call of an API or a database, which its name alone made one (`matchRepo.save()`): it reaches the code of the project
    /// only where the receiver is stated to be of a class of the project, or is written as one.
    fn by_the_receiver_alone(self, site: Site<'m>, asked: &Asked<'m>) -> Res<Option<Link>> {
        let texts = &self.run.texts;
        if !asked.is_qualified {
            return Ok(None);
        }
        let head = texts.get(site.name).split('.').next().unwrap_or("");
        if asked.of_two && is_super(head) {
            // The parent's own member, where the project declares it, carries the request.
            let link = self.resolve_call_to_definition(Site { kind: CallInfoKind::Internal, ..site })?;
            if let Some(link) = link.filter(|link| link.strategy == SymbolLinkStrategy::Inheritance) {
                return Ok(Some(link));
            }
        }
        if let Some(link) = self.through_declared_type(site, asked)? {
            return Ok(Some(link));
        }
        if !asked.of_two || self.cut_name_names_no_type(site)? {
            return Ok(None);
        }
        let head = texts.keep(head);
        if !self.tables.class_name_index.get(self.simple_class_name(site.file, head)?).is_some() || self.names_library_class_head(site, head)? {
            return Ok(None);
        }
        let parts = self.scoped_head(site, asked.parts(self))?;
        self.class_name_member(site, &parts, false, None, None, site.receiver_cut(self.run.model()).is_some())
    }

    /// What the call of a member of the file's own export object runs: the function or class of the file that the export
    /// names, or what that name is imported as.
    fn own_export_link(self, site: Site<'m>, own: &CallInfoOwnExport) -> Res<Option<Link>> {
        let found = self.own_export_definition(site.file, own)?;
        let link = found.map(|(file, name, line, stated)| {
            let confidence = if stated { Confidence::Extracted } else { Confidence::Inferred };
            self.make_link(site, (file, name, line), confidence, SymbolLinkStrategy::Direct)
        });
        link.transpose()
    }

    /// That definition: its file, name and line, and whether the export itself writes the function. A function of the exported
    /// name that the file does not export is never it.
    // port: src/core/symbol-linker.ts#ownExportDefinition@f29d1df0a668
    fn own_export_definition(self, file: FileId, own: &CallInfoOwnExport) -> Res<Option<(FileId, Text, u32, bool)>> {
        let (run, model) = (self.run, self.run.model());
        let at = |function: &FunctionInfo| (file, Text::from(function.name), function.line);
        let functions = run.analysis(file).functions.of(model);
        let Some(local) = own.local.map(Text::from) else {
            let mut exported = functions.iter().filter(|function| function.name == own.name && function.is_exported);
            let first = exported.next().filter(|_| exported.next().is_none());
            return Ok(first.map(at).map(|(file, name, line)| (file, name, line, true)));
        };
        let is_top = |function: &&FunctionInfo| {
            let around = |other: &FunctionInfo| {
                let holds = other.line <= function.line && function.end_line <= other.end_line;
                holds && !std::ptr::eq(other, *function) && !run.text(other.name).starts_with('<')
            };
            !functions.iter().any(around)
        };
        let mut top = self.functions_named(file, local).map(|function| function.of(model)).filter(is_top);
        if let Some(first) = top.next() {
            let (file, name, line) = at(first);
            return Ok(top.next().is_none().then_some((file, name, line, false)));
        }
        if let Some(class) = self.tables.class_at.get(file, local) {
            let class = class.of(model);
            return Ok(Some((file, run.class_name(class), class.line, false)));
        }
        let imported = self.imported_definition(file, local)?.filter(|found| !found.namespace);
        Ok(imported.map(|found| (found.file, found.def.name, found.def.line, false)))
    }

    /// An operator, an index or a member that is read without a call: only what the type of the receiver itself gives, never a
    /// guess by the name.
    fn syntax_call(self, site: Site<'m>) -> Res<Option<Link>> {
        // The type of the receiver is the constant that it names around the call.
        let receiver_type = match site.receiver_type {
            Some(written) if written.said().is_some() => Some(self.constant_in_scope(site.file, site.line, written)?),
            stated => stated,
        };
        let read = Site { receiver_type, ..site.without(Dropped::SYNTAX) };
        let link = self.resolve_call_to_definition(read)?;
        if let Some(link) = link.filter(|link| !link.is_guess()) {
            return Ok(if self.read_by_its_type(read)? { Some(link) } else { None });
        }
        if !site.reference {
            self.record_attribute_write(site)?;
        }
        Ok(None)
    }

    /// What the function around the call binds the name to: a parameter, a function inside it, a local. Where nothing does, it
    /// says whether every function of the name is an inner one of another function, which the call does not reach.
    pub(super) fn scopes_of_the_caller(self, site: Site<'m>, asked: &Asked<'m>) -> Res<Step<bool>> {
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
        let nested = if bare_name && call.bound_outside(model).is_none() { self.nested_definition(site)? } else { Told::Unsaid };
        let out_of_reach = matches!(nested, Told::Nothing);
        let nested = nested.known();
        if bare_name && self.run.states(asked.analysis.language, |facts| facts.lexical_call_scope) {
            // What the caller's own body declares comes first, then what it was given, then what the scopes around it declare.
            let caller = self.callable_holding(site)?;
            let in_caller =
                |line: u32, end_line: u32| caller.map(|caller| caller.of(model)).is_some_and(|caller| caller.line < line && end_line <= caller.end_line);
            let local = self.local_class_definition(site)?;
            let of_class = |class: Id<ClassInfo>| {
                let class = class.of(model);
                self.make_link(site, (file, self.twins(file).class_key_in(self.run, class), class.line), Confidence::Extracted, SymbolLinkStrategy::Direct)
            };
            if let Told::Is(class) = local {
                if in_caller(class.of(model).line, class.of(model).end_line) {
                    return Ok(ControlFlow::Break(Some(of_class(class)?)));
                }
            }
            if let Some(nested) = nested.filter(|nested| nested.confidence == Confidence::Extracted) {
                let inner = nested.function.of(model);
                if in_caller(inner.line, inner.end_line) {
                    return Ok(ControlFlow::Break(Some(self.nested_link(site, nested)?)));
                }
            }
            // The callee is what the caller was given: an inner function of its name, or what a test's own set-up registers under it.
            if internal && caller.is_some_and(|caller| self.param_binds(caller, name)) {
                if let Some(nested) = nested.filter(|nested| nested.confidence == Confidence::Inferred) {
                    return Ok(ControlFlow::Break(Some(self.nested_link(site, nested)?)));
                }
                let Some(hit) = self.injected_function(file, name)? else { return Ok(ControlFlow::Break(None)) };
                let confidence = if hit.file == file { Confidence::Extracted } else { Confidence::Inferred };
                let link = self.make_link(site, hit, confidence, SymbolLinkStrategy::Direct)?;
                return Ok(ControlFlow::Break(Some(link)));
            }
            match local {
                Told::Is(class) => return Ok(ControlFlow::Break(Some(of_class(class)?))),
                Told::Nothing => return Ok(ControlFlow::Break(None)),
                Told::Unsaid => {}
            }
        }
        if let Some(nested) = nested {
            return Ok(ControlFlow::Break(Some(Link { declared: nested.stated, ..self.nested_link(site, nested)? })));
        }
        if call.bound_locally(model).is_some() && bare_name {
            return Ok(ControlFlow::Break(None));
        }
        if !site.reference {
            if let Some(link) = self.bare_nested_construction(site, asked.shape)? {
                return Ok(ControlFlow::Break(Some(link)));
            }
        }
        let bound_elsewhere = || asked.imported_from.is_some_and(|target| self.run.imports_of(file).iter().any(|i| i.source == target && i.in_scope.is_none()));
        if bare_name && cross_file && !bound_elsewhere() {
            if let Some(hit) = self.in_scope_member(file, name, false)? {
                return Ok(ControlFlow::Break(Some(self.in_scope_link(site, hit)?)));
            }
        }
        Ok(ControlFlow::Continue(out_of_reach))
    }

    /// `nestedLink`: the link to a function that stands inside another one of the file, before it is known who declares it.
    fn nested_link(self, site: Site<'m>, Nested { function, class, confidence, .. }: Nested) -> Res<Link> {
        let (texts, nested) = (&self.run.texts, function.of(self.run.model()));
        let name = Text::from(nested.name);
        let name = class.map_or(name, |class| texts.member(class, name));
        let link = Link { source_column: site.column, form: LinkForm::Made, ..Link::direct(site, Hit { file: site.file, symbol: name, line: nested.line }) };
        let link = if self.namesake_of_class(site.file, function)? { link } else { self.construction_link(link, site)? };
        let (target_symbol, target_column) = (texts.keep(&plain_symbol(texts.get(link.target_symbol))), nested.column(self.run.model()));
        Ok(Link { target_symbol, target_column, confidence: Some(confidence), ..link })
    }
}
