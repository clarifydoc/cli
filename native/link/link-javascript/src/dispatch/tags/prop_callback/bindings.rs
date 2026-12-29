//! What the users of the components bind the props to.

use super::maps::imported_map;
use super::{is_callback_name, Component};
use crate::components::TagsOf;
use crate::dispatch::children::Viewed;
use crate::dispatch::tags::attribute_function;
use crate::dispatch::tags::modules::{import_of, is_of_the_project, Imported};
use crate::dispatch::tags::scripts::Scripts;
use crate::dispatch::targets::clean_handler;
use js_regex::js_regex;
use link_api::{NotAnswered, NumberTable, Site, Text};
use link_shared::dispatch::functions_of;
use link_shared::only;
use model::{FileAnalysis, FileId, FunctionPropBindingHandlerImport, InteractiveElementInfoElement, PropBindingOrigin, Str};

/// What a tag binds a prop to.
#[derive(Clone, Copy, Debug)]
pub struct Binding {
    /// The file whose function the handler names: that of the tag, or the module that declares the object which the tag hands on.
    pub parent: FileId,
    pub handler: Str,
    /// The function itself, where the facts tell it: an inline function of a template, or the one that `connect(…)` gives the prop.
    pub function: Option<Text>,
    pub import: Option<Imported>,
    pub tag: Site,
}

/// The props of the components in the order in which they are found, with all that is bound to each.
#[derive(Default)]
pub struct Bindings(NumberTable<Component, NumberTable<Text, Vec<Binding>>>);

/// A prop of a tag and what the tag says of it.
struct Bound {
    line: u32,
    component: Str,
    prop: Text,
    handler: Str,
    function: Option<Text>,
    /// Where the component comes from, as the tag says it. The imports of the file are not asked then.
    source: Option<Str>,
    import: Option<Imported>,
    owner: Option<FileId>,
}

impl Bindings {
    pub fn of(scripts: &Scripts) -> Result<Self, NotAnswered> {
        let mut bindings = Bindings::default();
        for parent in scripts.cx.files() {
            bindings.read(scripts, parent)?;
        }
        Ok(bindings)
    }

    pub fn rows(&self) -> &[(Component, NumberTable<Text, Vec<Binding>>)] {
        self.0.rows()
    }

    pub fn bound(&self, component: Component, prop: Text) -> &[Binding] {
        self.0.get(component).and_then(|by_prop| by_prop.get(prop)).map_or(&[], Vec::as_slice)
    }

    fn read<'m>(&mut self, scripts: &Scripts<'_, '_, 'm>, parent: &'m FileAnalysis) -> Result<(), NotAnswered> {
        let (run, model) = (scripts.cx.run, scripts.cx.run.model());
        let elements = parent.interactive_elements.of(model).iter().filter_map(|element| {
            let component = element.component.filter(|_| element.element == InteractiveElementInfoElement::Custom);
            Some((element, model::said(component)?, model::said(element.handler)?, PropOf::event(run.text(element.event))?))
        });
        // A callback that the component got itself and hands on under a name that is none of a callback.
        let renamed = parent.prop_bindings(model).unwrap_or_default().of(model).iter().filter_map(|binding| match binding.origin {
            PropBindingOrigin::Prop(origin) => Some((binding, origin.of(model).name)),
            _ => None,
        });
        let renamed = renamed.filter(|(binding, own)| is_callback_name(run.text(*own)) && !is_callback_name(run.text(binding.prop)));
        let handed = parent.function_props(model).unwrap_or_default().of(model);
        let (mut elements, mut renamed) = (elements.peekable(), renamed.peekable());
        if elements.peek().is_none() && renamed.peek().is_none() && handed.is_empty() {
            return Ok(());
        }

        let tags = scripts.children.tags_of(parent);
        let mut bind = |bound: Bound| self.bind(scripts, parent, &tags, bound);
        for (element, component, handler, prop) in elements {
            let function = prop.in_template.then(|| attribute_function(run, component, element.event, element.line));
            bind(Bound { line: element.line, component, prop: run.texts.keep(&prop.name), handler, function, source: None, import: None, owner: None })?;
        }
        for (binding, own) in renamed {
            let function = creator(scripts, parent, binding.line, run.text(own));
            let prop = binding.prop.into();
            bind(Bound { line: binding.line, component: binding.component, prop, handler: own, function, source: None, import: None, owner: None })?;
        }
        for tag in handed {
            let bound = |prop, handler, import, owner| Bound {
                line: tag.line,
                component: tag.component,
                prop,
                handler,
                function: None,
                source: tag.import_source,
                import,
                owner,
            };
            let Some(map) = tag.map_import else {
                let import = tag.handler_import.map(|import| imported(import.of(model)));
                bind(bound(tag.prop.into(), tag.handler, import, None))?;
                continue;
            };
            let Some((owner, held)) = imported_map(scripts, parent.file_path, map.of(model))? else { continue };
            for held in held {
                let prop = run.texts.keep(&[run.text(tag.prop), ".", held.key].concat());
                bind(bound(prop, held.name, held.import, Some(owner)))?;
            }
        }
        Ok(())
    }

    /// Keeps what is bound, if the component is one of the files.
    fn bind<'m>(
        &mut self,
        scripts: &Scripts<'_, '_, 'm>,
        user: &'m FileAnalysis,
        tags: &TagsOf<'_, 'm, Viewed<'_, '_, 'm>>,
        bound: Bound,
    ) -> Result<(), NotAnswered> {
        let (run, file) = (scripts.cx.run, user.file_path);
        let name = run.text(bound.component);
        let source = match bound.source {
            Some(source) => Some(run.text(source)),
            None => tags.source(name),
        };
        let component = match source.filter(|source| !source.is_empty()) {
            Some(source) => scripts.cx.resolve_seen(source, file)?.map(|child| (child, None)),
            // A component that the file itself declares, beside its user.
            None => {
                let own = scripts.read(file).span(bound.component.into()).filter(|_| name.starts_with(|first: char| first.is_ascii_uppercase()));
                own.map(|own| (file, Some(own.symbol)))
            }
        };
        let Some(component) = component else { return Ok(()) };
        let import = match bound.import {
            None if bound.owner.is_none() && bound.function.is_none() => imported_handler(scripts, user, run.text(bound.handler), bound.line)?,
            told => told,
        };
        let binding =
            Binding { parent: bound.owner.unwrap_or(file), handler: bound.handler, function: bound.function, import, tag: Site { file, line: bound.line } };
        let by_prop = self.0.get_or_set(component, NumberTable::default);
        by_prop.get_or_set(bound.prop, Vec::new).push(binding);
        Ok(())
    }
}

/// The function of another module that a handler names (`onClose={closeBench}`). A parameter or a prop of that name hides the
/// import: it is a prop of the user, who hands it on.
fn imported_handler(scripts: &Scripts, user: &FileAnalysis, handler: &str, line: u32) -> Result<Option<Imported>, NotAnswered> {
    let (run, file) = (scripts.cx.run, user.file_path);
    let Some(name) = clean_handler(handler).filter(|_| !handler.starts_with('<')) else { return Ok(None) };
    if scripts.read(file).prop_of(name, line).is_some() || takes_prop(scripts, user, name) {
        return Ok(None);
    }
    let Some(name) = run.texts.find(name) else { return Ok(None) };
    import_of(run, file, name, |import| is_of_the_project(scripts, import))
}

/// Whether a component of the file takes a prop under its own name: it declares the prop, hands it on as one, or takes it out of its
/// first parameter.
// port: src/extractors/plugins/javascript/dispatch.ts#takesProp@e5dd7af5e09c
pub fn takes_prop(scripts: &Scripts, file: &FileAnalysis, name: &str) -> bool {
    let (run, model) = (scripts.cx.run, scripts.cx.run.model());
    let hands_on = |binding: &model::PropBinding| matches!(binding.origin, PropBindingOrigin::Prop(origin) if run.text(origin.of(model).name) == name);
    declares_prop(scripts, file, name)
        || file.prop_bindings(model).unwrap_or_default().of(model).iter().any(hands_on)
        || scripts.read(file.file_path).destructures(name)
}

/// Whether the component of the file declares a prop (`defineProps`).
pub fn declares_prop(scripts: &Scripts, file: &FileAnalysis, name: &str) -> bool {
    let (run, model) = (scripts.cx.run, scripts.cx.run.model());
    file.declared_props(model).unwrap_or_default().of(model).iter().any(|prop| run.text(*prop) == name)
}

/// The function that `connect(…)` gives a prop which a tag hands on: the only function of the file for that prop (`mapToProps.onFollow`)
/// that a function around the tag calls in the line of the tag.
fn creator<'m>(scripts: &Scripts<'_, '_, 'm>, parent: &'m FileAnalysis, line: u32, prop: &str) -> Option<Text> {
    let (run, model) = (scripts.cx.run, scripts.cx.run.model());
    let around = functions_of(run, parent).map(|(_, function)| function).filter(|function| (function.line..=function.end_line).contains(&line));
    let calls = around.flat_map(|function| function.calls.of(model)).filter(|call| call.line == line && call.passed(model).is_none() && call.read.is_none());
    let called: Vec<Text> = calls.map(|call| call.name.into()).collect();
    let gives = |symbol: Text| run.texts.get(symbol).strip_suffix(prop).is_some_and(|before| before.ends_with('.'));
    only(scripts.read(parent.file_path).spans.iter().map(|span| span.symbol).filter(|symbol| called.contains(symbol) && gives(*symbol)))
}

fn imported(import: &FunctionPropBindingHandlerImport) -> Imported {
    Imported { source: import.source, name: import.name.into() }
}

/// The prop that an attribute of a tag stands for.
pub struct PropOf {
    name: String,
    /// The attribute is one of a Vue template, whose inline function has a name made of the attribute and its line.
    in_template: bool,
}

impl PropOf {
    /// `onSave` is a prop as it is. Vue's `:update-club` is `updateClub`, `:options.onClick` is `options.onClick`, and the listener
    /// `@save-club.once` is the prop `onSaveClub`. All else is no function in a prop.
    // port: src/extractors/plugins/javascript/dispatch.ts#listenerProp@ff9176e81ea1
    pub fn event(event: &str) -> Option<Self> {
        let name = if js_regex!(r"^:[a-zA-Z][\w-]*(?:\.[A-Za-z_$][\w$]*)*$").test(event) {
            let (prop, member) = event[1..].split_at(event[1..].find('.').unwrap_or(event.len() - 1));
            [&camel_prop(prop), member].concat()
        } else if js_regex!(r"^@[a-zA-Z][\w-]*(?:\.[\w-]+)*$").test(event) {
            let name = camel_prop(event[1..].split('.').next().unwrap_or_default());
            ["on", &name[..1].to_ascii_uppercase(), &name[1..]].concat()
        } else {
            return is_callback_name(event).then(|| PropOf { name: event.to_owned(), in_template: false });
        };
        Some(PropOf { name, in_template: true })
    }
}

/// The name that a script has for a prop of a template: `update-club` is `updateClub`.
// port: src/extractors/plugins/javascript/dispatch.ts#camelProp@b619d2714bd5
fn camel_prop(prop: &str) -> String {
    js_regex!(r"-([a-z\d])", "g").replace_with(prop, |dash| dash.as_str()[1..].to_ascii_uppercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_prop_of_an_attribute() {
        let prop = |event: &str| PropOf::event(event).map(|prop| (prop.name, prop.in_template));
        let of = |name: &str, in_template| Some((name.to_owned(), in_template));
        assert_eq!(prop("onSaveClub"), of("onSaveClub", false));
        assert_eq!(prop(":update-club-2nd-x"), of("updateClub2ndX", true));
        assert_eq!(prop(":table-options.on$Click.run"), of("tableOptions.on$Click.run", true));
        assert_eq!(prop("@save-club.once.prevent"), of("onSaveClub", true));
        assert_eq!(prop("@s"), of("onS", true));
        assert_eq!(["click", "onsave", "once", "on-save", ":", ":a.b-c", ":2nd", "@", "@save.", "@update:club", "v-on"].map(prop), [const { None }; 11]);
    }
}
