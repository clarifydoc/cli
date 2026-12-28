//! What a call runs where a class declares its name more than once, and what `super` runs.

use crate::basics::names::after_last;
use crate::calls::FitDef;
use crate::classes::Hit;
use crate::tables::function_def;
use crate::{Cx, Fit, Res, SymbolDef, Told, TypeRef};
use link_api::Text;
use model::{CallInfo, FileId, FunctionInfo, Language, LanguagePluginManifestBindingLabels as BindingLabels};

impl<'m> Cx<'_, 'm> {
    /// The methods that the call of a hit may mean: those of its name in the declaration that holds it, then those of the parts
    /// that extend the class.
    // port: src/core/symbol-linker.ts#overloadsDeclared@e473a9738f8f
    pub(super) fn overloads_declared(self, hit: Hit) -> Vec<&'m FunctionInfo> {
        let (run, model) = (self.run, self.run.model());
        let Some((owner, name)) = self.cut_at_last_dot(hit.symbol) else { return Vec::new() };
        let declared = run.analysis(hit.file).classes.of(model).iter().filter(|class| run.class_name(class) == owner);
        let of_name = |method: &&FunctionInfo| Text::from(method.name) == name;
        let own = declared.clone().find(|class| class.methods.of(model).iter().filter(of_name).any(|method| method.line == hit.line));
        let parts = declared.filter(|class| class.extension.is_some() && own.is_none_or(|own| !std::ptr::eq(own, *class)));
        own.into_iter().chain(parts).flat_map(|class| class.methods.of(model)).filter(of_name).collect()
    }

    fn binding_labels(self, language: Language) -> Option<BindingLabels> {
        self.run.facts_for(language)?.binding_labels
    }

    /// Whether the labels of the arguments say in the file which parameter each one is for.
    pub(crate) fn labels_bind(self, file: FileId) -> bool {
        !matches!(self.binding_labels(self.run.language_of(file)), None | Some(BindingLabels::Boolean(false)))
    }

    /// Whether the labels of the call name the parameters of a definition of the file. Where a language binds them in its own
    /// files alone, only a call of that language does it, whose arguments were read.
    // port: src/core/symbol-linker.ts#labelsBindOver@08ca5c4862d1
    pub(crate) fn labels_bind_over(self, from: FileId, to: FileId, call: &CallInfo) -> bool {
        let target = self.run.language_of(to);
        let in_own_files = matches!(self.binding_labels(target), Some(BindingLabels::Text(_)));
        !in_own_files || (call.arg_count.is_some() && self.run.language_of(from) == target)
    }

    /// The definition of the method that a step of a chain calls. A property that holds a closure takes no labels, so where
    /// one has the name of functions, a step that is written with labels gives what the functions give that take them
    /// (`let kit = { … }` beside `func kit(for:)`). Every call of the name on the line of the chain has to have them, or else
    /// every one in the caller.
    // port: src/core/symbol-linker.ts#calledDef@3af669c55e7f
    pub(crate) fn called_def(self, hit: Hit, method: Text) -> Res<Option<SymbolDef>> {
        let (run, model, language) = (self.run, self.run.model(), self.run.language_of(hit.file));
        let Some(def) = self.definition_of(hit).copied() else { return Ok(None) };
        let rest = self.rest_of(def);
        let Some(site) = self.caches.calls.chain_site.get().filter(|_| rest.overloads.is_some() && rest.return_type.is_none()) else {
            return Ok(Some(def));
        };
        if run.language_of(site.file) != language || !matches!(self.binding_labels(language), Some(BindingLabels::Boolean(true))) {
            return Ok(Some(def));
        }
        let group = self.overloads_declared(hit);
        let functions: Vec<&FunctionInfo> = group.iter().copied().filter(|own| own.property(model).is_none() && own.held_closure(model).is_none()).collect();
        if functions.len() == group.len() {
            return Ok(Some(def));
        }
        let written = self.enclosing_callable(site.file, site.symbol).map_or(&[][..], |caller| caller.of(model).calls.of(model));
        let asked = run.texts.get(method);
        let is_called = |call: &&CallInfo| after_last(run.text(call.name), ".") == asked;
        let mut calls: Vec<&CallInfo> = self.calls_on_chain_line(site.file, site.symbol, written).filter(is_called).collect();
        if calls.is_empty() {
            calls = written.iter().filter(is_called).collect();
        }
        let whole = |own: &&'m FunctionInfo| FitDef {
            line: own.line,
            params: own.params.of(model).iter().collect(),
            variadic: own.variadic(model) == Some(true),
            min: None,
            max: None,
        };
        let fit_defs: Vec<FitDef> = functions.iter().map(whole).collect();
        let element_of = run.ask(language).collection_element_of()?;
        let mut given = None;
        for call in calls {
            if !call.arg_labels(model).unwrap_or_default().of(model).iter().any(|label| Text::from(*label) != Text::EMPTY) {
                return Ok(Some(def));
            }
            let fit = Fit { count: Fit::of_call(run, call).count, ..Fit::bound(run, call) };
            for at in self.overloads_fitting(&fit_defs, &fit, &[]) {
                given = Some(function_def(run, element_of, functions[at], given.as_ref().map(|(_, rest)| rest)));
            }
        }
        let Some((given, rest)) = given else { return Ok(Some(def)) };
        Ok(Some(self.changed_definition((def.name, given.line, given.flags | def.flags & SymbolDef::CLASS_LEVEL), rest)))
    }

    /// What `super.kick(…)` runs: the method of the nearest class above `from` that declares the name and takes such a call,
    /// told by its labels and its count where it has several. `Nothing` where the chain ends without one, so the call is that
    /// of a library class; `Unsaid` where no class above has the name, or the arguments leave more than one.
    // port: src/core/symbol-linker.ts#superChainTarget@b541c1dac20c
    pub(crate) fn super_chain_target(self, from: TypeRef, leaf: Text, call: &CallInfo) -> Res<Told<Hit>> {
        let (run, model) = (self.run, self.run.model());
        // Such a call, read with its arguments, states no label by writing none.
        let binds_here = call.arg_count.is_some() && self.labels_bind(from.file);
        let mut above = self.parent_class_of(from)?;
        let mut seen: Vec<TypeRef> = Vec::new();
        while let Some(class) = above.filter(|class| !seen.contains(class)) {
            seen.push(class);
            let Some(hit) = self.instance_member(class, leaf, None)? else { return Ok(Told::Unsaid) };
            let group = self.overloads_declared(hit);
            let binds = binds_here && self.labels_bind_over(from.file, hit.file, call);
            if group.len() < 2 && !(binds && group.first().is_some_and(|only| !only.params.is_empty())) {
                return Ok(Told::Is(hit));
            }
            let stated = if binds {
                Fit::bound(run, call)
            } else {
                let labels = call.arg_labels(model).filter(|_| !binds_here).map(|labels| labels.of(model).iter().map(|label| Text::from(*label)).collect());
                Fit { labels, ..Fit::default() }
            };
            let count = Fit::of_call(run, call).count;
            if count.is_none() && stated.labels.is_none() {
                return Ok(Told::Unsaid);
            }
            let fit_defs: Vec<FitDef> = group.iter().map(|own| self.fit_def(own)).collect();
            match *self.overloads_fitting(&fit_defs, &Fit { count, ..stated }, &[]) {
                [] => {}
                [only] => return Ok(Told::Is(Hit { line: group[only].line, ..hit })),
                _ => return Ok(Told::Unsaid),
            }
            // A hit with a group has an owner.
            let Some((owner, _)) = self.cut_at_last_dot(hit.symbol) else { return Ok(Told::Unsaid) };
            above = self.parent_class_of(TypeRef { name: owner, file: hit.file })?;
        }
        Ok(if above.is_none() && !seen.is_empty() { Told::Nothing } else { Told::Unsaid })
    }
}
