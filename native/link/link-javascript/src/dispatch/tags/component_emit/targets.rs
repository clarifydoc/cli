//! The functions that an event of a component reaches.

use super::bindings::{Binding, Bindings};
use crate::components::tag_key;
use crate::dispatch::tags::is_script_name;
use crate::dispatch::tags::markup::{emitted_names, only_emits, output_emitted};
use crate::dispatch::tags::modules::module_of_type;
use crate::dispatch::tags::scripts::Scripts;
use crate::dispatch::targets::{clean_handler, drilled, Target};
use js_regex::js_regex;
use link_api::{NotAnswered, Text};
use link_shared::dispatch::{Spot, Usage};
use model::{trim, FileAnalysis, FileId, Str};

/// How many components up an event is followed that a user passes on as one of its own.
const MAX_PASSED_ON: u32 = 4;

/// The handlers that the users bind to an event, each with the tags that bind it. A user that passes the event on
/// (`@save="(car) => $emit('save', car)"`) reaches what its own users bind. Of the bindings of the event itself only those that `counts`
/// lets through are asked.
pub fn targets_of<'m>(
    scripts: &Scripts<'_, '_, 'm>,
    bindings: &Bindings<'m>,
    event: (FileId, Text),
    counts: &dyn Fn(&Binding<'m>) -> bool,
) -> Result<Vec<Target>, NotAnswered> {
    let mut walk = Walk { scripts, bindings, seen: Vec::new(), targets: Vec::new() };
    walk.follow(event, 0, counts, None)?;
    Ok(walk.targets)
}

struct Walk<'q, 'c, 'r, 'm> {
    scripts: &'q Scripts<'c, 'r, 'm>,
    bindings: &'q Bindings<'m>,
    /// Of the whole question, not only of the way to an event.
    seen: Vec<(FileId, Text)>,
    targets: Vec<Target>,
}

impl<'m> Walk<'_, '_, '_, 'm> {
    fn follow(&mut self, event: (FileId, Text), depth: u32, counts: &dyn Fn(&Binding<'m>) -> bool, via: Option<&Usage>) -> Result<(), NotAnswered> {
        if depth > MAX_PASSED_ON || self.seen.contains(&event) {
            return Ok(());
        }
        self.seen.push(event);
        let run = self.scripts.cx.run;
        for binding in self.bindings.bound(event.0, event.1).unwrap_or_default().iter().filter(|binding| counts(binding)) {
            let parent = binding.parent.file_path;
            let usage = drilled(via, parent, binding.line);
            let handler = trim(run.text(binding.handler));
            let passed_on = if binding.is_output { output_emitted(handler).into_iter().collect() } else { emitted_names(handler) };
            // An event that is passed on twice is seen the second time.
            for event in passed_on.iter().filter_map(|name| run.texts.find(&tag_key(name))) {
                self.follow((parent, event), depth + 1, &|_| true, Some(&usage))?;
            }
            if if binding.is_output { !passed_on.is_empty() } else { only_emits(handler) } {
                continue;
            }
            let script = self.scripts.read(parent);
            let target = |at: Spot| Target { at, usage: Some(vec![usage.clone()]) };
            if let Some(function) = binding.function.and_then(|name| script.span(name)) {
                self.targets.push(target(function.at(parent)));
                continue;
            }
            for handler in [binding.handler].iter().chain(binding.calls) {
                let Some(name) = clean_handler(run.text(*handler)) else { continue };
                if let Some(function) = script.function_named(name) {
                    self.targets.push(target(function.at(parent)));
                } else if let Some(method) = self.method_of_field(binding, *handler)? {
                    self.targets.push(target(method));
                }
            }
        }
        Ok(())
    }

    /// The method that an output of Angular names on a field with a type (`(dismissed)="transferStore.dismiss"`).
    fn method_of_field(&self, binding: &Binding, handler: Str) -> Result<Option<Spot>, NotAnswered> {
        if binding.is_output {
            field_method(self.scripts, binding.parent, self.scripts.cx.run.text(handler))
        } else {
            Ok(None)
        }
    }
}

/// The method of a field or of a parameter of the constructor, whose class the file declares or imports by its name. A field without a
/// type names nothing.
// port: src/extractors/plugins/javascript/dispatch.ts#fieldMethod@e49d8ca967c6
fn field_method(scripts: &Scripts, parent: &FileAnalysis, handler: &str) -> Result<Option<Spot>, NotAnswered> {
    let (run, model) = (scripts.cx.run, scripts.cx.run.model());
    let Some(named) = js_regex!(r"^(?:this\.)?([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)$").exec(trim(handler), 0) else { return Ok(None) };
    let (field, method) = (named.get(1).unwrap_or_default(), named.get(2).unwrap_or_default());
    // The first of the name counts, also where it has no type and the constructor of the class is then asked.
    let type_of = |class: &model::ClassInfo| {
        let property = class.properties.of(model).iter().find(|property| run.text(property.name) == field);
        property.and_then(|property| property.r#type).or_else(|| {
            let constructor = class.methods.of(model).iter().find(|method| run.text(method.name) == "constructor")?;
            constructor.params.of(model).iter().find(|param| run.text(param.name) == field)?.r#type
        })
    };
    let Some(owner) = parent.classes.of(model).iter().find_map(type_of).filter(|owner| is_script_name(run.text(*owner))) else { return Ok(None) };
    let Some(module) = module_of_type(scripts, parent, owner.into())? else { return Ok(None) };
    // It may be a function whose whole name is that, and then no fact holds the word behind the dot alone.
    let method = run.texts.keep(&[run.text(owner), ".", method].concat());
    Ok(scripts.read(module).span(method).map(|method| method.at(module)))
}
