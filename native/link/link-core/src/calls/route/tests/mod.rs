//! The links of a route over small projects. What a name means by the rules of a call is said by the test.

mod handler;
mod middleware;
mod overrides;
mod search;

use super::RouteLinks;
use crate::tests::{fields, function, import, imports, list, object, with_shared, Given};
use crate::{Cx, Link, Res};
use link_api::Hooks;
use model::{CallInfoKind, Confidence, SymbolLinkStrategy};

/// The file with the route, which is on line 30.
const ROUTES: &str = "src/routes.ts";

/// What the rules of a call find: the caller it is asked for, the file, the symbol and its line, and the rule.
type Meaning<'a> = (&'a str, &'a str, &'a str, u32, SymbolLinkStrategy);

/// The languages of the files.
const SHARED: &str = r#""languageOfExtension":{".ts":"typescript",".tsx":"typescript",".py":"python"},"familyOfExtension":{"ts":"web","tsx":"web","py":"python"},"matchExtensions":[".ts",".tsx",".py"]"#;

/// The caller of the links of the route.
const ROUTE: &str = "route:GET /clubs";

struct Project<'a> {
    files: Vec<(&'a str, String)>,
    /// By the name, and `>` before it where it is asked for through an import.
    means: Vec<(&'a str, Meaning<'a>)>,
    stated: &'a str,
    hooks: &'static Hooks,
    sub_projects: &'a str,
}

impl<'a> Project<'a> {
    fn of<const N: usize>(files: [(&'a str, String); N]) -> Self {
        Project { files: files.into(), means: Vec::new(), stated: "", hooks: &Hooks::NONE, sub_projects: "[]" }
    }

    fn means(mut self, name: &'a str, meaning: Meaning<'a>) -> Self {
        self.means.push((name, meaning));
        self
    }

    /// Asks about the route with these fields, which the first file holds beside its own.
    fn ask<T>(&self, route: &str, ask: impl FnOnce(RouteLinks) -> T) -> T {
        let rest = [r#""line":30"#, r#""kind":"api""#].into_iter().filter(|field| !route.contains(field.split(':').next().unwrap()));
        let row = object(&[r#""httpMethod":"GET","path":"/clubs","middleware":[],"calls":[]"#, &fields(&rest.collect::<Vec<_>>()), route]);
        let first = fields(&[&self.files[0].1, &list("routes", &[row])]);
        let mut files: Vec<(&str, &str)> = self.files.iter().map(|(path, holds)| (*path, holds.as_str())).collect();
        files[0].1 = &first;
        let given =
            Given { files: &files, stated: self.stated, hooks: self.hooks, sub_projects: self.sub_projects, language: "typescript", ..Given::default() };
        with_shared(
            SHARED,
            given,
            |_, _| (),
            |cx| {
                let texts = &cx.run.texts;
                let resolve: super::Resolve = &|site| {
                    let name = if site.kind == CallInfoKind::CrossFile { format!(">{}", texts.get(site.name)) } else { texts.get(site.name).to_owned() };
                    let asked = |(known, meaning): &&(&str, Meaning)| *known == name && meaning.0 == texts.get(site.symbol);
                    let made = self.means.iter().find(asked).map(|(_, (_, path, symbol, line, strategy))| {
                        let link = cx.call_link(site, (cx.file_of(path), cx.name(symbol), *line), Confidence::Inferred, *strategy);
                        Link { target_column: model::Num::new(9), ..link }
                    });
                    Ok(made)
                };
                let file = cx.file_of(self.files[0].0);
                let route = &cx.run.analysis(file).routes.of(cx.run.model())[0];
                ask(RouteLinks { cx, resolve, file, route, symbol: cx.name(ROUTE) })
            },
        )
    }

    /// The links to the handler of the route.
    fn handler(&self, handler: &str, more: &str) -> Vec<String> {
        self.ask(&fields(&[&format!(r#""handler":"{}""#, handler.replace('\\', "\\\\")), more]), |links| {
            told(links.cx, links.handler_links(links.cx.name(handler)))
        })
    }
}

/// The links as text: `src/club.ts Club.list:5 Direct Extracted`. Each is the route's.
fn told(cx: Cx, links: Res<impl IntoIterator<Item = Link>>) -> Vec<String> {
    let texts = &cx.run.texts;
    let one = |link: Link| {
        assert_eq!((texts.get(link.source_symbol), link.source_file), (ROUTE, cx.file_of(cx.run.path(cx.run.files()[0].file_path))));
        let sure = link.confidence.map_or(String::new(), |confidence| format!(" {confidence:?}"));
        format!("{} {}:{} {:?}{sure}", cx.run.path(link.target_file), texts.get(link.target_symbol), link.target_line, link.strategy)
    };
    links.unwrap().into_iter().map(one).collect()
}

/// `play` around the route and functions of these names, a line each.
fn declares(names: &[&str]) -> String {
    list("functions", &(1..).zip(names).map(|(line, name)| function(name, [line, line], "")).collect::<Vec<_>>())
}

fn importing(source: &str, name: &str, more: &str) -> String {
    imports(&[import(source, &fields(&[&format!(r#""specifiers":["{name}"]"#), more]))])
}
