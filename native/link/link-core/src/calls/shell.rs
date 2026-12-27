use super::{guards, CallAt};
use crate::{Cx, Link, Res, Site};
use model::SymbolLinkRelation;

impl<'m> Cx<'_, 'm> {
    /// The definition that a call means, with what holds for every rule that finds one: the row is known to whoever asks
    /// about the caller further down (`ctx.callAt`), and the link leads to a member that a caller of there can mean.
    ///
    /// Every rule that asks about another call asks this, never the body.
    // port: src/core/symbol-linker.ts#resolveCallToDefinition@290a64b0a4d5
    pub(crate) fn resolve_call_to_definition(self, site: Site<'m>) -> Res<Option<Link>> {
        let (model, texts, calls) = (self.run.model(), &self.run.texts, &self.caches.calls);
        let name = texts.get(site.name);
        let _row = guards::set(&calls.call_at, Some(CallAt { file: site.file, symbol: site.symbol, line: site.line, column: site.column() }));
        let head = if site.call.self_member(model).is_some() {
            Some(name.split_once('.').map_or(site.name, |(head, _)| texts.keep(head)))
        } else {
            calls.tail_head.get()
        };
        let _head = guards::set(&calls.tail_head, head);

        let Some(link) = self.resolve_call_at(site)? else { return Ok(None) };
        if link.relation == SymbolLinkRelation::Reference {
            return Ok(Some(link));
        }
        // A chain whose start the reader cut off names a method; a property or a held closure of that name is another thing.
        if site.receiver_cut(model).is_some() && !name.contains('.') {
            let target = self.member_declared_at(link.target_file, link.target_symbol, link.target_line)?;
            if target.map(|target| target.of(model)).is_some_and(|target| target.property(model).is_some() || target.held_closure(model).is_some()) {
                return Ok(None);
            }
        }
        let written = self.onto_written_twin(site, link)?;
        let Some(open) = self.off_hidden_member(site, written)? else { return Ok(None) };
        let built = if site.reference { Some(open) } else { self.on_built_type(site, open)? };
        built.map_or(Ok(None), |built| self.off_type_part(site, built))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{call, calls, class, function, list, with_run, Given};

    /// The link of the one call on line 5 of `club.go`, whose holder is `caller`.
    fn link(stated: &str, holds: &str, caller: &str, reference: bool) -> Option<(String, u32, SymbolLinkRelation)> {
        with_run(Given { stated, files: &[("club.go", holds)], ..Given::default() }, |cx| {
            let site = Site { reference, ..cx.site("club.go", caller, 5) };
            let link = cx.resolve_call_to_definition(site).unwrap();
            link.map(|link| (cx.run.texts.get(link.target_symbol).to_owned(), link.target_line, link.relation))
        })
    }

    #[test]
    fn what_the_asker_knows_of_its_own_call_stands_again_after_the_question() {
        let play = function("play", [1, 9], &list("calls", &[call("kit.wash", 5, r#""selfMember":true,"column":7"#), call("warm", 6, "")]));
        with_run(Given { files: &[("club.go", &list("functions", &[play]))], ..Given::default() }, |cx| {
            let (calls, outer) = (&cx.caches.calls, CallAt { file: cx.file_of("club.go"), symbol: cx.name("play"), line: 2, column: None });
            let head = cx.name("bag");
            calls.call_at.set(Some(outer));
            calls.tail_head.set(Some(head));
            for line in [5, 6] {
                assert_eq!(cx.resolve_call_to_definition(cx.site("club.go", "play", line)).unwrap(), None);
                assert_eq!((calls.call_at.get().map(|at| at.line), calls.tail_head.get()), (Some(2), Some(head)), "what the asker set stands again");
            }
        });
    }

    #[test]
    fn a_member_of_what_no_name_spells_is_a_method() {
        let of = |cut: &str, warm: &str| {
            let run = function("run", [2, 6], &calls("warm", 5, cut));
            let club = class("Club", [1, 9], &[run, function("warm", [7, 8], warm)], "");
            link("", &list("classes", &[club]), "Club.run", false)
        };
        let member = Some(("Club.warm".to_owned(), 7, SymbolLinkRelation::Calls));
        let cut = r#""receiverCut":true"#;
        assert_eq!(of("", ""), member);
        assert_eq!(of(cut, ""), member);
        for held in [r#""property":true"#, r#""heldClosure":true"#] {
            assert_eq!((of("", held), of(cut, held)), (member.clone(), None), "{held}");
        }
    }
}
