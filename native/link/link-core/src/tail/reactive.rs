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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tail::Links;
    use crate::tests::{class, classes, fields, functions, list, method, with_run, Given};

    fn trigger(cells: &str, function: &str, line: u32, more: &str) -> String {
        crate::tests::object(&[&format!(r#""cells":["{cells}"],"function":"{function}","line":{line}"#), more])
    }

    fn write(cell: &str, function: &str, line: u32, more: &str) -> String {
        crate::tests::object(&[&format!(r#""cell":"{cell}","function":"{function}","line":{line},"spelling":"{cell}.value""#), more])
    }

    /// Each link as `source:line spelling > target:line`.
    fn links(triggers: &[String], writes: &[String]) -> Vec<String> {
        let cells = format!(r#""reactiveCells":{{{},{}}}"#, list("triggers", triggers), list("writes", writes));
        let declared = functions(&[method("<setup>", 1), method("pick", 2), method("load", 3), method("load", 4), method("sort", 5)]);
        let file = fields(&[&cells, &declared, &classes(&[class("Club", [10, 19], &[method("reset", 11)], "")])]);
        with_run(Given::of(&link_api::Hooks::NONE, "", &[("a.ts", ""), ("league.ts", &file)]), |cx| {
            let mut tail = Tail::new(cx, Links::default());
            reactive_trigger_links(&mut tail).unwrap();
            let text = |text| cx.run.texts.get(text);
            let shown = |link: &Link| {
                assert!(link.strategy == BY_CELL && link.confidence == Some(Confidence::Inferred) && link.source_file == link.target_file);
                format!("{}:{} {} > {}:{}", text(link.source_symbol), link.source_line, text(link.call_name), text(link.target_symbol), link.target_line)
            };
            tail.links.iter().map(|(_, link)| shown(link)).collect()
        })
    }

    #[test]
    fn who_writes_a_cell_runs_what_watches_it() {
        assert_eq!(links(&[trigger("7:league", "load", 20, "")], &[write("7:league", "pick", 30, "")]), ["pick:30 7:league.value > load:4"]);
        assert_eq!(links(&[trigger("7:league", "Club.reset", 20, "")], &[write("7:league", "pick", 30, "")]), ["pick:30 7:league.value > Club.reset:11"]);
        assert_eq!(links(&[trigger("8:league", "load", 20, "")], &[write("7:league", "pick", 30, "")]), [""; 0], "the cell of another component");
        assert_eq!(links(&[trigger("7:league", "load", 20, "")], &[write("7:league", "load", 30, "")]), [""; 0], "none runs itself");
        assert_eq!(links(&[trigger("7:league", "gone", 20, "")], &[write("7:league", "pick", 30, "")]), [""; 0], "the file has no such function");
        assert_eq!(links(&[trigger("7:league", "load", 20, "")], &[write("7:league", "gone", 30, "")]), [""; 0]);
        let twice = [write("7:league", "pick", 30, ""), write("7:league", "pick", 30, ""), write("7:league", "pick", 31, "")];
        assert_eq!(links(&[trigger("7:league", "load", 20, "")], &twice).len(), 2, "one link for a line");
    }

    #[test]
    fn a_callback_for_a_true_value_is_not_run_by_a_write_that_turns_it_off() {
        let of = |watches: &str, writes: &str| links(&[trigger("7:open", "load", 20, watches)], &[write("7:open", "pick", 30, writes)]).len();
        let (truthy, falsy) = (r#""truthyOnly":true"#, r#""falsy":true"#);
        assert_eq!([of(truthy, falsy), of(truthy, ""), of("", falsy), of(r#""truthyOnly":false"#, falsy)], [0, 1, 1, 1]);
    }

    #[test]
    fn the_set_up_runs_what_runs_at_once() {
        let triggers = [trigger("7:league", "load", 20, r#""immediate":true"#), trigger("7:league", "sort", 21, "")];
        assert_eq!(links(&triggers, &[]), ["<setup>:20 immediate > load:4"]);
        let both = links(&triggers, &[write("7:league", "<setup>", 20, "")]);
        assert_eq!(both, ["<setup>:20 immediate > load:4", "<setup>:20 7:league.value > sort:5"], "the link of one line is there already");
    }

    #[test]
    fn a_write_runs_the_reads_of_what_it_replaces() {
        assert!(same_cell("7:filters", "7:filters"));
        assert!(same_cell("7:filters", "7:filters.league"), "a member above what is read");
        assert!(!same_cell("7:filters.league", "7:filters"), "a member below it");
        assert!(same_cell("7:filters.league", "7:filters*"), "the read reaches everything");
        assert!(same_cell("7:filters", "7:filters*") && same_cell("7:filters", "7:filters.league*"));
        assert!(!same_cell("7:filter", "7:filters") && !same_cell("7:filter", "7:filters*") && !same_cell("7:filters2", "7:filters*"));
    }
}
