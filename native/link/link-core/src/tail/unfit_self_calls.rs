//! A call that lands on the very function that makes it, with a number of arguments that the function does not take.

use super::{LinkSet, MethodRef, Tail};
use crate::basics::fit::{exact_args, passed_params};
use crate::basics::overloads::{accepts_count, arity_of};
use crate::languages::types_span_files;
use crate::visible::project_of;
use crate::{Cx, Link, Res};
use link_api::Text;
use model::{CallFactsHas, CallInfo, ClassInfo, Confidence, FileId, FunctionInfo, Id, List, SymbolLinkRelation};

/// Moves those links to the one other body of the member that takes the call, and drops them where there is none.
///
/// Such a call is no recursion: `decode(node, type, context)` inside a `decode` of two parameters. Asked only where the
/// language chooses overloads by their declared types, and where the call states exactly how many arguments it passes.
// port: src/core/symbol-linker.ts#dropUnfitSelfCalls@9baacdc99db6
pub(super) fn drop_unfit_self_calls(tail: &mut Tail) -> Res<()> {
    let cx = tail.cx;
    let mut unfit = LinkSet::default();
    for link in tail.links.order().to_vec() {
        let of = *tail.links.get(link);
        let row = tail.links.call_made_for(cx, link);
        let Some(own) = own_call(cx, &of, || row) else { continue };
        let Some(elsewhere) = own.owner.and_then(|owner| cx.member_elsewhere(of.source_file, owner, own.name, &own.counts)) else {
            unfit.insert(link);
            continue;
        };
        let link = tail.links.change(link);
        (link.target_file, link.target_symbol, link.target_line) = (elsewhere.file, elsewhere.symbol, elsewhere.line);
        if link.confidence == Some(Confidence::Extracted) {
            link.confidence = Some(Confidence::Inferred);
        }
    }
    if !unfit.is_empty() {
        tail.links.retain(|link, _| !unfit.contains(link));
    }
    Ok(())
}

/// Calls of a function by its own name that it does not take.
struct OwnCall<'m> {
    /// The class that it is a method of.
    owner: Option<&'m ClassInfo>,
    name: Text,
    /// How many arguments each call passes.
    counts: Vec<u32>,
}

/// What the link says of such calls: of the one it was made for, or of all calls of its name on its line where that one is not
/// the function's. The receiver of an extension counts as a first argument, unless the language never passes it so.
fn own_call<'m>(cx: Cx<'_, 'm>, link: &Link, made_for: impl FnOnce() -> Option<Id<CallInfo>>) -> Option<OwnCall<'m>> {
    if link.source_file != link.target_file || link.source_symbol != link.target_symbol || link.navigational || link.relation != SymbolLinkRelation::Calls {
        return None;
    }
    let (run, model) = (cx.run, cx.run.model());
    let analysis = run.analysis(link.source_file);
    let facts = run.call_facts(analysis.language).filter(|facts| facts.no_overloads != Some(true))?;
    if !run.gives_for_calls(analysis.language, CallFactsHas::OverloadTypeKey) {
        return None;
    }
    let member = run.texts.get(link.target_symbol).rsplit_once('.').filter(|(owner, _)| !owner.is_empty());
    let owner = member.and_then(|(owner, _)| analysis.classes.of(model).iter().find(|class| run.texts.get(run.class_name(class)) == owner));
    let functions = match owner {
        Some(owner) => owner.methods,
        None if member.is_some() => List::default(),
        None => analysis.functions,
    };
    let name = member.map_or(link.target_symbol, |(_, name)| run.texts.keep(name));
    let function = functions.of(model).iter().find(|function| Text::from(function.name) == name && function.line == link.target_line)?;
    if link.source_line < function.line || link.source_line > function.end_line {
        return None;
    }
    let counts: Option<Vec<u32>> = match made_for().filter(|own| function.calls.place_of(*own).is_some()) {
        Some(own) => exact_args(own.of(model)).map(|count| vec![count]),
        None => {
            let of_line = |call: &&CallInfo| call.line == link.source_line && Text::from(call.name) == link.call_name;
            function.calls.of(model).iter().filter(of_line).map(exact_args).collect()
        }
    };
    let counts = counts.filter(|counts| !counts.is_empty())?;
    let (min, max) = arity_of(model, passed_params(model, function.params), function.variadic(model) == Some(true));
    let receiver = facts.receiver_never_passed != Some(true) && function.params.of(model).iter().any(|param| param.is_receiver(model) == Some(true));
    let within = |count: u32| count >= min && count <= max;
    let takes = |count: &u32| within(*count) || receiver && count.checked_sub(1).is_some_and(within);
    (!counts.iter().any(takes)).then_some(OwnCall { owner, name, counts })
}

impl Cx<'_, '_> {
    /// The one definition of the member in another file of the same language, sub-project and namespace that takes each of these
    /// counts: a body outside the class, a part of a partial one. None where several do, and none where the language keeps a type
    /// in one file: there a class of the same name elsewhere is another type.
    // port: src/core/symbol-linker.ts#memberElsewhere@5ecf65ce8f27
    fn member_elsewhere(self, file: FileId, owner: &ClassInfo, name: Text, counts: &[u32]) -> Option<MethodRef> {
        let (run, model) = (self.run, self.run.model());
        let language = run.language_of(file);
        if !types_span_files(run, language) {
            return None;
        }
        let owner_name = run.class_name(owner);
        let namespace = |class: &ClassInfo| run.class_namespace(class).unwrap_or(Text::EMPTY);
        let mut found = None;
        for &other in self.tables.class_files.of(owner_name) {
            if other == file || run.language_of(other) != language || project_of(run, other) != project_of(run, file) {
                continue;
            }
            for class in run.analysis(other).classes.of(model) {
                if run.class_name(class) != owner_name || namespace(class) != namespace(owner) {
                    continue;
                }
                let takes = |method: &&FunctionInfo| Text::from(method.name) == name && counts.iter().all(|count| accepts_count(model, method, *count));
                for method in class.methods.of(model).iter().filter(takes) {
                    let symbol = run.texts.member(owner_name, name);
                    let symbol = self.symbol_in(other, symbol).map_or(symbol, |def| def.name);
                    if found.replace(MethodRef { file: other, symbol, line: method.line }).is_some() {
                        return None;
                    }
                }
            }
        }
        found
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tail::Links;
    use crate::tests::{call, class, classes, fields, function, functions, link_shown, list, param, params, with_run, Given};
    use crate::CallRef;
    use link_api::Hooks;
    use model::recording::Caller;

    /// What the manifest states and what the plugin adds: that overloads are chosen by their types.
    const KEYS: [&str; 2] = ["", r#""calls":{"has":{"overloadTypeKey":true}}"#];

    /// `decode` on lines 1 to 9 with these parameters, and calls of itself with these counts, each on a line of its own from 2 on.
    fn decode(of: &[String], counts: &[&str]) -> String {
        let calls: Vec<String> = (2..).zip(counts).map(|(line, more)| call("decode", line, more)).collect();
        function("decode", [1, 9], &fields(&[&params(of), &list("calls", &calls)]))
    }

    fn count(count: u32) -> String {
        format!(r#""argCount":{count}"#)
    }

    /// What is left of the links from each line on `symbol` to itself.
    fn left(of: [&str; 2], files: &[(&str, &str)], symbol: &str, lines: &[u32]) -> Vec<String> {
        left_of(of, files, |cx| {
            let from = |line| {
                Link::between(
                    (cx.file_of(files[0].0), cx.name(symbol), line),
                    cx.name("decode"),
                    MethodRef { file: cx.file_of(files[0].0), symbol: cx.name(symbol), line: 1 },
                )
            };
            lines.iter().map(|line| (from(*line), None)).collect()
        })
    }

    fn left_of(of: [&str; 2], files: &[(&str, &str)], made: impl FnOnce(Cx) -> Vec<(Link, Option<CallRef>)>) -> Vec<String> {
        with_run(Given { language: "cpp", hooks: &Hooks::NONE, stated: of[0], loaded: of[1], files, ..Given::default() }, |cx| {
            let mut tail = Tail::new(cx, Links::default());
            for (link, call) in made(cx) {
                tail.links.add_made(crate::Made { link, call });
            }
            drop_unfit_self_calls(&mut tail).unwrap();
            tail.links.iter().map(|(_, link)| format!("{} <{}", link_shown(cx.run, link), link.source_line)).collect()
        })
    }

    fn lines_left(left: &[String]) -> Vec<&str> {
        left.iter().map(|row| row.rsplit('<').next().unwrap()).collect()
    }

    #[test]
    fn a_call_that_the_function_does_not_take_is_no_recursion() {
        let two = [param("node", ""), param("kind", r#""optional":true"#)];
        let holds = functions(&[decode(&two, &[&count(0), &count(1), &count(2), &count(3), "", r#""argCount":3,"argCountApproximate":true"#])]);
        let files = [("src/a.cpp", holds.as_str())];
        let all = [2, 3, 4, 5, 6, 7, 8, 12];
        assert_eq!(lines_left(&left(KEYS, &files, "decode", &all)), ["3", "4", "6", "7", "8", "12"]);
        assert_eq!(left(["", ""], &files, "decode", &all).len(), 8, "the language chooses no overload by types");
        assert_eq!(left(["", r#""calls":{"has":{"overloadTypeKey":true},"noOverloads":true}"#], &files, "decode", &all).len(), 8);
    }

    #[test]
    fn the_receiver_of_an_extension_may_be_passed_first() {
        let own = [param("club", r#""isReceiver":true"#), param("node", "")];
        let holds = functions(&[decode(&own, &[&count(0), &count(1), &count(2), &count(3)])]);
        let files = [("src/a.cpp", holds.as_str())];
        assert_eq!(lines_left(&left(KEYS, &files, "decode", &[2, 3, 4, 5])), ["3", "4"]);
        let never = ["", r#""calls":{"has":{"overloadTypeKey":true},"receiverNeverPassed":true}"#];
        assert_eq!(lines_left(&left(never, &files, "decode", &[2, 3, 4, 5])), ["3"]);
    }

    #[test]
    fn the_call_that_the_link_was_made_for_speaks_for_it_alone() {
        let twice = list("calls", &[call("decode", 2, &count(1)), call("decode", 2, &count(3))]);
        let holds = functions(&[
            function("decode", [1, 9], &fields(&[&params(&[param("node", "")]), &twice])),
            function("play", [11, 12], &list("calls", &[call("decode", 2, &count(3))])),
        ]);
        let rows = left_of(KEYS, &[("src/a.cpp", &holds)], |cx| {
            let file = cx.file_of("src/a.cpp");
            let link = |column| Link {
                source_column: model::Num::new(column),
                ..Link::between((file, cx.name("decode"), 2), cx.name("decode"), MethodRef { file, symbol: cx.name("decode"), line: 1 })
            };
            let of = |caller, number| Some(CallRef { file, caller: Caller::Function(caller), number });
            vec![(link(1), of(0, 0)), (link(2), of(0, 1)), (link(3), None), (link(4), of(1, 0))]
        });
        assert_eq!(rows.len(), 3, "only the one with three arguments goes: {rows:?}");
    }

    #[test]
    fn neither_another_function_nor_a_reference_nor_an_edge_for_reading_is_asked() {
        let holds = functions(&[decode(&[], &[&count(1)])]);
        let rows = left_of(KEYS, &[("src/a.cpp", &holds), ("src/b.cpp", "")], |cx| {
            let file = cx.file_of("src/a.cpp");
            let own = Link::between((file, cx.name("decode"), 2), cx.name("decode"), MethodRef { file, symbol: cx.name("decode"), line: 1 });
            let others = [
                Link { source_file: cx.file_of("src/b.cpp"), ..own },
                Link { source_symbol: cx.name("play"), ..own },
                Link { navigational: true, ..own },
                Link { relation: SymbolLinkRelation::Reference, ..own },
                Link { target_line: 3, ..own },
                Link { source_symbol: cx.name("Club.decode"), target_symbol: cx.name("Club.decode"), ..own },
            ];
            others.into_iter().chain([own]).map(|link| (link, None)).collect()
        });
        assert_eq!(rows.len(), 6);
    }

    /// A class whose member `decode` takes one argument and calls itself with two; and what other files hold of the class.
    fn moved(of: [&str; 2], others: &[(&str, String)]) -> Vec<String> {
        let own = classes(&[class("Club", [1, 9], &[decode(&[param("node", "")], &[&count(2)])], r#""namespace":"league""#)]);
        let mut files = vec![("src/a.cpp", own.as_str())];
        files.extend(others.iter().map(|(path, holds)| (*path, holds.as_str())));
        left(of, &files, "Club.decode", &[2])
    }

    fn part(namespace: &str, bodies: &[usize]) -> String {
        let taking = |(line, count): (u32, &usize)| function("decode", [line, line], &params(&vec![param("node", ""); *count]));
        classes(&[class("Club", [1, 9], &(4..).zip(bodies).map(taking).collect::<Vec<_>>(), &format!(r#""namespace":"{namespace}""#))])
    }

    #[test]
    fn the_one_body_in_another_file_that_takes_the_call_gets_it() {
        let split = [r#""typesSpanFiles":true"#, KEYS[1]];
        let one = [("src/b.cpp", part("league", &[1, 2]))];
        assert_eq!(moved(split, &one), ["src/b.cpp Club.decode:5 <2"]);
        assert!(moved(KEYS, &one).is_empty(), "a type stands in one file");
        assert!(moved(split, &[("src/b.cpp", part("league", &[2])), ("src/c.cpp", part("league", &[2]))]).is_empty(), "two take it");
        assert!(moved(split, &[("src/b.cpp", part("garage", &[2]))]).is_empty(), "another namespace");
        assert!(moved(split, &[("src/b.cpp", part("league", &[2]) + r#","projectId":"cars""#)]).is_empty(), "another project");
    }
}
