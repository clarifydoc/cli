//! Where a component calls a function that it got in a prop.

use super::bindings::declares_prop;
use super::{is_callback_name, Component};
use crate::dispatch::tags::scripts::{functions_of, Script, Scripts, TEMPLATE};
use crate::dispatch::targets::{clean_handler, Span};
use crate::prop_values::at_key;
use link_api::{Run, Text};
use link_shared::dispatch::Spot;
use link_shared::written::first_part;
use model::{trim, FileAnalysis, InteractiveElementInfo};

/// A question about one prop of one component. A prop can be a member of an object that is handed on (`table.nextPage`).
pub struct PropCalls<'q, 'r, 'm> {
    run: &'q Run<'m>,
    script: &'q Script<'r, 'm>,
    file: &'m FileAnalysis,
    /// Where the component stands, if it has no file of its own.
    within: Option<Span>,
    prop: &'q str,
    /// The prop itself: `table`.
    head: &'q str,
    /// What is called of it, with the dot, or nothing: `.nextPage`.
    member: &'q str,
    /// The prop is the element of an array: `pair.1` is what the array pattern `{ pair: [first, second] }` binds second. With what
    /// follows it.
    element: Option<(usize, &'q str)>,
    /// A call of the prop's bare name is one of the prop, though no pattern binds it: the name is that of a callback, or the component
    /// declares it. Any other name can be a function in the scope.
    by_name: bool,
}

impl<'q, 'r, 'm> PropCalls<'q, 'r, 'm> {
    pub fn of(scripts: &'q Scripts<'_, 'r, 'm>, (file, name): Component, prop: &'q str) -> Self {
        let (run, script) = (scripts.cx.run, scripts.read(file));
        let (path, file) = (run.path(file), run.analysis(file));
        let (head, member) = prop.split_at(prop.find('.').unwrap_or(prop.len()));
        PropCalls {
            run,
            script,
            file,
            within: name.and_then(|name| script.span(name)),
            prop,
            head,
            member,
            element: element(member),
            by_name: is_callback_name(prop) || path.ends_with(".vue") || declares_prop(scripts, file, head),
        }
    }

    /// The calls of the prop, one for each line of a function, with the name that they call. Where no function calls it, the first
    /// element of the markup that has the prop as its handler.
    pub fn callers(&self) -> Vec<(Spot, Text)> {
        let model = self.run.model();
        let whole = ["props.", "this.props.", "this."].map(|owner| [owner, self.prop].concat());
        let mut callers = Vec::new();
        for (function, span) in functions_of(self.run, self.file).zip(&self.script.spans) {
            if self.within.is_some_and(|within| function.line < within.line || function.line > within.end_line) {
                continue;
            }
            let first = callers.len();
            for call in function.calls.of(model) {
                let lines = &callers[first..];
                if call.passed(model).is_some() || call.read.is_some() || lines.iter().any(|(known, _): &(Spot, Text)| known.line == call.line) {
                    continue;
                }
                let name = self.run.text(call.name);
                if whole.iter().any(|whole| whole == name) || self.is_call(name, call.line) {
                    callers.push((Spot { line: call.line, ..span.at(self.file.file_path) }, call.name.into()));
                }
            }
        }
        if callers.is_empty() {
            callers.extend(self.in_markup());
        }
        callers
    }

    /// Whether the name that a line calls is the prop, as the component takes it there.
    fn is_call(&self, name: &str, line: u32) -> bool {
        if let Some((index, rest)) = self.element {
            return self.script.element_local_of(self.head, index, line).is_some_and(|local| is_joined(name, local, rest));
        }
        let local = self.script.local_of(self.head, line);
        // Svelte: `let { onClose: close } = $props()` is called as `close`.
        if let Some(renamed) = self.renamed(self.head).filter(|renamed| local.is_none() && !renamed.is_empty()) {
            return is_joined(name, renamed, self.member);
        }
        if !self.member.is_empty() && self.is_of_an_element(name, local.flatten(), line) {
            return true;
        }
        if let Some(local) = local {
            return local.is_some_and(|local| is_joined(name, local, self.member));
        }
        // All props that the pattern does not name: `others.table.nextPage()`.
        match self.script.rest_of(line).and_then(|rest| name.strip_prefix(rest)?.strip_prefix('.')) {
            Some(prop) => prop == self.prop,
            None => name == self.prop && self.by_name,
        }
    }

    /// Whether a name is the member of an element of the prop, in a function that runs for each of them:
    /// `actions.map((action) => action.run())`.
    // port: src/extractors/plugins/javascript/dispatch.ts#propElementsOf@064f2efad5ff
    fn is_of_an_element(&self, name: &str, local: Option<&str>, line: u32) -> bool {
        let model = self.run.model();
        let is_prop = |source: &str| match local {
            Some(local) => source == local,
            None => source.strip_prefix("this.").unwrap_or(source).strip_prefix("props.") == Some(self.head),
        };
        self.file.prop_elements(model).unwrap_or_default().of(model).iter().any(|element| {
            (element.line..=element.end_line).contains(&line)
                && is_prop(self.run.text(element.source))
                && is_joined(name, self.run.text(element.local), self.member)
        })
    }

    /// The first element of the markup with the prop as its handler, and the name that it calls.
    fn in_markup(&self) -> Option<(Spot, Text)> {
        let element = self.file.interactive_elements.of(self.run.model()).iter().find(|element| self.is_handled_by(element))?;
        let handler = clean_handler(self.run.text(element.handler?))?;
        let name = match model::said(element.handler_object).filter(|_| !self.member.is_empty()) {
            Some(object) => self.run.texts.keep(&[self.run.text(object), ".", handler].concat()),
            None => self.run.texts.keep(handler),
        };
        Some((Spot { file: self.file.file_path, symbol: self.run.texts.keep(TEMPLATE), line: element.line }, name))
    }

    fn is_handled_by(&self, element: &InteractiveElementInfo) -> bool {
        let (run, model, line) = (self.run, self.run.model(), element.line);
        if self.within.is_some_and(|within| line < within.line || line > within.end_line) {
            return false;
        }
        let Some(written) = element.handler.map(|handler| run.text(handler)) else { return false };
        let Some(handler) = clean_handler(written) else { return false };
        // The markup of Svelte is the component's own.
        if run.path(self.file.file_path).ends_with(".svelte") {
            return handler == self.renamed(self.prop).unwrap_or(self.prop);
        }
        if !self.member.is_empty() {
            // `x.run()` in a loop `v-for="x in extra"` over the prop.
            let called = trim(first_part(written, '('));
            let is_element = |scope: &model::InteractiveElementInfoScope| {
                scope.from_prop.is_some_and(|prop| run.text(prop) == self.head) && is_joined(called, run.text(scope.name), self.member)
            };
            if element.scope.unwrap_or_default().of(model).iter().any(is_element) {
                return true;
            }
            // `onClick={actions.sell}`: the member of an object, as a call of it is.
            if let Some(object) = model::said(element.handler_object) {
                let full = [run.text(object), ".", handler].concat();
                let props = full.strip_prefix("this.").unwrap_or(&full).strip_prefix("props.");
                if props == Some(self.prop) || self.is_call(&full, line) {
                    return true;
                }
            }
        }
        match self.script.local_of(self.head, line) {
            Some(local) => self.member.is_empty() && local == Some(handler),
            // Where the component takes its props whole, the markup says the name of the prop (`onClick={props.order}`).
            None => handler == self.prop && (self.by_name || !self.script.takes_apart(line)),
        }
    }

    /// The local of a Svelte component for a prop.
    fn renamed(&self, prop: &str) -> Option<&'m str> {
        let locals = self.file.prop_locals(self.run.model());
        at_key(self.run, locals, self.run.texts.find(prop)?).map(|local| self.run.text(*local))
    }
}

/// `.1.run` is the element 1 and `.run`.
fn element(member: &str) -> Option<(usize, &str)> {
    let (index, rest) = member.strip_prefix('.').map(|member| member.split_at(member.find('.').unwrap_or(member.len())))?;
    let is_number = !index.is_empty() && index.bytes().all(|digit| digit.is_ascii_digit());
    // No pattern has as many elements as a number that is too large.
    is_number.then(|| (index.parse().unwrap_or(usize::MAX), rest))
}

fn is_joined(name: &str, before: &str, member: &str) -> bool {
    name.strip_prefix(before) == Some(member)
}
