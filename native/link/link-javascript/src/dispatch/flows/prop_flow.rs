//! `prop-flow`: what the value of a prop reaches in the component that takes it.
//!
//! - A function that writes what is bound to a prop (`passedQuery.value = name`) runs the callbacks of the child that watch it.
//! - A call through a prop (`props.api.load()`) runs the member of the value that every user of the component hands down.
//! - A callback that has the lines of a function of its own is run by the function that registers it.

use super::typed_values::{functions_of, home_of, Declares, Stated, TypedValue};
use super::{inferred, names, Code};
use crate::dispatch::children::Children;
use js_regex::js_regex;
use link_api::{Cached, NotAnswered, NumberMap, NumberSet, Res, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use link_shared::{destructured_props, is_identifier, only};
use model::{said, CallInfo, FileAnalysis, FileId, FunctionInfo, PropFlowsBindings};

/// A tag of a user that binds a prop.
#[derive(Clone, Copy)]
struct Binding<'m> {
    user: &'m FileAnalysis,
    bound: &'m PropFlowsBindings,
}

/// What the tags of a component bind to each of its props, in the order of the files.
type ByProp<'m> = NumberMap<Text, Vec<Binding<'m>>>;

/// A component that is a function, with the tags that render it.
struct Rendered<'m> {
    file: &'m FileAnalysis,
    function: &'m FunctionInfo,
    /// How many tags there are: a prop is typed only where each of them binds it.
    tags: usize,
    /// A tag hands down props that it does not name.
    is_spread: bool,
    by_prop: ByProp<'m>,
}

/// The components that tags with bindings stand for.
#[derive(Default)]
struct Bound<'m> {
    /// Those that are a file.
    files: NumberMap<FileId, ByProp<'m>>,
    /// Those that are a function, in the order in which they are found.
    functions: Vec<Rendered<'m>>,
}

/// The links, each once.
struct Links<'c, 'r, 'm> {
    cx: &'c DispatchCx<'r, 'm>,
    links: Vec<DispatchLink>,
    seen: NumberSet<(Spot, Text, (FileId, Text))>,
}

/// The links of `prop-flow`.
// port: src/extractors/plugins/javascript/prop-flows.ts#JsPropFlowResolver.resolve@7ec1da7213cf
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let model = cx.run.model();
    let mut links = Links { cx, links: Vec::new(), seen: NumberSet::default() };
    for file in cx.files() {
        for watcher in watchers_of(cx, file) {
            let Some(registered) = watcher.registered_by.map(|by| by.of(model)) else { continue };
            let line = functions_of(cx.run, file, watcher.function.into()).next().map_or(watcher.line, |function| function.line);
            let source = Spot { file: file.file_path, symbol: registered.function.into(), line: watcher.line };
            links.push(source, registered.hook.into(), Spot { file: file.file_path, symbol: watcher.function.into(), line });
        }
    }
    if !cx.files().any(|file| !bindings_of(cx, file).is_empty()) {
        return Ok(links.links);
    }
    let bound = Bound::of(cx)?;
    for component in &bound.functions {
        links.of_function(component)?;
    }
    for child in cx.files() {
        let Some(by_prop) = bound.files.get(&child.file_path) else { continue };
        links.of_writes(child, by_prop);
        links.of_file(child, by_prop)?;
    }
    Ok(links.links)
}

fn watchers_of<'m>(cx: &DispatchCx<'_, 'm>, file: &FileAnalysis) -> &'m [model::PropFlowsWatchers] {
    let model = cx.run.model();
    file.prop_flows.and_then(|flows| flows.of(model).watchers).unwrap_or_default().of(model)
}

fn bindings_of<'m>(cx: &DispatchCx<'_, 'm>, file: &FileAnalysis) -> &'m [PropFlowsBindings] {
    let model = cx.run.model();
    file.prop_flows.and_then(|flows| flows.of(model).bindings).unwrap_or_default().of(model)
}

fn is_page(cx: &DispatchCx, file: &FileAnalysis) -> bool {
    cx.run.path(file.file_path).ends_with(".vue")
}

impl<'m> Bound<'m> {
    /// The tag of a page names a file, that of a script a function.
    // port: src/extractors/plugins/javascript/prop-flows.ts#childFileOf@5cafc38c0bbc
    fn of(cx: &DispatchCx<'_, 'm>) -> Result<Self, NotAnswered> {
        let run = cx.run;
        let mut bound = Bound::default();
        let mut places: NumberMap<(FileId, Text), usize> = NumberMap::default();
        let children = Children::of(cx)?;
        for user in cx.files() {
            let bindings = bindings_of(cx, user);
            if bindings.is_empty() {
                continue;
            }
            if is_page(cx, user) {
                let tags = children.tags_of(user);
                for binding in bindings {
                    let Some(child) = tags.child(run.text(binding.component))?.filter(|child| *child != user.file_path) else { continue };
                    bound.files.entry(child).or_default().entry(binding.prop.into()).or_default().push(Binding { user, bound: binding });
                }
                continue;
            }
            for binding in bindings {
                let Some((file, name)) = home_of(cx, user, binding.component.into(), Declares::Function)? else { continue };
                let file = run.analysis(file);
                let Some(function) = only(functions_of(run, file, name)) else { continue };
                let place = *places.entry((file.file_path, name)).or_insert(bound.functions.len());
                if place == bound.functions.len() {
                    bound.functions.push(Rendered { file, function, tags: 0, is_spread: false, by_prop: NumberMap::default() });
                }
                let component = &mut bound.functions[place];
                match run.text(binding.prop) {
                    "*" => component.tags += 1,
                    "..." => component.is_spread = true,
                    _ => component.by_prop.entry(binding.prop.into()).or_default().push(Binding { user, bound: binding }),
                }
            }
        }
        Ok(bound)
    }
}

/// The type of a prop: what all bindings of it agree on.
fn type_of<'m>(cx: &DispatchCx<'_, 'm>, bindings: &[Binding<'m>]) -> Result<Option<TypedValue<'m>>, NotAnswered> {
    TypedValue::agreed(bindings.iter().map(|Binding { user, bound }| {
        let stated = match bound.state.map(|state| state.of(cx.run.model())) {
            Some(state) => Stated::State { r#type: state.r#type, factory: state.factory },
            None => Stated::Local { name: bound.local, within: said(bound.function) },
        };
        TypedValue::of(cx, user, stated)
    }))
}

impl<'m> Links<'_, '_, 'm> {
    fn push(&mut self, source: Spot, call_name: Text, target: Spot) {
        if self.seen.insert((source, call_name, (target.file, target.symbol))) {
            self.links.push(inferred(source, call_name, target));
        }
    }

    /// The calls through the props of a component that is a function. It takes them as a parameter: apart (`{ api }`,
    /// `{ api: client }`), or whole and reads `props.api.load()`.
    fn of_function(&mut self, component: &Rendered<'m>) -> Result<(), NotAnswered> {
        let (cx, run, model) = (self.cx, self.cx.run, self.cx.run.model());
        if component.is_spread {
            return Ok(());
        }
        let pattern = component.function.params.of(model).first().map_or("", |param| run.text(param.name));
        // Each prop with the local that it binds. Of two that bind one local the last counts.
        let mut locals = destructured_props(pattern);
        locals.reverse();
        locals.retain(|(_, local)| local.is_some_and(|local| !local.is_empty()));
        let whole = Some(pattern).filter(|pattern| is_identifier(pattern));
        if locals.is_empty() && whole.is_none() {
            return Ok(());
        }
        let types = Cached::default();
        let type_of_prop = |prop: &str| {
            let Some(prop) = run.texts.find(prop) else { return Ok(None) };
            types.get_or_try(prop, || match component.by_prop.get(&prop) {
                Some(bindings) if bindings.len() == component.tags => type_of(cx, bindings),
                _ => Ok(None),
            })
        };
        for function in component.file.functions.of(model) {
            if function.line < component.function.line || function.end_line > component.function.end_line {
                continue;
            }
            let hides = |name: &str| !std::ptr::eq(function, component.function) && function.params.of(model).iter().any(|param| run.text(param.name) == name);
            for call in function.calls.of(model) {
                if call.bound_locally(model).is_some() {
                    continue;
                }
                let mut parts = run.text(call.name).split('.');
                let (head, second, third) = (parts.next().unwrap_or(""), parts.next(), parts.next());
                let through = match (second, third, parts.next()) {
                    (Some(member), None, _) => locals.iter().find(|(_, local)| *local == Some(head)).map(|(prop, _)| (*prop, member)),
                    (Some(prop), Some(member), None) => whole.filter(|whole| *whole == head).map(|_| (prop, member)),
                    _ => None,
                };
                let Some((prop, member)) = through.filter(|_| !hides(head)) else { continue };
                let source = Spot { file: component.file.file_path, symbol: function.name.into(), line: call.line };
                self.of_call(source, call, type_of_prop(prop)?, member);
            }
        }
        Ok(())
    }

    /// The writes of what the users bind to a prop, to each callback of the child that watches it.
    fn of_writes(&mut self, child: &'m FileAnalysis, by_prop: &ByProp<'m>) {
        let (run, model) = (self.cx.run, self.cx.run.model());
        for watcher in watchers_of(self.cx, child) {
            let Some(function) = functions_of(run, child, watcher.function.into()).next() else { continue };
            let target = Spot { file: child.file_path, symbol: watcher.function.into(), line: function.line };
            for Binding { user, bound } in by_prop.get(&watcher.prop.into()).into_iter().flatten() {
                for write in bound.writes.of(model) {
                    self.push(Spot { file: user.file_path, symbol: write.function.into(), line: write.line }, write.spelling.into(), target);
                }
            }
        }
    }

    /// The calls through the props of a component that is a file: `props.api.load()` with what `defineProps` gives, and
    /// `api.load()`, which only the markup can say, unless the script has a name of its own for it.
    fn of_file(&mut self, child: &'m FileAnalysis, by_prop: &ByProp<'m>) -> Result<(), NotAnswered> {
        let (cx, run, model) = (self.cx, self.cx.run, self.cx.run.model());
        let functions = child.functions.of(model).iter();
        let locals = || functions.clone().flat_map(|function| function.local_types.unwrap_or_default().of(model));
        let holds_props = |from: &str| js_regex!(r"^(?:withDefaults\(\s*)?defineProps\b").test(from);
        let whole: Vec<&str> = locals().filter(|local| local.from.is_some_and(|from| holds_props(run.text(from)))).map(|local| run.text(local.name)).collect();
        let is_own = |name| functions.clone().any(|function| function.name == name) || locals().any(|local| local.name == name);
        let declared = child.declared_props(model).filter(|_| is_page(cx, child)).unwrap_or_default().of(model);
        let bare: Vec<&str> = declared.iter().filter(|name| !is_own(**name)).map(|name| run.text(*name)).collect();
        if whole.is_empty() && bare.is_empty() {
            return Ok(());
        }
        let types = Cached::default();
        let type_of_prop = |prop: &str| {
            let Some(prop) = run.texts.find(prop) else { return Ok(None) };
            types.get_or_try(prop, || by_prop.get(&prop).map_or(Ok(None), |bindings| type_of(cx, bindings)))
        };
        for code in Code::all_of(run, child) {
            for call in code.function.calls.of(model) {
                if call.bound_locally(model).is_some() {
                    continue;
                }
                let name = run.text(call.name);
                let through_whole = names(name).filter(|[head, _, _]| whole.contains(head)).map(|[_, prop, member]| (prop, member));
                let through = through_whole.or_else(|| names(name).filter(|[prop, _]| bare.contains(prop)).map(|[prop, member]| (prop, member)));
                let Some((prop, member)) = through else { continue };
                if let Some(value) = type_of_prop(prop)? {
                    let source = Spot { file: child.file_path, symbol: code.symbol(run), line: call.line };
                    self.of_call(source, call, Some(value), member);
                }
            }
        }
        Ok(())
    }

    /// The link of a call through a prop to the member of its value.
    fn of_call(&mut self, source: Spot, call: &CallInfo, value: Option<TypedValue<'m>>, member: &str) {
        if let Some(target) = value.and_then(|value| value.member(self.cx, member)) {
            self.push(source, call.name.into(), target);
        }
    }
}
