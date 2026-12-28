//! The calls of an interface's method that has one body, which is a member of an anonymous instance.

use super::{MethodRef, Tail};
use crate::{Link, Res};
use model::{Confidence, SymbolLinkRelation, SymbolLinkStrategy};

/// Aims those calls at that body, and then marks every link of [`Tail::overloaded`] as one whose line tells the overload.
pub(super) fn instance_members_linked(tail: &mut Tail) -> Res<()> {
    link_instance_members(tail);
    for link in tail.overloaded.iter() {
        tail.links.change(link).mark_overload();
    }
    Ok(())
}

/// Reads [`Tail::instances`]. A call that is aimed anew leaves a reference to the method, as the call through an interface
/// with one class does; both join [`Tail::overloaded`], since the method and the member may bear one name in one file. No call
/// that the instance itself makes is one: its receiver is another value of the interface (`inner.wash()` of a decorator). A
/// member that its builder hands on is marked as a part of the builder's own text.
// port: src/core/symbol-linker.ts#linkInstanceMembers@85d46f947a81
fn link_instance_members(tail: &mut Tail) {
    let Tail { cx, links, instances, overloaded, .. } = tail;
    if instances.members.is_empty() {
        return;
    }
    let model = cx.run.model();
    let mut references = Vec::new();
    for link in links.order().to_vec() {
        let of = *links.get(link);
        if of.navigational {
            continue;
        }
        let target = MethodRef { file: of.target_file, symbol: of.target_symbol, line: of.target_line };
        if of.relation == SymbolLinkRelation::Passes {
            if of.declared && of.source_file == of.target_file && instances.members.contains(target) {
                links.change(link).own_instance = true;
            }
            continue;
        }
        let Some(&body) = instances.lone_body.get(target).filter(|_| of.relation == SymbolLinkRelation::Calls) else { continue };
        if body.test_has_own && cx.is_test_support(of.source_file) {
            continue;
        }
        let member = body.member.of(model);
        let span = member.local_to(model).expect("a member of an instance stands in a span").of(model);
        if of.source_file == body.file && (span.line..=span.end_line).contains(&of.source_line) {
            continue;
        }
        let reference = links.keep(Link { strategy: SymbolLinkStrategy::Injection, relation: SymbolLinkRelation::Reference, ..of }, None);
        references.push(reference);
        let confidence = if of.confidence == Some(Confidence::Ambiguous) { Confidence::Ambiguous } else { Confidence::Inferred };
        *links.change(link) = Link {
            target_file: body.file,
            target_symbol: body.symbol,
            target_line: member.line,
            confidence: Some(confidence),
            declared: true,
            chosen: true,
            ..of.by(SymbolLinkStrategy::InterfaceRedirect)
        };
        overloaded.insert(link);
        overloaded.insert(reference);
    }
    for reference in references {
        links.push(reference);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tail::{Links, LoneBody};
    use crate::tests::{function, functions, with_run, Given};
    use crate::Cx;

    /// `Club.play` of a trait has its one body on line 12 of `club.ts`, in the function around lines 10 to 20.
    fn linked(test_has_own: bool, from: impl Fn(Cx, Link) -> Vec<Link>, shows: impl FnOnce(&Tail)) {
        let member = functions(&[function("play", [12, 13], r#""localTo":{"line":10,"endLine":20}"#)]);
        let files = [("src/club.ts", member.as_str()), ("src/car.ts", ""), ("src/car.test.ts", "")];
        with_run(Given { language: "typescript", files: &files, ..Given::default() }, |cx| {
            let file = cx.file_of("src/club.ts");
            let method = MethodRef { file, symbol: cx.name("Club.play"), line: 3 };
            let body = LoneBody { file, symbol: cx.name("lone.play"), member: cx.run.analysis(file).functions.id(0).unwrap(), test_has_own };
            let mut tail = Tail::new(cx, Links::default());
            tail.instances.lone_body.set(method, body);
            tail.instances.members.set(MethodRef { file, symbol: body.symbol, line: 12 }, ());
            let of = Link::between((cx.file_of("src/car.ts"), cx.name("drive"), 5), cx.name("play"), method.into());
            for link in from(cx, of) {
                tail.links.add(link);
            }
            instance_members_linked(&mut tail).unwrap();
            shows(&tail);
        });
    }

    fn rows(tail: &Tail) -> Vec<(u32, SymbolLinkStrategy, SymbolLinkRelation, bool)> {
        tail.links.iter().map(|(_, link)| (link.target_line, link.strategy, link.relation, link.overload)).collect()
    }

    const CALL: (SymbolLinkStrategy, SymbolLinkRelation) = (SymbolLinkStrategy::Direct, SymbolLinkRelation::Calls);

    #[test]
    fn a_call_runs_the_one_body_and_leaves_a_reference_behind_all_links() {
        linked(
            false,
            |_, call| vec![call, Link { confidence: Some(Confidence::Ambiguous), ..call }, Link { target_line: 4, ..call }],
            |tail| {
                let moved = (12, SymbolLinkStrategy::InterfaceRedirect, SymbolLinkRelation::Calls, true);
                let left = (3, SymbolLinkStrategy::Injection, SymbolLinkRelation::Reference, true);
                assert_eq!(rows(tail), [moved, moved, (4, CALL.0, CALL.1, false), left, left]);
                let all: Vec<&Link> = tail.links.iter().map(|(_, link)| link).collect();
                assert_eq!(
                    [all[0].confidence, all[1].confidence, all[3].confidence],
                    [Some(Confidence::Inferred), Some(Confidence::Ambiguous), Some(Confidence::Extracted)]
                );
                assert!(all[0].declared && all[0].chosen && !all[3].chosen);
                assert_eq!(tail.overloaded.iter().map(|link| link.number()).collect::<Vec<_>>(), [0, 3, 1, 4]);
            },
        );
    }

    #[test]
    fn a_call_that_the_instance_makes_stays() {
        let within = |cx: Cx, call| {
            vec![
                Link { source_file: cx.file_of("src/club.ts"), source_line: 20, ..call },
                Link { source_file: cx.file_of("src/club.ts"), source_line: 21, ..call },
            ]
        };
        linked(false, within, |tail| assert_eq!(rows(tail).iter().map(|row| row.0).collect::<Vec<_>>(), [3, 12, 3]));
    }

    #[test]
    fn a_test_that_has_a_body_of_its_own_keeps_its_call() {
        let of_test = |cx: Cx, call| vec![Link { source_file: cx.file_of("src/car.test.ts"), ..call }];
        linked(true, of_test, |tail| assert_eq!(rows(tail), [(3, CALL.0, CALL.1, false)]));
        linked(false, of_test, |tail| assert_eq!(tail.links.len(), 2));
    }

    #[test]
    fn neither_an_edge_for_reading_nor_a_reference_is_aimed_anew() {
        let others = |_: Cx, call| vec![Link { navigational: true, ..call }, Link { relation: SymbolLinkRelation::Reference, ..call }];
        linked(false, others, |tail| assert_eq!(tail.links.len(), 2));
    }

    #[test]
    fn a_member_that_its_builder_hands_on_is_a_part_of_the_builder() {
        let passes = |cx: Cx, call: Link| {
            let own = Link {
                source_file: call.target_file,
                target_symbol: cx.name("lone.play"),
                target_line: 12,
                relation: SymbolLinkRelation::Passes,
                declared: true,
                ..call
            };
            vec![own, Link { declared: false, ..own }, Link { source_file: call.source_file, ..own }, Link { target_line: 13, ..own }]
        };
        linked(false, passes, |tail| assert_eq!(tail.links.iter().map(|(_, link)| link.own_instance).collect::<Vec<_>>(), [true, false, false, false]));
    }
}
