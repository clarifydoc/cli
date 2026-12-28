//! What a cell of a framework runs when somebody writes it.

use super::Tail;
use crate::classes::Hit;
use crate::{Link, Res};
use link_api::{NumberMap, NumberSet, Text};
use model::{Confidence, FileAnalysis, Str, SymbolLinkStrategy};

const BY_CELL: SymbolLinkStrategy = SymbolLinkStrategy::DispatchOf(Str::REACTIVE_TRIGGER);

/// Adds the links from who writes a reactive cell to what watches it. The cells are told apart by the component or class that
/// declares them, so no link leaves its file. What runs at once is run by the set-up of the component too, whether or not
/// anything writes the cell. A callback that runs only when the value turns true is not run by a write that turns it off, and
/// none runs itself.
// port: src/core/reactive-triggers.ts#reactiveTriggerLinks@4e54f6a6318f
pub(super) fn reactive_trigger_links(tail: &mut Tail) -> Res<()> {
    for analysis in tail.cx.run.files() {
        for link in links_of(tail, analysis) {
            tail.links.add(link);
        }
    }
    Ok(())
}

fn links_of(tail: &Tail, analysis: &FileAnalysis) -> Vec<Link> {
    let (run, model, file) = (tail.cx.run, tail.cx.run.model(), analysis.file_path);
    let Some(cells) = analysis.reactive_cells(model) else { return Vec::new() };
    let (cells, mut lines) = (cells.of(model), NumberMap::<Text, u32>::default());
    for function in analysis.functions.of(model) {
        lines.insert(function.name.into(), function.line);
    }
    for class in analysis.classes.of(model) {
        let name = run.class_name(class);
        for method in class.methods.of(model) {
            lines.insert(run.texts.member(name, method.name), method.line);
        }
    }
    let triggers: Vec<_> =
        cells.triggers.of(model).iter().filter_map(|trigger| Some((trigger, Text::from(trigger.function), *lines.get(&trigger.function.into())?))).collect();
    let (mut seen, mut links) = (NumberSet::default(), Vec::new());
    let mut add = |source: Text, line: u32, called: Text, symbol: Text, target_line: u32| {
        if source != symbol && seen.insert((source, line, symbol)) {
            let target = Hit { file, symbol, line: target_line };
            links.push(Link { confidence: Some(Confidence::Inferred), ..Link::between((file, source, line), called, target).by(BY_CELL) });
        }
    };
    if let Some(set_up) = run.texts.find("<setup>").filter(|name| lines.contains_key(name)) {
        for (trigger, symbol, line) in triggers.iter().filter(|(trigger, ..)| trigger.immediate == Some(true)) {
            add(set_up, trigger.line, run.texts.keep("immediate"), *symbol, *line);
        }
    }
    for write in cells.writes.of(model).iter().filter(|write| lines.contains_key(&write.function.into())) {
        let turns_off = write.falsy == Some(true);
        for (trigger, symbol, line) in &triggers {
            let watches = trigger.cells.of(model).iter().any(|cell| same_cell(run.text(write.cell), run.text(*cell)));
            if watches && !(turns_off && trigger.truthy_only == Some(true)) {
                add(write.function.into(), write.line, write.spelling.into(), *symbol, *line);
            }
        }
    }
    links
}

/// Whether a write runs what watches a cell. Both are paths (`12:filters.league`, an element `12:picked.[]`), and `*` marks a
/// read of all that it reaches (`12:picked*`). The write runs the read where it replaces what the read reaches or a member
/// above it, and for a read of everything also where it replaces something below.
// port: src/core/reactive-triggers.ts#sameCell@b0aec813959a
fn same_cell(write: &str, read: &str) -> bool {
    let whole = read.strip_suffix('*');
    let read = whole.unwrap_or(read);
    let is_below = |path: &str, above: &str| path.strip_prefix(above).is_some_and(|rest| rest.starts_with('.'));
    write == read || is_below(read, write) || whole.is_some() && is_below(write, read)
}
