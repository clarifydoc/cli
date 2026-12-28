//! The decorators, annotations and attributes of the project's own.

use super::Tail;
use crate::basics::cut_text::shortened;
use crate::classes::Hit;
use crate::{Link, Res};
use js_regex::js_regex;
use link_api::{NumberMap, Text};
use model::{trim, FileAnalysis, List, Str, SymbolLinkRelation};
use std::borrow::Cow;

/// How many characters the text of a decorator has at most in a link: an argument can be a page long.
const MAX_TEXT: usize = 200;

/// Adds the links from what is decorated, a class, a method or a function, to the definitions that its decorators name. An
/// import leads to one by its link, which has followed what hands the name on, so this reads the links that stand in the
/// list. Else a function or a class of the same file has the name. A name of several parts (`app.route`) makes no link, nor
/// does one that the project does not declare.
// port: src/core/decorator-links.ts#buildDecoratorLinks@593234383b40
pub(super) fn decorator_links(tail: &mut Tail) -> Res<()> {
    let mut imported = NumberMap::default();
    for (_, link) in tail.links.iter().filter(|(_, link)| link.relation == SymbolLinkRelation::Reference) {
        let target = Hit { file: link.target_file, symbol: link.target_symbol, line: link.target_line };
        imported.entry((link.source_file, link.call_name)).or_insert(target);
    }
    for analysis in tail.cx.run.files() {
        for link in links_of(tail, analysis, |name| imported.get(&(analysis.file_path, name)).copied()) {
            tail.links.add(link);
        }
    }
    Ok(())
}

/// The links of one file. `imported` says what an import of the name means there.
fn links_of(tail: &Tail, analysis: &FileAnalysis, imported: impl Fn(Text) -> Option<Hit>) -> Vec<Link> {
    let (run, model, file) = (tail.cx.run, tail.cx.run.model(), analysis.file_path);
    let (functions, classes) = (analysis.functions.of(model), analysis.classes.of(model));
    let mut applied: Vec<(Text, u32, List<Str>)> = Vec::new();
    let mut apply = |symbol: Text, line: u32, decorators: List<Str>| applied.extend((!decorators.is_empty()).then_some((symbol, line, decorators)));
    for function in functions {
        apply(function.name.into(), function.line, function.decorators);
    }
    for class in classes {
        let name = run.class_name(class);
        apply(name, class.line, class.decorators);
        for method in class.methods.of(model).iter().filter(|method| !method.decorators.is_empty()) {
            apply(run.texts.member(name, method.name), method.line, method.decorators);
        }
    }
    if applied.is_empty() {
        return Vec::new();
    }
    let mut local = NumberMap::<Text, u32>::default();
    let declared = functions.iter().map(|function| (function.name.into(), function.line));
    for (name, line) in declared.chain(classes.iter().map(|class| (run.class_name(class), class.line))) {
        local.entry(name).or_insert(line);
    }
    let mut links = Vec::new();
    for (symbol, line, decorators) in applied {
        for text in decorators.of(model).iter().map(|text| run.text(*text)) {
            // A name that no text of the run has is one that nothing declares.
            let Some(name) = name_of(text).and_then(|name| run.texts.find(name)) else { continue };
            let own = || local.get(&name).filter(|_| name != symbol).map(|line| Hit { file, symbol: name, line: *line });
            let Some(target) = imported(name).or_else(own) else { continue };
            let decorator = Some(run.texts.keep(&capped(trim(text.strip_prefix('@').unwrap_or(text)))));
            links.push(Link { relation: SymbolLinkRelation::Decorates, decorator, ..Link::between((file, symbol, line), name, target) });
        }
    }
    links
}

// port: src/core/decorator-links.ts#capped@e99eed9f1911
fn capped(text: &str) -> Cow<'_, str> {
    shortened(text, MAX_TEXT, MAX_TEXT - 1)
}

/// The name of a decorator: `Cron` of `@Cron("0 * * * *")`.
fn name_of(text: &str) -> Option<&str> {
    js_regex!(r"^@?\s*([\p{ID_Start}_$][\p{ID_Continue}$]*)(?![\p{ID_Continue}$:.-])", "u").first_group(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tail::Links;
    use crate::tests::{class, classes, fields, function, functions, link_shown, method, with_run, Given};
    use crate::Made;
    use model::SymbolLinkStrategy;

    /// The links of a file: `who:line text > file symbol:line`. An import of `Cron` leads to the one of `clock.ts`.
    fn links(own: &[&str]) -> Vec<String> {
        let clock = functions(&[method("cron", 3), method("later", 4)]);
        with_run(Given::of(&link_api::Hooks::NONE, "", &[("clock.ts", &clock), ("match.ts", &fields(own))]), |cx| {
            let (clock, file) = (cx.file_of("clock.ts"), cx.file_of("match.ts"));
            let import = |name: &str, symbol: &str, line| {
                let link = Link::between((file, cx.name("(reference)"), 1), cx.name(name), Hit { file: clock, symbol: cx.name(symbol), line });
                Made { link: link.by(SymbolLinkStrategy::Reference), call: None }
            };
            let made = |name: &str, relation| {
                let mut made = import(name, "cron", 3);
                made.link.relation = relation;
                made
            };
            let reference = SymbolLinkRelation::Reference;
            let mut again = import("Cron", "later", 4);
            again.link.relation = reference;
            let mut tail = Tail::new(cx, Links::from_made(vec![made("Cron", reference), again, made("Called", SymbolLinkRelation::Calls)]));
            decorator_links(&mut tail).unwrap();
            let text = |text| cx.run.texts.get(text);
            let shown = |link: &Link| {
                assert_eq!(link.relation, SymbolLinkRelation::Decorates);
                format!(
                    "{}:{} {} {} > {}",
                    text(link.source_symbol),
                    link.source_line,
                    text(link.call_name),
                    text(link.decorator.unwrap()),
                    link_shown(cx.run, link)
                )
            };
            tail.links.iter().skip(3).map(|(_, link)| shown(link)).collect()
        })
    }

    fn decorated(texts: &str) -> String {
        format!(r#""decorators":[{texts}]"#)
    }

    #[test]
    fn what_is_decorated_is_linked_to_the_definition_of_the_decorator() {
        let play = |texts: &str| functions(&[function("play", [5, 6], &decorated(texts))]);
        assert_eq!(links(&[&play(r#""@Cron('0 * * * *')""#)]), ["play:5 Cron Cron('0 * * * *') > clock.ts cron:3"], "the first import of the name");
        assert_eq!(links(&[&play(r#""Cron""#)]), ["play:5 Cron Cron > clock.ts cron:3"]);
        for text in ["@Gone", "@Called", "@Cron.daily()", "@Cron-daily", "@Cron:daily", "@", "@play()"] {
            assert_eq!(links(&[&play(&format!("\"{text}\""))]), [""; 0], "{text}");
        }
    }

    #[test]
    fn a_function_or_a_class_of_the_file_is_what_the_name_means_where_no_import_is() {
        let reset = method("reset", 14);
        let marked = |name: &str, line: u32, of: &str| function(name, [line, line], &decorated(&format!("\"@{of} \"")));
        let own = functions(&[method("Logged", 1), method("Logged", 2), marked("play", 5, "Logged")]);
        let club = class("Club", [11, 19], &[marked("sign", 12, "Audited"), reset], &decorated(r#""@Logged()""#));
        let audited = class("Audited", [21, 29], &[], "");
        assert_eq!(
            links(&[&own, &classes(&[club, audited])]),
            ["play:5 Logged Logged > match.ts Logged:1", "Club:11 Logged Logged() > match.ts Logged:1", "Club.sign:12 Audited Audited > match.ts Audited:21"]
        );
    }

    #[test]
    fn the_text_of_a_decorator_is_cut_at_a_length() {
        let of = |length: usize| {
            let text = format!("Cron({})", "x".repeat(length - 6));
            let own = links(&[&functions(&[function("play", [5, 6], &decorated(&format!("\"{text}\"")))])]);
            let [link] = &own[..] else { panic!("one link") };
            (link.contains(&text), link.split(" > ").next().unwrap()["play:5 Cron ".len()..].chars().count())
        };
        assert_eq!(of(MAX_TEXT), (true, MAX_TEXT));
        assert_eq!(of(MAX_TEXT + 1), (false, MAX_TEXT));
    }

    #[test]
    fn a_name_begins_with_a_letter_of_any_script_and_ends_where_no_more_of_it_follows() {
        assert_eq!(name_of("@ Élan(1)"), Some("Élan"));
        assert_eq!(name_of("_logged"), Some("_logged"));
        assert_eq!(name_of("$logged2 "), Some("$logged2"));
        assert_eq!([name_of("@app.route('/')"), name_of("2nd"), name_of("@clock:run"), name_of("@@Cron")], [None; 4]);
    }
}
