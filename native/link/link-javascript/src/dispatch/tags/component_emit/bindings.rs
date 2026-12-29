//! What the users of the components bind to their events.

use crate::components::{has_tag_key, tag_key};
use crate::dispatch::tags::attribute_function;
use crate::dispatch::tags::markup::Selectors;
use crate::dispatch::tags::scripts::Scripts;
use link_api::{NotAnswered, NumberTable, Run, Text};
use link_shared::written::first_part;
use model::{said, FileAnalysis, FileId, InteractiveElementInfo, InteractiveElementInfoElement, Str};

/// What a tag binds to an event of its component.
pub struct Binding<'m> {
    pub parent: &'m FileAnalysis,
    pub handler: Str,
    /// What a handler of several statements calls after the first one.
    pub calls: &'m [Str],
    /// The event as the tag writes it, without what follows it (`once` of `@save.once`).
    pub event: Text,
    /// Of Angular: `(save)="…"`.
    pub is_output: bool,
    /// The function that a binding of Vue is kept as when it is more than a name.
    pub function: Option<Text>,
    /// The tag as it stands there, also where it is one of several components (`<component :is="panels[kind]">`).
    pub tag: Str,
    pub line: u32,
}

/// The events of the components in the order in which they are found, by the name without its case and hyphens.
#[derive(Default)]
pub struct Bindings<'m>(NumberTable<FileId, NumberTable<Text, Vec<Binding<'m>>>>);

impl<'m> Bindings<'m> {
    pub fn of(scripts: &Scripts<'_, '_, 'm>) -> Result<Self, NotAnswered> {
        let selectors = Selectors::of(scripts.cx);
        let mut bindings = Bindings::default();
        for parent in scripts.cx.files() {
            bindings.read(scripts, &selectors, parent)?;
        }
        Ok(bindings)
    }

    pub fn rows(&self) -> &[(FileId, NumberTable<Text, Vec<Binding<'m>>>)] {
        self.0.rows()
    }

    /// None where no tag binds the event.
    pub fn bound(&self, child: FileId, event: Text) -> Option<&[Binding<'m>]> {
        self.0.get(child)?.get(event).map(Vec::as_slice)
    }

    fn read(&mut self, scripts: &Scripts<'_, '_, 'm>, selectors: &Selectors, parent: &'m FileAnalysis) -> Result<(), NotAnswered> {
        let (run, model) = (scripts.cx.run, scripts.cx.run.model());
        let bound = |element: &'m InteractiveElementInfo| {
            let tag = element.component.filter(|_| element.element == InteractiveElementInfoElement::Custom);
            let (tag, handler, event) = (said(tag)?, said(element.handler)?, run.text(element.event));
            let output = event.strip_prefix('(').and_then(|event| event.strip_suffix(')'));
            Some((element, tag, handler, output.is_some(), output.or_else(|| event.strip_prefix('@'))?))
        };
        let mut elements = parent.interactive_elements.of(model).iter().filter_map(bound).peekable();
        if elements.peek().is_none() {
            return Ok(());
        }
        let tags = scripts.children.tags_of(parent);
        for (element, tag, handler, is_output, event) in elements {
            let own = std::slice::from_ref(&tag);
            for component in element.component_candidates.map_or(own, |candidates| candidates.of(model)) {
                let component = run.text(*component);
                // A tag of Angular is the selector of its component, whichever module declares that.
                let child = if is_output { selectors.file(run, component) } else { tags.child(component)? };
                let Some(child) = child.filter(|child| scripts.cx.sees(*child)) else { continue };
                let event = first_part(event, '.');
                let function = (!is_output).then(|| attribute_function(run, tag, element.event, element.line));
                let calls = element.calls.unwrap_or_default().of(model);
                let binding = Binding { parent, handler, calls, event: run.texts.keep(event), is_output, function, tag, line: element.line };
                let by_event = self.0.get_or_set(child, NumberTable::default);
                by_event.get_or_set(run.texts.keep(&tag_key(event)), Vec::new).push(binding);
            }
        }
        Ok(())
    }
}

impl Binding<'_> {
    /// Whether the user states an event for the component of this tag, as `event: "delete"` in the buttons that it hands over. The
    /// texts of the whole file are asked only where nothing is known of the tag.
    pub fn states_event(&self, run: &Run, event: &str) -> bool {
        let model = run.model();
        let tag = tag_key(run.text(self.tag));
        let by_tag = self.parent.event_literals_by_tag(model);
        let own = by_tag.and_then(|by_tag| by_tag.rows(model).iter().find(|known| has_tag_key(run.text(known.key), &tag)).map(|known| known.value));
        let stated = own.or_else(|| self.parent.event_literals(model)).unwrap_or_default();
        stated.of(model).iter().any(|name| has_tag_key(run.text(*name), event))
    }
}
