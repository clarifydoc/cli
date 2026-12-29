//! What the resolvers share that follow an event or a callback up to the component which handles it.

use js_regex::js_regex;
use link_api::{PerFile, Run, Text};
use link_shared::dispatch::{functions_of, symbol_of, DispatchCx, Spot, Usage};
use link_shared::written::after_last;
use lookup::LookupMap;
use model::trim;
use model::{FileAnalysis, FileId, FunctionInfo};
use std::convert::Infallible;
use std::rc::Rc;

/// The lines of a function (`SymbolSpan`). That of a method has its class before its name (`ClubPage.save`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Span {
    pub symbol: Text,
    pub line: u32,
    pub end_line: u32,
}

impl Span {
    pub fn at(self, file: FileId) -> Spot {
        Spot { file, symbol: self.symbol, line: self.line }
    }
}

/// The functions of a file, then the methods of its classes.
// port: src/extractors/plugins/javascript/dispatch.ts#spansOf@0104b9a78b4b
fn spans_of<'m>(run: &Run<'m>, file: &'m FileAnalysis) -> Rc<[Span]> {
    let span = |(class, function): (_, &FunctionInfo)| Span { symbol: symbol_of(run, class, function), line: function.line, end_line: function.end_line };
    functions_of(run, file).map(span).collect()
}

/// The lines of the functions of each file, for all resolvers of these languages.
#[derive(Default)]
pub struct Spans(PerFile<Rc<[Span]>>);

impl Spans {
    pub fn of(cx: &DispatchCx) -> Rc<Self> {
        let Ok(spans) = cx.seen.once(|| Ok::<_, Infallible>(Spans::default()));
        spans
    }

    pub fn in_file(&self, run: &Run, file: FileId) -> &Rc<[Span]> {
        self.0.of(run, file, || spans_of(run, run.analysis(file)))
    }
}

/// The first function of the very name, that of a method with its class.
pub fn span_named(spans: &[Span], symbol: Text) -> Option<Span> {
    spans.iter().find(|span| span.symbol == symbol).copied()
}

/// The shortest function around a line; of two that are equally long the first.
// port: src/extractors/plugins/javascript/dispatch.ts#innermostAt@5f9569217314
pub fn innermost_at(spans: &[Span], line: u32) -> Option<Span> {
    spans.iter().filter(|span| (span.line..=span.end_line).contains(&line)).min_by_key(|span| span.end_line - span.line).copied()
}

/// The function that a handler names: `onSave`, `onSave(item)` and `void onSave()` are `onSave`, `page.save` is `save`. None
/// for an expression of another kind, and for a name that ends with a dot: the TypeScript gives an empty text, which every caller
/// takes for none.
// port: src/extractors/plugins/javascript/dispatch.ts#cleanHandler@02c5c4cba16c
pub fn clean_handler(handler: &str) -> Option<&str> {
    // The brackets reach to the end of the text only where no line ends behind them.
    let called = &handler[..js_regex!(r"\(.*$").exec(handler, 0).map_or(handler.len(), |brackets| brackets.start())];
    let named = &called[js_regex!(r"^(?:void|await|return)\s+|^!").exec(called, 0).map_or(0, |word| word.end())..];
    Some(trim(named)).filter(|name| js_regex!(r"^[\w.$]+$").test(*name)).map(|name| after_last(name, ".")).filter(|name| !name.is_empty())
}

/// A function that an event or a callback reaches.
#[derive(Clone, Debug, PartialEq)]
pub struct Target {
    pub at: Spot,
    /// Where the tags bind it. None is a way without such a place, over which everybody comes.
    pub usage: Option<Vec<Usage>>,
}

/// Every target once, in the order in which they are found, with the places of all ways to it. One way without a place takes
/// away those of the others, also of the ones that come later.
// port: src/extractors/plugins/javascript/dispatch.ts#distinctTargets@3f6474e0599a
// port: src/extractors/plugins/javascript/dispatch.ts#usageKey@39f3f8c5a4df
pub fn distinct_targets(targets: Vec<Target>) -> Vec<Target> {
    let mut places: LookupMap<Spot, usize> = LookupMap::default();
    let mut distinct: Vec<Target> = Vec::new();
    for target in targets {
        let place = *places.entry(target.at).or_insert(distinct.len());
        let Some(known) = distinct.get_mut(place) else {
            distinct.push(target);
            continue;
        };
        match (&mut known.usage, target.usage) {
            (Some(usages), Some(more)) => more.into_iter().for_each(|usage| {
                if !usages.contains(&usage) {
                    usages.push(usage);
                }
            }),
            _ => known.usage = None,
        }
    }
    distinct
}

/// The place of a walk one component further up: that of the child's own tag, with this one behind those it came through.
// port: src/extractors/plugins/javascript/dispatch.ts#drilled@31091f0fb964
pub fn drilled(via: Option<&Usage>, file: FileId, line: u32) -> Usage {
    match via {
        Some(via) => Usage { through: via.through.iter().copied().chain([(file, line)]).collect(), ..*via },
        None => Usage { file, line, through: Vec::new() },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use link_api::{no_plugin_facts, RunFacts};
    use model::Model;

    fn with_run(ask: impl FnOnce(&Run)) {
        let mut model = Model::default();
        let table = no_plugin_facts(&mut model);
        model.list_files(["club.ts", "match.ts"]);
        let file: FileAnalysis = model::read(
            &mut model,
            r#"{"filePath":"club.ts","language":"typescript",
                "functions":[{"name":"play","line":1,"endLine":9},{"name":"kick","line":3,"endLine":5},{"name":"pass","line":5,"endLine":7}],
                "classes":[{"name":"Club","methods":[{"name":"save","line":20,"endLine":20}]},{"name":"Empty"}]}"#,
        )
        .unwrap();
        let other = model::read(&mut model, r#"{"filePath":"match.ts","language":"typescript"}"#).unwrap();
        let files = [file, other];
        ask(&Run::new(RunFacts::over(&model, &files, &table), &[]));
    }

    #[test]
    fn the_shortest_function_around_a_line() {
        with_run(|run| {
            let spans = spans_of(run, &run.files()[0]);
            let named = |line: u32| innermost_at(&spans, line).map(|span| run.texts.get(span.symbol).to_string());
            assert_eq!(spans.len(), 4);
            assert_eq!(
                [1, 3, 5, 6, 10, 20].map(named),
                ["play", "kick", "kick", "pass", "", "Club.save"].map(|name| Some(name.to_string()).filter(|name| !name.is_empty()))
            );
            assert_eq!(spans[1].at(run.files()[0].file_path), Spot { file: run.file("club.ts").unwrap(), symbol: run.texts.keep("kick"), line: 3 });
        });
    }

    #[test]
    fn the_function_that_a_handler_names() {
        let named = [
            ("onSave", "onSave"),
            ("onSave(item)", "onSave"),
            (" void onSave() ", ""),
            ("void onSave()", "onSave"),
            ("await  page.save(1).then(done)", "save"),
            ("!isOpen", "isOpen"),
            ("return $emit", "$emit"),
            ("page.", ""),
            ("voided", "voided"),
        ];
        for (handler, name) in named {
            assert_eq!(clean_handler(handler).unwrap_or(""), name, "{handler}");
        }
        assert_eq!(["", "(", "a + b", "() => save()", "open = true", "save(\n1)", "page?.save()", "speichern\u{e4}"].map(clean_handler), [None; 8]);
        assert_eq!(clean_handler("save(1\n)"), None, "the bracket is not behind the last end of a line");
    }

    #[test]
    fn a_target_is_there_once_with_the_places_of_all_ways() {
        with_run(|run| {
            let files = ["club.ts", "match.ts"].map(|path| run.file(path).unwrap());
            let at = |name: &str, line: u32| Spot { file: files[0], symbol: run.texts.keep(name), line };
            let usage = |line: u32| drilled(None, files[1], line);
            let through = drilled(Some(&usage(4)), files[0], 8);
            assert_eq!(through, Usage { file: files[1], line: 4, through: vec![(files[0], 8)] });
            assert_eq!(drilled(Some(&through), files[1], 9).through, [(files[0], 8), (files[1], 9)]);

            let target = |at: Spot, usage: &[Usage]| Target { at, usage: Some(usage.to_vec()) };
            let open = |at: Spot| Target { at, usage: None };
            let (save, load, kick) = (at("save", 1), at("load", 1), at("save", 2));
            let targets = vec![
                target(save, &[usage(4)]),
                open(load),
                target(kick, &[usage(1)]),
                target(save, &[usage(4), through.clone()]),
                target(save, &[usage(5)]),
                target(load, &[usage(1)]),
                open(kick),
                target(kick, &[usage(2)]),
            ];
            assert_eq!(distinct_targets(targets), [target(save, &[usage(4), through, usage(5)]), open(load), open(kick)]);
        });
    }
}
