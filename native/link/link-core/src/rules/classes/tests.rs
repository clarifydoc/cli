//! What a call names, asked through the run. Each file is about one part of the way from the name to the class.

mod bare_nested;
mod entries;
mod heads;
mod library_package;
mod members;
mod namesakes;
mod paths;
mod specialization;
mod strangers;
mod stray;
mod written_path;

use crate::tests::{class, classes, fields, function, playing, with_shared, Given, PATH_HOOKS};
use crate::{Cx, Link, Res, Site};
use link_api::{Hooks, Lexical, Text};
use model::{Confidence, SymbolLinkStrategy};

/// A class goes by its name as it is written, and the names of the classes around a line are open there.
static BY_PATH_OF_NAME: Hooks = Hooks {
    lexical_constants: &Lexical {
        path_of: Some(|class, _, run| run.texts.get(run.class_name(class)).to_string()),
        nesting: Some(|classes, line, run| {
            let open = classes.iter().rev().filter(|class| class.line <= line && line <= class.end_line);
            open.map(|class| run.texts.get(run.class_name(class)).to_string()).collect()
        }),
    },
    ..Hooks::NONE
};

/// A class on lines 1 to 9.
fn plain(name: &str) -> String {
    class(name, [1, 9], &[], "")
}

fn package(name: &str, holds: &str) -> String {
    fields(&[&crate::tests::package(name), holds])
}

/// The paths of the files that production code on line 5 of the first file can mean by `Club`, out of all that declare it.
fn meant(cx: Cx, written: &str, class: &str) -> Vec<String> {
    let own = cx.run.files()[0].file_path;
    let declaring = cx.tables.class_files.of(cx.name(class)).to_vec();
    let left = cx.without_stray_tests(own, 5, cx.name(written), cx.name(class), declaring).unwrap();
    left.into_iter().map(|file| cx.run.path(file).to_string()).collect()
}

/// A class whose methods each take the line after it.
fn having(name: &str, line: u32, methods: &[&str], more: &str) -> String {
    let methods: Vec<String> = (line + 1..).zip(methods).map(|(line, method)| function(method, [line; 2], "")).collect();
    class(name, [line, line + 8], &methods, more)
}

fn holds(rows: &[String], more: &str) -> String {
    fields(&[&classes(rows), more])
}

type Rule = for<'r, 'm> fn(Cx<'r, 'm>, Site<'m>, &[Text]) -> Res<Option<Link>>;

/// What the rule gives for the call on line 5 of the first file, in a language of one family.
fn linked(rule: Rule, (hooks, stated, loaded): (&'static Hooks, &str, &str), caller: &str, files: &[(&str, &str)]) -> String {
    let shared = r#""languageOfExtension":{".scala":"scala"},"familyOfExtension":{"scala":"pitch"}"#;
    with_shared(
        shared,
        Given { language: "scala", hooks, stated, loaded, files, ..Given::default() },
        |_, _| (),
        |cx| {
            let site = cx.site(cx.run.path(cx.run.files()[0].file_path), caller, 5);
            let Some(link) = rule(cx, site, &cx.dotted_parts(site.name)).unwrap() else { return "none".to_string() };
            let (file, symbol) = (cx.run.path(link.target_file).trim_end_matches(".scala"), cx.run.texts.get(link.target_symbol));
            format!("{file} {symbol}:{} {:?} {:?}", link.target_line, link.strategy, link.confidence.expect("the rule says it"))
        },
    )
}

/// The same for the call of `play` in `a.scala`, beside the other files.
fn linked_beside(rule: Rule, stated: &str, own: &str, others: &[(&str, &str)]) -> String {
    let files: Vec<(&str, &str)> = [("a.scala", own)].into_iter().chain(others.iter().copied()).collect();
    linked(rule, (&PATH_HOOKS, stated, ""), "play", &files)
}

/// The link, or one to `miss` where the rule says that the path names a type that lacks the member.
fn or_miss<'m>(cx: Cx<'_, 'm>, site: Site<'m>, link: Option<Link>, miss: bool) -> Res<Option<Link>> {
    if link.is_some() || !miss {
        return Ok(link);
    }
    cx.make_link(site, (site.file, cx.name("miss"), 0), Confidence::Inferred, SymbolLinkStrategy::Direct).map(Some)
}
