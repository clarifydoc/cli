//! The functions that a prop of a component stands for.

use super::bindings::{takes_prop, Binding, Bindings};
use super::{is_callback_name, Component};
use crate::dispatch::tags::modules::{behind_exports, Imported};
use crate::dispatch::tags::scripts::{functions_of, Scripts};
use crate::dispatch::targets::{clean_handler, distinct_targets, drilled, innermost_at, Target};
use js_regex::js_regex;
use link_api::{NotAnswered, Text};
use link_shared::dispatch::{Spot, Usage};
use link_shared::only;
use model::{CallInfo, FileId, FunctionInfo, FunctionInfoReturnedMembersKind};

/// How many components up a prop is followed that a user hands on from its own.
const MAX_HANDED_ON: u32 = 4;

/// How many mixins a mixin is followed through.
const MAX_MIXINS: u32 = 3;

/// The functions that the users bind the prop to, each with the tags that bind it. A user that hands on a prop of its own hands on what
/// its own users bind.
pub fn targets_of(scripts: &Scripts, bindings: &Bindings, component: Component, prop: Text) -> Result<Vec<Target>, NotAnswered> {
    Walk { scripts, bindings, seen: Vec::new() }.follow(component, prop, 0, None)
}

struct Walk<'q, 'c, 'r, 'm> {
    scripts: &'q Scripts<'c, 'r, 'm>,
    bindings: &'q Bindings,
    /// Of the whole question, not only of the way to a prop.
    seen: Vec<(Component, Text)>,
}

impl Walk<'_, '_, '_, '_> {
    fn follow(&mut self, component: Component, prop: Text, depth: u32, via: Option<&Usage>) -> Result<Vec<Target>, NotAnswered> {
        if depth > MAX_HANDED_ON || self.seen.contains(&(component, prop)) {
            return Ok(Vec::new());
        }
        self.seen.push((component, prop));
        let mut targets = Vec::new();
        for binding in self.bindings.bound(component, prop) {
            let usage = drilled(via, binding.tag.file, binding.tag.line);
            if let Some(at) = self.function_of(binding)? {
                targets.push(Target { at, usage: Some(vec![usage]) });
            } else if let Some(handed) = self.handed_on(binding) {
                targets.extend(self.follow((binding.parent, None), handed, depth + 1, Some(&usage))?);
            }
        }
        Ok(distinct_targets(targets))
    }

    /// The function that a binding names. The user's own one comes before that of an import, of a mixin and of what a function
    /// returned.
    fn function_of(&self, binding: &Binding) -> Result<Option<Spot>, NotAnswered> {
        let (parent, handler) = (binding.parent, binding.handler);
        let run = self.scripts.cx.run;
        let (written, script) = (run.text(handler), self.scripts.read(parent));
        // A function that stands in the options of a script is one of its own (`<ConfirmBox:onConfirm@17>`).
        let inline = written.starts_with('<').then(|| Text::from(handler));
        if let Some(own) = binding.function.and_then(|name| script.span(name)).or_else(|| script.span(inline?)) {
            return Ok(Some(own.at(parent)));
        }
        let Some(name) = clean_handler(written) else { return Ok(None) };
        let is_named = |symbol: &str| symbol.strip_suffix(name).is_some_and(|before| before.is_empty() || before.ends_with('.'));
        if let Some(own) = script.spans.iter().find(|span| is_named(run.texts.get(span.symbol)) && !script.is_signature(span.symbol)) {
            return Ok(Some(own.at(parent)));
        }
        let name = run.texts.keep(name);
        if let Some(member) = self.of_mixins(parent, name)? {
            return Ok(Some(member));
        }
        let imported = binding.import.map_or(Ok(None), |import| self.of_import(parent, import))?;
        imported.map_or_else(|| self.of_factory(parent, name, binding.tag.line), |imported| Ok(Some(imported)))
    }

    /// The prop of the user that a binding hands on, under the name by which the user takes it (`{ onRelease: release }`).
    fn handed_on(&self, binding: &Binding) -> Option<Text> {
        let run = self.scripts.cx.run;
        let name = clean_handler(run.text(binding.handler))?;
        let own = self.scripts.read(binding.parent).prop_of(name, binding.tag.line);
        let handed = own.or_else(|| Some(name).filter(|name| is_callback_name(name) || takes_prop(self.scripts, run.analysis(binding.parent), name)))?;
        run.texts.find(handed)
    }

    /// The one function of a name that the mixins of a file have (`mixins: [stadiumActions]`), and theirs, a few levels down.
    fn of_mixins(&self, file: FileId, name: Text) -> Result<Option<Spot>, NotAnswered> {
        let mut found = Vec::new();
        self.add_of_mixins(name, &mut vec![file], &mut found)?;
        Ok(only(found))
    }

    /// `way` leads from the file that was asked for to the one that is looked at.
    fn add_of_mixins(&self, name: Text, way: &mut Vec<FileId>, found: &mut Vec<Spot>) -> Result<(), NotAnswered> {
        let (run, model) = (self.scripts.cx.run, self.scripts.cx.run.model());
        let from = *way.last().expect("a way begins somewhere");
        for scope in run.imports_of(from).iter().filter_map(|import| import.in_scope) {
            let scope = scope.of(model);
            if scope.names.is_some_and(|names| !names.of(model).iter().any(|listed| *listed == name)) {
                continue;
            }
            let Some(mixin) = self.scripts.module(run.text(scope.module), from)?.filter(|file| !way.contains(file)) else { continue };
            if let Some(span) = self.scripts.read(mixin).span(name) {
                if !found.iter().any(|known| known.file == mixin) {
                    found.push(span.at(mixin));
                }
            } else if way.len() <= MAX_MIXINS as usize {
                way.push(mixin);
                self.add_of_mixins(name, way, found)?;
                way.pop();
            }
        }
        Ok(())
    }

    fn of_import(&self, file: FileId, import: Imported) -> Result<Option<Spot>, NotAnswered> {
        let module = self.scripts.module(self.scripts.cx.run.text(import.source), file)?;
        Ok(module.and_then(|module| Some(self.scripts.read(module).span(import.name)?.at(module))))
    }

    /// A handler that a user took from what a function of the project returns (`const { release } = useSquadActions()`): the function
    /// that this one returns there. The user's own call of the name tells the function, its module and the member. Several such
    /// functions around the line name none.
    fn of_factory(&self, file: FileId, name: Text, line: u32) -> Result<Option<Spot>, NotAnswered> {
        let (run, model) = (self.scripts.cx.run, self.scripts.cx.run.model());
        let mut source = None;
        for function in functions_of(run, run.analysis(file)).filter(|function| (function.line..=function.end_line).contains(&line)) {
            for call in function.calls.of(model).iter().filter(|call| call.name == name) {
                let (Some(target), Some(via)) = (model::said(call.target), model::said(call.via(model))) else { continue };
                let told = (target, via, call.member.map_or(name, Text::from));
                if source.is_some_and(|known| known != told) {
                    return Ok(None);
                }
                source = Some(told);
            }
        }
        let Some((target, via, member)) = source else { return Ok(None) };
        let declared = |module: FileId, name: Text| {
            let function = run.analysis(module).functions.of(model).iter().find(|function| function.name == name)?;
            Some((module, function))
        };
        let Some((module, factory)) = behind_exports(self.scripts, (target, file), via.into(), &declared)? else { return Ok(None) };
        let Some(returned) = factory.returned_members(model) else { return Ok(self.of_context(module, factory, member)) };
        let Some(returned) = returned.of(model).iter().find(|returned| returned.key == member) else { return Ok(None) };
        if returned.kind != FunctionInfoReturnedMembersKind::Function {
            return Ok(None);
        }
        let local = Text::from(returned.local.unwrap_or(returned.key));
        let inside = self.scripts.read(module).spans.iter().filter(|span| span.symbol == local && (factory.line..=factory.end_line).contains(&span.line));
        Ok(only(inside).map(|span| span.at(module)))
    }

    /// The function that a hook takes from a context of React (`const useSquad = () => useContext(SquadContext)`): the one of that name
    /// inside the component of the hook's module which provides the context (`<SquadContext.Provider value={…}>`).
    fn of_context(&self, file: FileId, hook: &FunctionInfo, member: Text) -> Option<Spot> {
        let (run, model) = (self.scripts.cx.run, self.scripts.cx.run.model());
        let reads_context = |text: &str| text.strip_prefix("React.").unwrap_or(text) == "useContext";
        let returned = only(hook.returned_from(model)?.of(model))?;
        run.text(*returned).strip_suffix("()").filter(|name| reads_context(name))?;
        let context = |call: &CallInfo| {
            let context = run.text(*only(call.args(model)?.of(model))?);
            (reads_context(run.text(call.name)) && js_regex!(r"^[A-Za-z_$][\w$]*$").test(context)).then_some(context)
        };
        let tag = [only(hook.calls.of(model).iter().filter_map(context))?, ".Provider"].concat();
        let provider = only(self.scripts.children.components(run.analysis(file)).filter(|component| run.text(component.info.name) == tag))?;
        let spans = &self.scripts.read(file).spans;
        let host = innermost_at(spans, provider.info.line)?;
        Some(only(spans.iter().filter(|span| span.symbol == member && span.line > host.line && span.end_line <= host.end_line))?.at(file))
    }
}
