//! The namespaces around a call, which leave it some of the overloads: functions of two namespaces are no overloads of each
//! other for a call that writes the one it means, nor for a bare one that the nearer of them answers.

use super::super::kinds::is_value_kind;
use super::super::{CallSite, LinkId, Overload, OverloadId, Param, Picking};
use crate::basics::links::receiver_namespace;
use crate::basics::names::{after_last, before_last, outward_names};
use crate::calls::{guards, NamespaceCall};
use crate::shape::ends_at;
use crate::{CallAt, Link, Res, Told};
use link_api::{is_said, NumberSet, Text};
use link_shared::{only, written::is_name};
use model::{ClassInfo, FileId, Id, Language, Num};
use std::rc::Rc;

/// The overloads that the scope of a call leaves (`nearestNamespace`).
pub(super) struct InScope {
    /// Those that may be meant.
    pub kept: Vec<OverloadId>,
    /// Those of them on which the link may rest.
    pub rests: Vec<OverloadId>,
}

/// What the `using` lines open that a file sees.
pub(super) struct Usings {
    /// The namespaces of the directives.
    directives: Vec<Text>,
    /// The names that a declaration (`using away::rank;`) brings in, each with the namespace that it takes it from.
    declared: Vec<(Text, Text)>,
}

fn from_the_top(path: &str) -> &str {
    path.strip_prefix("::").unwrap_or(path)
}

impl<'m> Picking<'_, '_, 'm> {
    /// Whether the overloads stand in more than one namespace.
    fn has_namespaces(&self, list: &[OverloadId]) -> bool {
        let first = self.overload(list[0]).namespace;
        list.iter().any(|overload| self.overload(*overload).namespace != first)
    }

    /// The overloads of the namespace that the call writes: those that the link rests in, unless only others fit the path. None
    /// where it writes none, where the calls of the name on its line write different ones, and where it leaves all of them.
    pub(super) fn through_written_namespace(&self, link: LinkId, list: &[OverloadId]) -> Res<Option<Vec<OverloadId>>> {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let of = self.link(link);
        let symbol = run.texts.get(of.target_symbol);
        if symbol.contains('.') || !self.has_namespaces(list) {
            return Ok(None);
        }
        let Some(call) = self.call_with_scope(link)?.map(|call| call.of(model)) else { return Ok(None) };
        let written = call.namespace_qualified(model).map(|path| run.text(path));
        let path = written.or_else(|| receiver_namespace(run.text(call.name), call.receiver_type.map(|of| run.text(of)), symbol));
        let of_namespace = |keeps: &dyn Fn(Option<Text>) -> bool| -> Vec<OverloadId> {
            list.iter().copied().filter(|overload| keeps(self.overload(*overload).namespace)).collect()
        };
        let kept = if call.global_scope(model).is_some() {
            of_namespace(&|namespace| !is_said(namespace))
        } else if let Some(path) = path.filter(|path| !path.is_empty()) {
            let fits = |namespace: Option<Text>| namespace.is_some_and(|namespace| ends_at(run.texts.get(namespace), path, "::"));
            let reached = self.on_line(list, self.line_of(link)).map(|overload| self.overload(overload).namespace);
            let fitting = of_namespace(&fits);
            match reached {
                Some(reached) if fits(reached) || fitting.is_empty() => of_namespace(&|namespace| namespace == reached),
                _ => fitting,
            }
        } else {
            return Ok(None);
        };
        Ok(Some(kept).filter(|kept| !kept.is_empty() && kept.len() < list.len()))
    }

    /// The namespace around the caller, without the inline ones; of an anonymous one the one around it. Empty for none. None
    /// where the caller is not read.
    fn namespace_around(&self, of: &Link) -> Res<Option<Text>> {
        let (cx, run, model) = (self.cx, self.cx.run, self.cx.run.model());
        let analysis = run.analysis(of.source_file);
        let at = CallAt { file: of.source_file, symbol: of.source_symbol, line: of.source_line, column: of.source_column.map(Num::get) };
        let caller = {
            let _at = guards::set(&cx.caches.calls.call_at, Some(at));
            cx.enclosing_callable(of.source_file, of.source_symbol)
        };
        let Some(id) = caller.filter(|id| (id.of(model).line..=id.of(model).end_line).contains(&of.source_line)) else { return Ok(None) };
        let function = id.of(model);
        let mut own = function.namespace(model).or(function.scope_namespace(model)).map(Text::from);
        if own.is_none() && !(analysis.functions.ids().any(|known| known == id) && !run.text(function.name).contains('.')) {
            let holds = |class: &&ClassInfo| class.methods.ids().any(|known: Id<_>| known == id);
            let Some(owner) = analysis.classes.of(model).iter().find(holds) else { return Ok(None) };
            own = self.namespace_of(owner);
        }
        let Some(own) = own.and_then(Text::said) else { return Ok(Some(Text::EMPTY)) };
        // Defined through an alias (`namespace lg = league; int lg::seed(…)`): the namespace that this names. Behind an alias of
        // an inner step it is not known.
        let written = run.texts.get(own);
        let mut meant = written;
        let within = NamespaceCall { line: function.line, arg_count: None, approximate: false };
        let steps = [0].into_iter().chain(written.match_indices("::").map(|(at, _)| at + 2));
        for start in steps {
            let before = written[..start].strip_suffix("::").map(|before| run.texts.keep(before)).and_then(Text::said);
            match cx.aliased_qualifier(of.source_file, within, run.texts.keep(&written[start..]), before)? {
                Told::Unsaid => continue,
                Told::Is((path, _)) if start == 0 => meant = run.texts.get(path),
                _ => return Ok(None),
            }
            break;
        }
        Ok(Some(self.without_inline(run.language_of(of.source_file), meant)))
    }

    fn without_inline(&self, language: Language, namespace: &str) -> Text {
        self.cx.run.texts.keep(&self.cx.without_inline_namespaces(language, namespace))
    }

    /// The namespace that a class is declared in (`namespace ?? scopeNamespace`).
    fn namespace_of(&self, class: &ClassInfo) -> Option<Text> {
        self.cx.run.class_namespace(class).or_else(|| class.scope_namespace(self.cx.run.model()).map(Text::from))
    }

    /// The namespaces in which some file of the language declares a type.
    fn namespaces_of_types(&self, language: Language) -> Rc<NumberSet<Text>> {
        self.picks.type_namespaces.get_or(language, || {
            let run = self.cx.run;
            let files = run.files().iter().filter(|file| file.language == language);
            let written = files.flat_map(|file| file.classes.of(run.model())).map(|class| self.namespace_of(class).unwrap_or(Text::EMPTY));
            let mut namespaces: NumberSet<Text> = NumberSet::default();
            written.for_each(|written| {
                namespaces.insert(self.without_inline(language, run.texts.get(written)));
            });
            Rc::new(namespaces)
        })
    }

    /// Whether an argument of the calls may bring in the namespace of the overload. One of a class of the project does that for
    /// the namespaces of the class and of what is above it; one of no known type, of a class template or of a library may do it
    /// for any; a value does not. In the place of a value only an enum could stand, or a class that converts: what is not known
    /// there brings in no namespace without a type.
    fn is_brought_in(&self, overload: OverloadId, link: LinkId) -> Res<bool> {
        let run = self.cx.run;
        let of = self.overload(overload);
        let language = run.language_of(of.file);
        let namespace = of.namespace.unwrap_or(Text::EMPTY);
        let declares_types = self.namespaces_of_types(language).contains(&namespace);
        let sites = self.sites_of_link(link)?;
        if sites.is_empty() {
            for place in 0..of.params.len() {
                if declares_types || !self.takes_value(of, place)? {
                    return Ok(true);
                }
            }
            return Ok(false);
        }
        for site in sites.iter() {
            if self.brings_in(overload, (site, link), (language, namespace), declares_types)? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// The same for one call.
    fn brings_in(&self, overload: OverloadId, (site, link): (&CallSite<'m>, LinkId), space: (Language, Text), declares_types: bool) -> Res<bool> {
        let model = self.cx.run.model();
        let of = self.overload(overload);
        let is_keyed = site.arg_kinds(model).is_some() && of.type_key.is_some();
        let passed = if is_keyed { Some(self.arguments_of(site, link, overload)?) } else { None };
        for place in 0..site.arg_count(model).unwrap_or(0) as usize {
            if !declares_types && self.takes_value(of, place)? {
                continue;
            }
            let kind = passed.as_ref().and_then(|passed| passed.kinds.get(place).copied()?.said());
            let Some(kind) = kind else { return Ok(true) };
            if self.is_of_namespace(self.cx.run.texts.get(kind), of, space)? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn is_value(&self, of: &Overload<'m>, key: &str) -> bool {
        is_value_kind(self.cx.run, key, of.ranked.among(self.cx.run))
    }

    /// Whether the parameter that the argument in the place fills is one of a value.
    fn takes_value(&self, of: &Overload<'m>, place: usize) -> Res<bool> {
        let run = self.cx.run;
        let last = || of.params.last().filter(|_| of.variadic);
        let written = match of.params.get(place).or_else(last) {
            Some(Param::Declared(param)) if param.variadic(run.model()) != Some(true) => param.r#type.map(Text::from),
            Some(Param::Instance(class)) => Some(*class),
            _ => None,
        };
        let (Some(written), Some(language)) = (written.and_then(Text::said), of.type_key) else { return Ok(false) };
        let key = self.key_in(language, of.file, written, of.ranked, None)?;
        Ok(self.is_value(of, run.texts.get(key)))
    }

    /// Whether an argument of the kind may bring in the namespace.
    pub(super) fn is_of_namespace(&self, kind: &str, of: &Overload<'m>, (language, namespace): (Language, Text)) -> Res<bool> {
        let (cx, run, model) = (self.cx, self.cx.run, self.cx.run.model());
        let name = kind.split('*').next().unwrap_or(kind);
        if kind == "null" || kind.starts_with("->") || self.is_value(of, name) {
            return Ok(false);
        }
        let above = cx.type_hierarchy()?.ancestors(run, name);
        let name = run.texts.keep(name);
        let declared = |name: Text| {
            let files = cx.tables.class_files.of(name).iter();
            files.flat_map(|file| run.analysis(*file).classes.of(model)).filter(move |class| run.class_name(class) == name)
        };
        let is_template = |class: &ClassInfo| {
            class.type_parameter_names(model).is_some_and(|names| !names.of(model).is_empty())
                || class.type_parameters(model).is_some_and(|names| !names.of(model).is_empty())
        };
        let is_known = declared(name).next().is_some() && !declared(name).any(is_template);
        let Some(above) = above.filter(|above| is_known && above.closed) else { return Ok(true) };
        let is_there = |class: &ClassInfo| {
            let written = self.namespace_of(class).unwrap_or(Text::EMPTY);
            self.without_inline(language, run.texts.get(written)) == namespace
        };
        Ok([name].iter().chain(above.names.iter()).any(|name| declared(*name).any(is_there)))
    }

    /// What the `using` lines that the file sees open.
    fn usings_of(&self, file: FileId) -> Res<Rc<Usings>> {
        self.picks.usings.get_or_try(file, || {
            let (cx, run) = (self.cx, self.cx.run);
            let mut usings = Usings { directives: Vec::new(), declared: Vec::new() };
            for import in cx.visible_imports(file)? {
                let Some(leaf) = only(run.specifiers(import).iter()) else { continue };
                let path = from_the_top(run.text(import.source));
                if let Some(namespace) = path.strip_suffix(run.texts.get(leaf)).and_then(|path| path.strip_suffix("::")) {
                    usings.declared.push((leaf, run.texts.keep(namespace)));
                }
            }
            for opened in &cx.namespace_imports(file)?.opened {
                let opened = self.without_inline(run.language_of(file), from_the_top(run.texts.get(*opened)));
                if !usings.directives.contains(&opened) {
                    usings.directives.push(opened);
                }
            }
            Ok(Rc::new(usings))
        })
    }

    /// Whether the class of the caller or a type above it declares a method of the call's name, which a bare call there means
    /// before any function of a namespace.
    fn has_member_in_scope(&self, of: &Link) -> Res<bool> {
        let (cx, run, model) = (self.cx, self.cx.run, self.cx.run.model());
        let class = cx.caller_class_at(of.source_file, of.source_symbol, of.source_line).and_then(Text::said);
        let written = || run.texts.keep(after_last(before_last(run.texts.get(of.source_symbol), "."), ".")).said();
        let Some(owner) = class.or_else(written) else { return Ok(false) };
        let above = cx.type_hierarchy()?.ancestors(run, run.texts.get(owner));
        let above = above.iter().flat_map(|above| above.names.iter().copied());
        Ok([owner].into_iter().chain(above).any(|name| {
            let mut classes = cx.tables.class_files.of(name).iter().flat_map(|file| run.analysis(*file).classes.of(model));
            classes.any(|class| {
                let mut methods = class.methods.of(model).iter();
                run.class_name(class) == name && methods.any(|method| Text::from(method.name) == of.call_name && method.friend(model).is_none())
            })
        }))
    }

    /// The overloads that a bare call can mean: those of the nearest namespace around the caller that declares the name, and
    /// beside them those that a `using` or the class of an argument may bring in. The link rests on one of the nearest or of a
    /// `using`. None where the call writes a scope, the class of the caller has the name, the namespace of the caller is not
    /// read or none around it declares the name, and where the nearest take no call's count.
    pub(super) fn nearest_namespace(&self, link: LinkId, list: &[OverloadId]) -> Res<Option<InScope>> {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let of = self.link(link);
        let calls = run.call_facts(run.language_of(of.source_file));
        let looks_up = calls.is_some_and(|calls| calls.argument_dependent_lookup == Some(true));
        if !looks_up || !is_name(run.texts.get(of.call_name)) || of.call_name != of.target_symbol || !self.has_namespaces(list) {
            return Ok(None);
        }
        let Some(call) = self.call_with_scope(link)?.map(|call| call.of(model)) else { return Ok(None) };
        let writes_scope = call.global_scope(model).is_some()
            || is_said(call.namespace_qualified(model).map(Text::from))
            || is_said(call.receiver_type.map(Text::from))
            || call.receiver_cut(model).is_some();
        if writes_scope {
            return Ok(None);
        }
        let Some(caller) = self.namespace_around(&of)? else { return Ok(None) };
        if self.has_member_in_scope(&of)? {
            return Ok(None);
        }
        let space = |overload: OverloadId| run.texts.get(self.overload(overload).namespace.unwrap_or(Text::EMPTY));
        let around = outward_names(Some(run.texts.get(caller)), "");
        let mut around = around.iter().map(|name| name.strip_suffix("::").unwrap_or(name));
        let Some(nearest) = around.find(|name| list.iter().any(|overload| space(*overload) == *name)) else { return Ok(None) };
        let near: Vec<OverloadId> = list.iter().copied().filter(|overload| space(*overload) == nearest).collect();
        let takes = |count: u32| near.iter().any(|overload| (self.overload(*overload).min..=self.overload(*overload).max).contains(&count));
        for site in self.sites_of_link(link)?.iter() {
            if site.call.of(model).arg_count_approximate.is_none() && site.arg_count(model).is_some_and(|count| !takes(count)) {
                return Ok(None);
            }
        }
        let usings = self.usings_of(of.source_file)?;
        let within = NamespaceCall { line: of.source_line, arg_count: None, approximate: false };
        let mut rests: Vec<OverloadId> = Vec::new();
        for overload in list {
            if near.contains(overload) || self.is_opened(&usings, (of.source_file, of.call_name, within), (space(*overload), nearest), caller)? {
                rests.push(*overload);
            }
        }
        let mut kept: Vec<OverloadId> = Vec::new();
        for overload in list {
            if rests.contains(overload) || self.is_brought_in(*overload, link)? {
                kept.push(*overload);
            }
        }
        let is_less = kept.len() < list.len() || self.on_line(&rests, self.line_of(link)).is_none();
        Ok(is_less.then_some(InScope { kept, rests }))
    }

    /// Whether a `using` brings the name in from the namespace. The names of a directive stand in the nearest namespace around
    /// both the directive and the one it names: past `nearest` they are hidden.
    fn is_opened(&self, usings: &Usings, (file, name, call): (FileId, Text, NamespaceCall), (namespace, nearest): (&str, &str), caller: Text) -> Res<bool> {
        let texts = &self.cx.run.texts;
        let names = |written: Text| ends_at(namespace, texts.get(written), "::");
        if usings.declared.iter().any(|(leaf, from)| *leaf == name && names(*from)) {
            return Ok(true);
        }
        let is_within = nearest.is_empty() || namespace.strip_prefix(nearest).is_some_and(|rest| rest.starts_with("::"));
        if !is_within {
            return Ok(false);
        }
        for directive in &usings.directives {
            let is_meant = match self.cx.aliased_qualifier(file, call, *directive, Some(caller))? {
                Told::Nothing => true,
                Told::Is((path, _)) => names(path),
                Told::Unsaid => names(*directive),
            };
            if is_meant {
                return Ok(true);
            }
        }
        Ok(false)
    }
}
