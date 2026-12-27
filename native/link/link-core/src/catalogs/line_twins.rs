//! Functions of one name that share lines (`src/core/line-twins.ts`): the `e`s of a minified file, all on line 9. A name and a
//! line do not say which of them holds a call, so what is known by them needs the function itself. Only functions that state
//! their columns are told apart.

use crate::shape::SETUP;
use crate::{Cx, Res};
use link_api::{NumberMap, Text};
use model::{FileId, FunctionInfo, Id, Model, Num};

/// A line and a column.
// port: src/core/line-twins.ts#place@fe8ac77a9914
type Place = (u32, u32);

/// `LineTwins`: only a minified file has some.
#[derive(Default)]
pub struct LineTwins {
    /// The twins of a symbol in the order of their starts.
    groups: NumberMap<(FileId, Text), Vec<Twin>>,
    /// By the place of the function in the model.
    ids: NumberMap<u32, Text>,
}

#[derive(Clone, Copy)]
struct Twin {
    function: Id<FunctionInfo>,
    start: Place,
    end: Place,
    /// The furthest end of the twins up to this one.
    reach: Place,
}

// port: src/core/line-twins.ts#LineTwins.constructor@c0118d648660
pub(crate) fn line_twins(cx: Cx) -> Res<LineTwins> {
    let (run, model) = (cx.run, cx.run.model());
    let mut found = LineTwins::default();
    let mut named: Vec<(Text, Twin)> = Vec::new();
    for file in run.files() {
        named.clear();
        let functions = file.functions.ids().map(|function| (None, function));
        let methods = file.classes.of(model).iter().flat_map(|class| class.methods.ids().map(move |method| (Some(class), method)));
        for (class, function) in functions.chain(methods) {
            let name = function.of(model).name;
            let Some(twin) = Twin::of(model, function).filter(|_| run.text(name) != SETUP) else { continue };
            let of_class = |class| run.texts.keep(&format!("{}.{}", run.texts.get(run.class_name(class)), run.text(name)));
            named.push((class.map_or(name.into(), of_class), twin));
        }
        named.sort_by_key(|(symbol, twin)| (symbol.index(), twin.start));
        for same in named.chunk_by(|a, b| a.0 == b.0).filter(|same| same.len() > 1) {
            let symbol = same[0].0;
            let twins = sharing_lines(same.iter().map(|(_, twin)| *twin).collect());
            for Twin { function, start: (line, column), .. } in &twins {
                let id = format!("{}#{line}:{column}", run.texts.get(symbol));
                found.ids.insert(function.index() as u32, run.texts.keep(&id));
            }
            if !twins.is_empty() {
                found.groups.insert((file.file_path, symbol), twins);
            }
        }
    }
    Ok(found)
}

/// Those of the functions, sorted by their starts, whose lines run into the lines of another one. A function that was read
/// twice is one.
// port: src/core/line-twins.ts#LineTwins.group@7b5a4085fac7
fn sharing_lines(functions: Vec<Twin>) -> Vec<Twin> {
    let mut twins: Vec<Twin> = Vec::new();
    let mut rest = &functions[..];
    while let [first, others @ ..] = rest {
        let mut end = first.end.0;
        let more = others
            .iter()
            .take_while(|twin| {
                twin.start.0 <= end && {
                    end = end.max(twin.end.0);
                    true
                }
            })
            .count();
        let (together, after) = rest.split_at(1 + more);
        if together.iter().any(|twin| twin.start != first.start) {
            twins.extend(together);
        }
        rest = after;
    }
    let mut furthest = (0, 0);
    for twin in &mut twins {
        furthest = furthest.max(twin.end);
        twin.reach = furthest;
    }
    twins
}

impl Twin {
    /// `None` for a function that does not state its columns.
    fn of(model: &Model, function: Id<FunctionInfo>) -> Option<Self> {
        let of = function.of(model);
        let end = (of.end_line, of.end_column(model).map(Num::get)?);
        Some(Twin { function, start: (of.line, of.column(model).map(Num::get)?), end, reach: end })
    }
}

impl LineTwins {
    /// The symbol by which a call of the function is known: its name in the file, and with its place where it is a twin.
    /// `None` is the code outside functions.
    // port: src/core/line-twins.ts#LineTwins.idOf@75af2d468dff
    pub fn id_of(&self, _cx: Cx, symbol: Text, function: Option<Id<FunctionInfo>>) -> Res<Text> {
        Ok(self.id(function).unwrap_or(symbol))
    }

    fn id(&self, function: Option<Id<FunctionInfo>>) -> Option<Text> {
        self.ids.get(&(function?.index() as u32)).copied()
    }

    // port: src/core/line-twins.ts#LineTwins.isTwin@4a3e6f5f741b
    pub fn is_twin(&self, function: Option<Id<FunctionInfo>>) -> Res<bool> {
        Ok(self.id(function).is_some())
    }

    /// The ids of the functions that a call on the line of the symbol can stand in: the twin that holds the column, and
    /// without a column, or outside of all, each twin that makes such a call there. The symbol where there is none.
    // port: src/core/line-twins.ts#LineTwins.idsAt@37624bc0409e
    pub fn ids_at(&self, cx: Cx, file: FileId, symbol: Text, line: u32, column: Option<u32>, call: Text) -> Res<Vec<Text>> {
        let model = cx.run.model();
        let Some(twins) = self.groups.get(&(file, symbol)) else { return Ok(vec![symbol]) };
        let id = |twin: &Twin| self.id(Some(twin.function)).unwrap_or(symbol);
        if let Some(holder) = column.and_then(|column| holding(twins, (line, column))) {
            return Ok(vec![id(holder)]);
        }
        let calls = |twin: &&Twin| twin.function.of(model).calls.of(model).iter().any(|made| made.line == line && made.name == call);
        let around = twins.iter().filter(|twin| twin.start.0 <= line && line <= twin.end.0);
        let callers: Vec<Text> = around.filter(calls).map(id).collect();
        Ok(if callers.is_empty() { vec![symbol] } else { callers })
    }
}

/// The innermost of the twins that holds the place.
// port: src/core/line-twins.ts#LineTwins.holding@822c301a95c9
fn holding(twins: &[Twin], at: Place) -> Option<&Twin> {
    let started = &twins[..twins.partition_point(|twin| twin.start <= at)];
    started.iter().rev().take_while(|twin| twin.reach > at).find(|twin| at < twin.end)
}

#[cfg(test)]
mod tests {
    use crate::tests::{call, calls, class, fields, function, list, with_run, Given};
    use crate::Cx;

    fn placed(name: &str, [line, column]: [u32; 2], [end, end_column]: [u32; 2], more: &str) -> String {
        function(name, [line, end], &fields(&[&format!(r#""column":{column},"endColumn":{end_column}"#), more]))
    }

    fn asked(functions: &[String], more: &str, ask: impl FnOnce(Cx)) {
        with_run(Given { files: &[("club.js", &fields(&[&list("functions", functions), more]))], ..Given::default() }, ask);
    }

    /// The ids of the functions of the file, `None` for one that is no twin.
    fn ids<'r>(cx: Cx<'r, '_>) -> Vec<Option<&'r str>> {
        let (twins, model) = (super::line_twins(cx).unwrap(), cx.run.model());
        let file = &cx.run.files()[0];
        let all = file.functions.ids().chain(file.classes.of(model).iter().flat_map(|class| class.methods.ids()));
        let id = |function| {
            let id = twins.id_of(cx, function_name(cx, function), Some(function)).unwrap();
            twins.is_twin(Some(function)).unwrap().then(|| cx.run.texts.get(id))
        };
        all.map(id).collect()
    }

    fn function_name(cx: Cx, function: model::Id<model::FunctionInfo>) -> link_api::Text {
        function.of(cx.run.model()).name.into()
    }

    #[test]
    fn functions_of_a_name_whose_lines_meet_are_twins() {
        let functions = [
            placed("e", [9, 40], [9, 60], ""),
            placed("e", [9, 5], [11, 30], ""),
            // Its lines run on from those of the second one, not of the first.
            placed("e", [11, 40], [12, 1], ""),
            placed("e", [20, 1], [21, 1], ""),
            placed("e", [21, 5], [21, 9], ""),
            placed("e", [30, 1], [31, 1], ""),
            placed("t", [9, 1], [9, 4], ""),
        ];
        asked(&functions, "", |cx| assert_eq!(ids(cx), [Some("e#9:40"), Some("e#9:5"), Some("e#11:40"), Some("e#20:1"), Some("e#21:5"), None, None]));
    }

    #[test]
    fn a_function_without_a_column_and_one_read_twice_are_no_twins() {
        let columns = r#""column":7"#;
        let functions = [
            placed("kick", [3, 1], [3, 9], ""),
            placed("kick", [3, 1], [3, 9], ""),
            placed("pass", [3, 1], [3, 9], ""),
            function("pass", [3, 3], columns),
            function("pass", [3, 3], ""),
            placed("<setup>", [3, 1], [3, 9], ""),
            placed("<setup>", [3, 2], [3, 9], ""),
        ];
        asked(&functions, "", |cx| assert_eq!(ids(cx), [None; 7]));
    }

    #[test]
    fn a_method_is_a_twin_of_one_that_has_its_class_too() {
        let club = class("Club", [1, 1], &[placed("run", [1, 5], [1, 9], ""), placed("run", [1, 10], [1, 19], "")], "");
        let garage = class("Garage", [1, 1], &[placed("run", [1, 30], [1, 39], "")], "");
        let functions = [placed("run", [1, 50], [1, 60], ""), placed("Club.run", [1, 70], [1, 80], "")];
        let found = [None, Some("Club.run#1:70"), Some("Club.run#1:5"), Some("Club.run#1:10"), None];
        asked(&functions, &list("classes", &[club, garage]), |cx| assert_eq!(ids(cx), found));
    }

    #[test]
    fn a_call_stands_in_the_innermost_twin_around_it() {
        let functions = [
            placed("e", [9, 1], [9, 100], &list("calls", &[call("kick", 9, ""), call("pass", 8, "")])),
            placed("e", [9, 10], [9, 20], &calls("kick", 9, "")),
            placed("e", [9, 30], [10, 5], &calls("save", 10, "")),
            placed("t", [9, 1], [9, 4], ""),
        ];
        asked(&functions, "", |cx| {
            let twins = super::line_twins(cx).unwrap();
            let at = |symbol, line, column, call| {
                let [symbol, call] = [symbol, call].map(|name| cx.run.texts.keep(name));
                let ids = twins.ids_at(cx, cx.file_of("club.js"), symbol, line, column, call).unwrap();
                ids.into_iter().map(|id| cx.run.texts.get(id)).collect::<Vec<_>>()
            };
            // The end is behind the last place of a function, and the start is its first one.
            for (column, holder) in [(10, "e#9:10"), (19, "e#9:10"), (20, "e#9:1"), (30, "e#9:30"), (1, "e#9:1")] {
                assert_eq!(at("e", 9, Some(column), "save"), [holder], "{column}");
            }
            assert_eq!(at("e", 10, Some(4), "kick"), ["e#9:30"]);
            assert_eq!(at("e", 9, None, "kick"), ["e#9:1", "e#9:10"]);
            assert_eq!([at("e", 9, Some(0), "kick").len(), at("e", 10, Some(5), "save").len()], [2, 1]);
            // Nobody around makes the call on that line, and a name without twins.
            assert_eq!([at("e", 9, None, "pass"), at("e", 11, None, "kick"), at("t", 9, Some(2), "kick")], [["e"], ["e"], ["t"]]);
        });
    }
}
