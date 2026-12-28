//! What a call means where the preprocessor or the compiler copies text: the files that a text is copied into, and the calls
//! in the text of a macro.

use crate::classes::Hit;
use crate::languages::textual_include;
use crate::{Cx, Link, Res, Site};
use link_api::Text;
use model::{CallInfoKind, Confidence, SymbolLinkStrategy};

/// How many macros deep the text of a macro is followed (`#define PASS(x) KICK(x)`).
const MACRO_DEPTH: usize = 8;

/// The links behind that of the call.
pub(super) type Beside = Vec<Link>;

impl<'m> Cx<'_, 'm> {
    /// The links of a bare call in a copied text that the text does not define (`PERFORM CLEAR-PITCH` of a copybook): to the
    /// paragraph of each file that copies the text and defines the name. Only for a call that has no link of its own.
    // port: src/core/symbol-linker.ts#includedByLinks@757aeeb46696
    pub(super) fn included_by_links(self, site: Site<'m>) -> Res<Beside> {
        let (run, model, file) = (self.run, self.run.model(), site.file);
        let of_no_text = site.kind != CallInfoKind::Internal || site.call.entry(model).is_some() || site.passed(model).is_some() || site.read().is_some();
        if of_no_text || run.texts.get(site.name).contains('.') || !textual_include(run, run.language_of(file)) {
            return Ok(Beside::new());
        }
        let targets = self.defined_by_includers(file, site.name)?;
        let link = |target: &Hit| Link {
            jump: site.call.jump(model).is_some(),
            ..self.call_link(site, *target, Confidence::Inferred, SymbolLinkStrategy::ImportFile)
        };
        Ok(targets.iter().map(link).collect())
    }

    /// The links of the calls that the text of a macro makes, where the call has the link to such a macro: the text is written
    /// where the macro is used, so its names mean what they mean to the caller. A macro in the text is followed in turn, never
    /// one that is on the way already.
    // port: src/core/symbol-linker.ts#macroBodyLinks@1911ba3540cf
    pub(super) fn macro_body_links(self, site: Site<'m>, link: &Link, resolve: &dyn Fn(Site<'m>) -> Res<Option<Link>>) -> Res<Beside> {
        let mut found = Beside::new();
        self.macro_calls(site, link, resolve, &mut Vec::new(), &mut found)?;
        Ok(found)
    }

    /// `through` are the macros on the way, the outermost first.
    fn macro_calls(self, site: Site<'m>, link: &Link, resolve: &dyn Fn(Site<'m>) -> Res<Option<Link>>, through: &mut Vec<Text>, found: &mut Beside) -> Res<()> {
        let model = self.run.model();
        if through.len() >= MACRO_DEPTH || site.kind != CallInfoKind::Internal || link.call_name != site.name {
            return Ok(());
        }
        let Some((file, defined)) = self.macro_definition(site.file, site.name)? else { return Ok(()) };
        let defined = defined.of(model);
        let Some(calls) = defined.calls else { return Ok(()) };
        if (link.target_file, link.target_symbol, link.target_line) != (file, site.name, defined.line) {
            return Ok(());
        }
        through.push(site.name);
        for name in calls.of(model).iter().map(|name| Text::from(*name)) {
            if through.contains(&name) {
                continue;
            }
            let body = Site::unwritten(site.file, site.symbol, name, site.line);
            let Some(inner) = resolve(body)? else { continue };
            let inner = Link { confidence: Some(Confidence::Inferred), via_macro: Some(site.name), ..inner };
            found.push(inner);
            self.macro_calls(body, &inner, resolve, through, found)?;
        }
        through.pop();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calls::frame::link_files_by;
    use crate::calls::Made;
    use crate::tests::{borrowed, call, fields, function, functions, importing, list, with_run, Given, BY_PATH, PATH_HOOKS};

    fn calling(rows: &[String]) -> String {
        functions(&[function("play", [1, 9], &list("calls", rows))])
    }

    /// `<call>><path>:<line>`, with the macro before a `/`, and `=` where the link is that of the row.
    fn written(cx: Cx, made: &[Made]) -> Vec<String> {
        let texts = &cx.run.texts;
        let one = |made: &Made| {
            let (link, own) = (made.link, if made.call.is_some() { "=" } else { "" });
            let through = link.via_macro.map_or(String::new(), |name| format!("{}/", texts.get(name)));
            format!("{own}{through}{}>{}:{}", texts.get(link.call_name), cx.run.path(link.target_file), link.target_line)
        };
        made.iter().map(one).collect()
    }

    #[test]
    fn only_a_bare_call_of_a_language_that_copies_texts_is_looked_for_in_the_includers() {
        let rows = [
            call("wash", 2, ""),
            call("kit.wash", 3, ""),
            call("wash", 4, r#""passed":"property""#),
            call("wash", 5, "").replace(r#""kind":"internal""#, r#""kind":"cross-file""#),
            call("wash", 6, r#""jump":true"#),
            call("rest", 7, ""),
        ];
        let defines = |line: u32| fields(&[&importing(&["kit.cpy"]), &functions(&[function("wash", [line, line], "")])]);
        let files = [("kit.cpy", calling(&rows)), ("club.cbl", defines(3)), ("cup.cbl", defines(5)), ("day.cbl", importing(&["kit.cpy"]))];
        let of = |stated: &str| {
            let stated = [BY_PATH, stated].join(",");
            let files = borrowed(&files);
            with_run(Given { language: "cobol", hooks: &PATH_HOOKS, stated: stated.trim_end_matches(','), files: &files, ..Given::default() }, |cx| {
                let looped = link_files_by(cx, &[cx.file_of("kit.cpy")], &|_| Ok(None)).0;
                assert!(looped.stopped.is_empty());
                let jumps = looped.links.iter().map(|made| made.link.jump).collect::<Vec<_>>();
                assert!(jumps.is_empty() || jumps == [false, false, true, true], "a jump stays one");
                written(cx, &looped.links)
            })
        };
        assert_eq!(of(r#""textualInclude":true"#), ["wash>club.cbl:3", "wash>cup.cbl:5", "wash>club.cbl:3", "wash>cup.cbl:5"]);
        assert!(of("").is_empty());
    }

    /// The links of one call of `KICK` where each name means the definition of its own number of a line.
    fn expanded(macros: &[(&str, u32, &[&str])], means: &[(&str, u32)]) -> Vec<String> {
        let row = |(name, line, calls): &(&str, u32, &[&str])| {
            let calls: Vec<String> = calls.iter().map(|name| format!("\"{name}\"")).collect();
            format!(r#"{{"name":"{name}","params":[],"line":{line},"endLine":{line},{}}}"#, list("calls", &calls))
        };
        let macros: Vec<String> = macros.iter().map(row).collect();
        let club = fields(&[&calling(&[call("KICK", 5, r#""column":3"#), call("rest", 6, "")]), &list("macros", &macros)]);
        with_run(Given { language: "c", files: &[("club.c", &club)], ..Given::default() }, |cx| {
            let looped = link_files_by(cx, &[cx.file_of("club.c")], &|site| {
                let line = means.iter().find(|(name, _)| cx.name(name) == site.name).map(|(_, line)| *line);
                Ok(line.map(|line| cx.call_link(site, (site.file, site.name, line), Confidence::Extracted, SymbolLinkStrategy::Direct)))
            })
            .0;
            assert!(looped.stopped.is_empty());
            for made in &looped.links {
                let of_text = made.link.via_macro.is_some();
                assert_eq!(made.link.confidence, Some(if of_text { Confidence::Inferred } else { Confidence::Extracted }));
                assert_eq!(made.link.source_line, if made.link.call_name == cx.name("rest") { 6 } else { 5 });
            }
            written(cx, &looped.links)
        })
    }

    #[test]
    fn a_call_of_a_macro_makes_the_calls_of_its_text() {
        let rest = ("rest", 90);
        let kick: (&str, u32, &[&str]) = ("KICK", 20, &["PASS", "gone", "score", "KICK"]);
        let pass: (&str, u32, &[&str]) = ("PASS", 21, &["run", "KICK"]);
        let means = [("KICK", 20), ("PASS", 21), ("score", 40), ("run", 50), rest];
        let links = ["=KICK>club.c:20", "KICK/PASS>club.c:21", "PASS/run>club.c:50", "KICK/score>club.c:40", "=rest>club.c:90"];
        assert_eq!(expanded(&[kick, pass], &means), links, "a macro in the text before what stands behind it, none twice on the way");
        assert_eq!(expanded(&[kick, pass], &[("KICK", 30), ("score", 40), rest]), ["=KICK>club.c:30", "=rest>club.c:90"], "a function of the name");
        assert_eq!(expanded(&[kick, pass], &[("score", 40)]), [] as [&str; 0], "the call has no link");
        let other = expanded(&[kick, pass], &[("KICK", 20), ("PASS", 33), ("run", 50)]);
        assert_eq!(other, ["=KICK>club.c:20", "KICK/PASS>club.c:33"], "what the text calls is no macro here");
    }

    #[test]
    fn macros_are_followed_eight_deep() {
        let names = ["KICK", "M1", "M2", "M3", "M4", "M5", "M6", "M7", "M8", "M9"];
        let next: Vec<[&str; 1]> = names[1..].iter().map(|name| [*name]).collect();
        let macros: Vec<(&str, u32, &[&str])> = names.iter().zip(&next).zip(20..).map(|((name, next), line)| (*name, line, &next[..])).collect();
        let means: Vec<(&str, u32)> = names.iter().zip(20..).map(|(name, line)| (*name, line)).collect();
        let links = expanded(&macros, &means);
        assert_eq!(links.len(), 9, "the call and the text of eight macros");
        assert_eq!(links.last().unwrap(), "M7/M8>club.c:28");
    }
}
