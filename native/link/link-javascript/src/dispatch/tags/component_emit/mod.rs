//! An event that a component emits: `$emit("save", club)` in the dialog, and `<ClubDialog @save="saveClub">` on the page. What the
//! dialog reaches is the handler of whoever writes the tag, or of whoever subscribes to the event in code.

mod bindings;
mod composables;
mod subscriptions;
mod targets;

use crate::dispatch::tags::markup::{emitted_names, markup_emit, only_emits};
use crate::dispatch::tags::scripts::{Scripts, TEMPLATE};
use crate::dispatch::targets::distinct_targets;
use bindings::{Binding, Bindings};
use link_api::{NotAnswered, NumberSet, NumberTable, Res, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use model::{Confidence, EventInfo, FileId, Model};

/// The links of `component-emit`: of the tags that bind an event, then of the subscriptions in code, then of the composables that emit
/// for a component.
// port: src/extractors/plugins/javascript/dispatch.ts#JsComponentEmitResolver.resolve@6453c1327815
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let scripts = Scripts::of(cx)?;
    let bindings = Bindings::of(&scripts)?;
    let mut links = Links::default();
    for (child, by_event) in bindings.rows() {
        for (event, bound) in by_event.rows() {
            links.of_tags(&scripts, &bindings, (*child, *event), bound)?;
        }
    }
    subscriptions::add_links(&scripts, &mut links)?;
    composables::add_links(&scripts, &bindings, &mut links)?;
    Ok(links.links)
}

/// Every way from a function over an event to a function has one link, that of the first line. The three kinds of links share this, but
/// for those of composables, where every line of a call is a way of its own.
#[derive(Default)]
struct Links {
    known: NumberSet<(FileId, Text, Option<u32>, Text, FileId, Text)>,
    links: Vec<DispatchLink>,
}

impl Links {
    fn add(&mut self, link: DispatchLink) {
        self.add_known_by(link.call_name, None, link);
    }

    fn add_known_by(&mut self, event: Text, line: Option<u32>, link: DispatchLink) {
        if self.known.insert((link.source.file, link.source.symbol, line, event, link.target.file, link.target.symbol)) {
            self.links.push(link);
        }
    }

    /// The links of one event of a component, which the tags of its users bind.
    fn of_tags<'m>(
        &mut self,
        scripts: &Scripts<'_, '_, 'm>,
        bindings: &Bindings<'m>,
        (file, event): (FileId, Text),
        bound: &[Binding],
    ) -> Result<(), NotAnswered> {
        let (run, model) = (scripts.cx.run, scripts.cx.run.model());
        let child = run.analysis(file);
        let key = run.texts.get(event);
        // A component that declares its events has no others: one that it leaves out is an event of the element itself.
        let declared = child.declared_emits(model);
        if declared.is_some_and(|names| !names.of(model).iter().any(|name| is_event(run.text(*name), key))) {
            return Ok(());
        }
        let in_markup = markup_emit(run, child, key);
        let events: Vec<&EventInfo> = child.events.of(model).iter().filter(|known| is_event(run.text(known.name), key)).collect();
        // A component that emits by its data (`$emit(button.event)`) emits what a user states as such an event.
        let by_data = child.dynamic_emits(model).unwrap_or_default().of(model);
        let is_by_data = events.is_empty() && in_markup.is_none();
        if is_by_data && by_data.is_empty() {
            return Ok(());
        }
        let counts = |binding: &Binding| !is_by_data || binding.states_event(run, key);
        let targets = distinct_targets(targets::targets_of(scripts, bindings, (file, event), &counts)?);
        if targets.is_empty() {
            return Ok(());
        }
        // The component declares the event and every user binds a handler to it: both sides say it.
        let is_direct = |binding: &Binding| {
            let handler = run.text(binding.handler);
            !only_emits(model::trim(handler)) && emitted_names(handler).is_empty()
        };
        let is_stated = !is_by_data && declared.is_some() && bound.iter().all(is_direct);
        let confidence = if is_stated { Confidence::Extracted } else { Confidence::Inferred };
        // The event as the component spells it (`cancelSelection`), however the tag writes it (`@cancel-selection`).
        let spelled = in_markup.map(|(name, _)| name).or_else(|| Some(run.text(events.first()?.name)));
        let call_name = run.texts.keep(&["emit:", spelled.unwrap_or_else(|| run.texts.get(bound[0].event))].concat());

        let script = scripts.read(file);
        let mut sources: NumberTable<Text, u32> = NumberTable::default();
        for known in &events {
            for line in places_of(model, known) {
                // Only an event that states its places is known to be in the template where no function is around it.
                let symbol = script.innermost_at(*line).map(|span| span.symbol).or_else(|| known.sites.map(|_| run.texts.keep(TEMPLATE)));
                if let Some(symbol) = symbol.filter(|symbol| !run.texts.get(*symbol).is_empty()) {
                    sources.get_or_set(symbol, || *line);
                }
            }
        }
        for line in by_data.iter().filter(|_| is_by_data) {
            sources.get_or_set(scripts.symbol_at(file, *line), || *line);
        }
        if sources.rows().is_empty() {
            let line = events.first().map(|known| known.line).or_else(|| Some(in_markup?.1));
            sources.set(run.texts.keep(TEMPLATE), line.expect("an event that is not emitted by data is in the script or in the markup"));
        }
        for (symbol, line) in sources.rows() {
            for target in &targets {
                let source = Spot { file, symbol: *symbol, line: *line };
                self.add(DispatchLink { via_usage: target.usage.clone(), ..DispatchLink::between(source, call_name, target.at, confidence) });
            }
        }
        Ok(())
    }
}

fn is_event(name: &str, key: &str) -> bool {
    crate::components::tag_key(name) == key
}

/// The lines that emit an event: those that it states, or else its own.
fn places_of<'m>(model: &'m Model, event: &'m EventInfo) -> &'m [u32] {
    event.sites.map_or(std::slice::from_ref(&event.line), |sites| sites.of(model))
}
