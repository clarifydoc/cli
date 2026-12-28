//! What a call passes, as far as the project says.

use super::super::{ArgumentKinds, CallSite, Group, Line, LinkId, OverloadId, Picking};
use super::argument_types::Argument;
use crate::basics::arg_fit::{Ranking, NUMERIC};
use crate::basics::names::{after_last, is_value_key};
use crate::{Fit, Link, Res};
use js_regex::js_regex;
use link_api::{Text, ValueForm, ValueFormOf};
use model::{CallFactsHas, FileId, Language, Set, Str, SymbolLinkStrategy};
use std::borrow::Cow;
use std::cell::Cell;
use std::rc::Rc;

/// The reading of the arguments of one call, for one language of the overloads.
struct Reading<'s, 'p, 'r, 'm> {
    picking: &'s Picking<'p, 'r, 'm>,
    argument: Argument<'s, 'p, 'r, 'm>,
    language: Language,
    ranked: Ranking<'m>,
    /// What tells a primitive and its box apart, where the language of the call does.
    form_of: Option<ValueFormOf>,
    /// A name that nothing declares is kept as an unknown type.
    open: bool,
    /// The declared type of the argument that was folded to its key last, with the form that it was written in.
    folded: Cell<Option<(Text, Option<ValueForm>)>>,
}

impl<'r, 'm> Reading<'_, '_, 'r, 'm> {
    fn text(&self, text: Text) -> &'r str {
        self.picking.cx.run.texts.get(text)
    }

    fn fold(&self, written: Text, file: FileId) -> Res<Text> {
        let caller = self.argument.site.function.of(self.picking.cx.run.model());
        let key = self.picking.key_in(self.language, file, written, self.ranked, Some(caller))?;
        if let Some(form_of) = self.form_of {
            self.folded.set(Some((key, form_of(self.text(written)))));
        }
        Ok(key)
    }

    fn key_of(&self, written: Text) -> Res<Text> {
        let (cx, run) = (self.picking.cx, self.picking.cx.run);
        let key = self.fold(written, self.argument.site.file)?;
        let spelled = self.text(key);
        let is_unknown = self.open && js_regex!(r"^[A-Za-z_][\w.]*$").test(spelled) && spelled != "object" && !is_value_key(run, spelled, &[]);
        Ok(if is_unknown && !cx.type_hierarchy()?.declares(run, spelled) { run.texts.keep(&["~", spelled].concat()) } else { key })
    }

    fn read(&self, kind: Text, at: usize) -> Res<Text> {
        let (cx, run, model) = (self.picking.cx, self.picking.cx.run, self.picking.cx.run.model());
        let (site, texts) = (self.argument.site, &run.texts);
        let call = site.call.of(model);
        let unknown = || texts.keep("?");
        let written = self.text(kind);
        if call.rebound_args(model).is_some_and(|places| places.of(model).iter().any(|place| *place as usize == at)) {
            return Ok(unknown());
        }
        let key_of = |written: Text| self.key_of(written);
        if let Some(chain) = written.strip_prefix('.') {
            return Ok(self.argument.member_kind(chain, &key_of)?.unwrap_or_else(unknown));
        }
        let types = cx.type_hierarchy()?;
        let is_class = |name: &str| types.ancestors(run, name).is_some();
        if let Some(made) = written.strip_prefix('+') {
            return if self.open || is_class(made) { self.key_of(texts.keep(made)) } else { Ok(unknown()) };
        }
        if written == "?" {
            // What a closure or a pattern around the call binds.
            let bound = call.arg_from(model).and_then(|from| from.of(model).iter().find(|from| from.at as usize == at));
            let Some(bound) = bound else { return Ok(kind) };
            return self.argument.lambda_argument_type(bound)?.map_or_else(|| Ok(unknown()), |of| self.fold(of.text, of.file));
        }
        let Some(variable) = written.strip_prefix('@') else { return Ok(kind) };
        let picking = self.picking;
        let locals = picking.locals_of(site, variable.strip_prefix('*').unwrap_or(variable));
        let folds = |written: Cow<'r, str>| Ok(Cow::Borrowed(self.text(self.key_of(texts.keep(&written))?)));
        let declared = cx.variable_kind_among(variable, picking.variable_site(site), &locals, &folds, &is_class, true)?;
        if declared != "?" {
            return Ok(texts.keep(&declared));
        }
        let name = texts.keep(variable);
        if let Some(made) = self.argument.initialized_kind(name, &key_of, site.typing.is_some())?.filter(|kind| self.text(*kind) != "?") {
            return Ok(made);
        }
        if site.locals.iter().any(|seen| Text::from(seen.local.name) == name && seen.from().is_some()) {
            if let Some(kind) = self.argument.argument_chain_kind(variable, &key_of, false)?.filter(|kind| self.text(*kind) != "?") {
                return Ok(kind);
            }
        }
        // A name that nothing in the function declares and that the file states as a string constant (`#define ANTHEM "…"`).
        Ok(if picking.is_file_string_constant(site.file, variable) { texts.keep("string") } else { unknown() })
    }
}

impl<'m> Picking<'_, '_, 'm> {
    /// The kinds of the arguments of the call, each variable by its declared type, as the language of the overload keys them.
    /// Only asked of an overload with a type key. One choice asks for them several times, its filters and then its ranking
    /// (`argumentsOf`, symbol-linker.ts:3267).
    pub(in crate::tail::overloads) fn arguments_of(&self, site: &CallSite<'m>, link: LinkId, overload: OverloadId) -> Res<Rc<ArgumentKinds>> {
        let own = self.overload(overload);
        let Some(language) = own.type_key else { outside!(3269) };
        let asked = (site.number, link, language, own.ranked.ranks());
        if let Some((_, read)) = self.choice.last_arguments.borrow().as_ref().filter(|(last, _)| *last == asked) {
            return Ok(read.clone());
        }
        let read = Rc::new(self.read_arguments(site, link, language, own.ranked)?);
        *self.choice.last_arguments.borrow_mut() = Some((asked, read.clone()));
        Ok(read)
    }

    /// (`readArguments`, symbol-linker.ts:3274)
    fn read_arguments(&self, site: &CallSite<'m>, link: LinkId, language: Language, ranked: Ranking<'m>) -> Res<ArgumentKinds> {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let link = self.link(link);
        // The body of a route is typed in the scope of the callable around it.
        let link = Link { source_symbol: site.typing.unwrap_or(link.source_symbol), ..link };
        let form_of = match self.has_hook(site.file, CallFactsHas::ValueForm) {
            true => self.hooks_of(site.file).map_or(Ok(None), |calls| calls.value_form())?,
            false => None,
        };
        let open = self.facts_of(site.file).is_some_and(|facts| facts.undeclared_types_unknown == Some(true));
        let reading = Reading { picking: self, argument: Argument { picking: self, link, site }, language, ranked, form_of, open, folded: Cell::new(None) };
        let calling = run.language_of(site.file);
        let given = site.arg_kinds(model).unwrap_or_default();
        let (mut kinds, mut forms) = (Vec::with_capacity(given.len()), Vec::new());
        for (at, kind) in given.iter().enumerate() {
            reading.folded.set(None);
            let kind = reading.read(*kind, at)?;
            let Some(form_of) = form_of else {
                kinds.push(kind);
                continue;
            };
            let of_kind = || if run.texts.get(kind) == NUMERIC { Some(ValueForm::Primitive) } else { form_of(run.texts.get(kind)) };
            forms.push(reading.folded.get().filter(|(key, _)| *key == kind).and_then(|(_, form)| form).or_else(of_kind));
            // A box that the call states by its name is of the kind of its primitive, told apart by its form.
            kinds.push(self.cx.unboxed_kind(calling, kind)?);
        }
        Ok(ArgumentKinds { kinds, forms: form_of.map(|_| forms) })
    }

    /// The labels that the call writes, for whether they fit the parameters of the list. A link through a value writes none.
    pub(in crate::tail::overloads) fn labels_of(&self, site: &CallSite<'m>, list: &[OverloadId], link: LinkId) -> Res<Fit> {
        let (cx, run, model) = (self.cx, self.cx.run, self.cx.run.model());
        if self.link(link).strategy == SymbolLinkStrategy::ValueFlow {
            return Ok(Fit::default());
        }
        let call = site.call.of(model);
        let Some(first) = list.first().map(|first| self.overload(*first)).filter(|first| first.labelled) else {
            let labels = call.arg_labels(model).map(|labels| labels.of(model).iter().copied().map(Text::from).collect());
            return Ok(Fit { labels, ..Fit::default() });
        };
        if !cx.labels_bind_over(site.file, first.file, call) {
            return Ok(Fit::default());
        }
        let bound = Fit::bound(run, call);
        // The labels of another language tell overloads apart where they are those of the definition; else they are those of the
        // exported name.
        let exported = run.language_of(site.file) != run.language_of(first.file) && self.labels_fit(list, &bound)?.is_empty();
        Ok(Fit { exported, ..bound })
    }

    /// The overload among these lines that holds the call and hands a parameter on, converted: it is none of those meant.
    pub(in crate::tail::overloads) fn converting_holder(&self, link: LinkId, lines: &[Line], list: &Group) -> Res<Option<Line>> {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let texts = &run.texts;
        let own = self.link(link);
        if own.source_file != own.target_file || own.source_symbol != own.target_symbol || lines.len() < 2 {
            return Ok(None);
        }
        let sites = self.sites_of_link(link)?;
        let [site] = &sites[..] else { return Ok(None) };
        let function = site.function.of(model);
        let holder = Line::of(function.line);
        if !lines.contains(&holder) {
            return Ok(None);
        }
        let params: Vec<_> = function.params.of(model).iter().filter(|param| param.is_receiver(model) != Some(true)).collect();
        let siblings: Vec<OverloadId> =
            list.iter().copied().filter(|own| self.overload(*own).line != holder && lines.contains(&self.overload(*own).line)).collect();
        let takes_any = |overload: OverloadId, at: usize| {
            let own = self.overload(overload);
            let Some((written, language)) = own.params.get(at).and_then(|param| param.typed()).zip(own.type_key) else { return Res::Ok(false) };
            Ok(texts.get(self.key_in(language, own.file, written, own.ranked, None)?) == "object")
        };
        let converting = self.facts_of(site.file).and_then(|facts| facts.converting_members);
        for (at, kind) in site.arg_kinds(model).unwrap_or_default().iter().enumerate() {
            let kind = texts.get(*kind);
            let converts = |members: Set<Str>| members.0.of(model).iter().any(|member| run.text(*member) == after_last(kind, "."));
            if converting.is_some_and(|members| !kind.contains('(') && !converts(members)) || !kind.starts_with('.') {
                continue;
            }
            let Some(name) = params.get(at).map(|param| run.text(param.name)).filter(|name| !name.is_empty()) else { continue };
            if !js_regex!(r"[A-Za-z_$][\w$]*", "g").match_all(kind).any(|word| word.as_str() == name) {
                continue;
            }
            for sibling in &siblings {
                if !takes_any(*sibling, at)? {
                    return Ok(Some(holder));
                }
            }
        }
        Ok(None)
    }
}
