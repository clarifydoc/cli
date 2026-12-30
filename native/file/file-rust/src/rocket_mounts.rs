//! Where Rocket's routes are mounted (`src/extractors/plugins/rust/rocket-mounts.ts`).

use file_program::{Forms, RouteFact};
use js_regex::js_regex;
use model::{closing, trim, Hidden, Writer};

/// Routes that are served below a base.
struct Mount<'t> {
    base: String,
    mounts: Mounted<'t>,
    line: u32,
}

enum Mounted<'t> {
    /// What a function gives.
    By(&'t str),
    /// Those that are named there.
    Handlers(Vec<&'t str>),
}

/// A function that gives routes: the handlers that it names and the functions of that kind that it calls.
struct Giver<'t> {
    name: &'t str,
    handlers: Vec<&'t str>,
    includes: Vec<&'t str>,
}

/// The mounts, the functions that give routes and the names that they get, for the project to follow. Read of the lines
/// without comments.
///
// port: src/extractors/plugins/rust/rocket-mounts.ts#collectRocketFacts@33a2aa4b077a
// port: src/extractors/plugins/rust/rocket-mounts.ts#ROCKET_FACT@f7da264e6be0
pub fn fact<'t>(forms: &'t Forms<'t>) -> Option<RouteFact<'t>> {
    let text = forms.kept_text;
    if !text.contains("routes!") && !text.contains(".mount(") && !js_regex!(r"\bas\s+\w*routes\b").test(text) {
        return None;
    }
    let (mounts, givers, names) = (mounts(forms), givers(text), names(text));
    if mounts.is_empty() && givers.is_empty() && names.is_empty() {
        return None;
    }
    let texts = |out: &mut Writer, key: &str, all: &[&str]| out.key(key).list(all, |out, text| out.text(text));
    Some(RouteFact::new("rust:rocket", 1, |out| {
        out.key("mounts").list(&mounts, |out, Mount { base, mounts, line }| {
            out.object(|out| {
                out.key("base").text(base);
                match mounts {
                    Mounted::By(name) => out.key("fn").text(name),
                    Mounted::Handlers(handlers) => {
                        out.key("fn").text("");
                        texts(out, "handlers", handlers);
                    }
                }
                out.key("line").whole((*line).into());
            });
        });
        out.key("routeFns").list(&givers, |out, giver| {
            out.object(|out| {
                out.key("name").text(giver.name);
                texts(out, "handlers", &giver.handlers);
                texts(out, "includes", &giver.includes);
            });
        });
        out.key("aliases").list(&names, |out, (name, path)| {
            out.object(|out| {
                out.key("alias").text(name);
                out.key("path").text(path);
            });
        });
    }))
}

// port: src/extractors/plugins/rust/rocket-mounts.ts#MOUNT_RE@3e57de2a7592
fn mounts<'t>(forms: &'t Forms<'t>) -> Vec<Mount<'t>> {
    let mount =
        js_regex!(r#"\.mount\s*\(\s*(?:"([^"]*)"|\[([^\]]*)\]\s*\.\s*concat\s*\(\s*\))\s*,\s*(?:((?:\w+::)*\w+)\s*\(\s*\)|routes!\s*\[([^\]]*)\])"#, "g");
    let read = |found: js_regex::Match<'t>| {
        // Of `[base, "/api"].concat()` only what is written there is known.
        let written = |list| js_regex!(r#""([^"]*)""#, "g").match_all(list).filter_map(|piece| piece.get(1)).collect();
        let base = found.get(1).map_or_else(|| written(found.get(2).unwrap_or_default()), str::to_string);
        let mounts = match found.get(4) {
            Some(list) => Mounted::Handlers(list.split(',').map(trim).filter(|handler| !handler.is_empty()).collect()),
            None => Mounted::By(found.get(3).unwrap_or_default()),
        };
        Mount { base, mounts, line: forms.row_of(found.start()) as u32 + 1 }
    };
    mount.match_all(forms.kept_text).map(read).collect()
}

// port: src/extractors/plugins/rust/rocket-mounts.ts#ROUTE_FN_RE@a2b22f8dadaf
fn givers(text: &str) -> Vec<Giver<'_>> {
    let pattern = js_regex!(r"\bfn\s+(\w+)\s*\(\s*\)\s*->\s*Vec\s*<\s*(?:rocket::)?Route\s*>\s*\{", "g");
    pattern.match_all(text).filter_map(|found| Some(Giver::of(found.get(1)?, block(text, found.end() - 1)))).collect()
}

impl<'t> Giver<'t> {
    fn of(name: &'t str, body: &'t str) -> Self {
        let lists = js_regex!(r"\broutes!\s*\[([^\]]*)\]", "g").match_all(body).filter_map(|list| list.get(1));
        let last = |handler| trim(handler).rsplit("::").next();
        let handlers = lists.flat_map(|list| list.split(',')).filter_map(last).filter(|handler| !handler.is_empty()).collect();
        let calls = js_regex!(r"\b((?:\w+::)*\w+)\s*\(\s*\)", "g").match_all(body).filter_map(|call| call.get(1));
        let includes = calls.filter(|call| js_regex!(r"(?:^|::)\w*routes$").test(*call) && *call != name).collect();
        Giver { name, handlers, includes }
    }
}

/// What is inside the `{ … }` that opens at a place, without a look at strings. All that follows where nothing closes it.
///
// port: src/extractors/plugins/rust/rocket-mounts.ts#blockAt@7a2800f1ab30
fn block(text: &str, open: usize) -> &str {
    &text[open + 1..closing(text, open, Hidden::strings("", ""), "{}").unwrap_or(text.len())]
}

/// The new names that a file gives to what it hands on, each with the path it stands for.
fn names(text: &str) -> Vec<(&str, String)> {
    let uses = js_regex!(r"\bpub\s+use\s+([^;]+);", "g").match_all(text).filter_map(|found| found.get(1));
    let renamed = |of| {
        js_regex!(r"((?:\w+::)*\w+)\s+as\s+(\w+)", "g")
            .match_all(of)
            .filter_map(move |found| Some((found.get(2)?, [path_before(of, found.start()), found.get(1)?].concat())))
    };
    uses.flat_map(renamed).collect()
}

/// `club::` for a place in the brackets of `club::{ … }`.
///
// port: src/extractors/plugins/rust/rocket-mounts.ts#qualify@ab9a23882da2
fn path_before(of: &str, at: usize) -> &str {
    let head = of[..at].rfind('{').map_or("", |open| &of[..open]);
    js_regex!(r"((?:\w+::)*)\s*$").first_group(head).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_forms;

    fn read(text: &str) -> String {
        with_forms(text, |forms| fact(forms).map(|fact| fact.data).unwrap_or_default())
    }

    #[test]
    fn a_mount_names_a_function_or_handlers() {
        let text = "rocket::build()\n    .mount(\"/api\", api::club_routes())\n    .mount([base, \"/a\", \"/b\"].concat(), routes![kick, bay::park, ])";
        assert_eq!(
            read(text),
            r#"{"mounts":[{"base":"/api","fn":"api::club_routes","line":2},{"base":"/a/b","fn":"","handlers":["kick","bay::park"],"line":3}],"routeFns":[],"aliases":[]}"#
        );
    }

    #[test]
    fn a_function_gives_routes_of_its_own_and_of_others() {
        let text = "pub fn routes() -> Vec<rocket::Route> {\n    let mut all = routes![kick, bay::park];\n    if a { all.append(&mut bays::routes()); }\n    routes(); play();\n    all\n}\nfn other() { kit_routes() }";
        assert_eq!(read(text), r#"{"mounts":[],"routeFns":[{"name":"routes","handlers":["kick","park"],"includes":["bays::routes"]}],"aliases":[]}"#);
        assert!(read("fn a() -> Vec<Route> { routes![kick]").contains(r#""handlers":["kick"]"#));
    }

    #[test]
    fn a_name_stands_for_a_path() {
        let text = "pub use crate::api::{ core::routes as core_routes, bays::{routes as bay_routes} };\npub use a::routes as b;\nuse c as routes;";
        assert_eq!(
            read(text),
            r#"{"mounts":[],"routeFns":[],"aliases":[{"alias":"core_routes","path":"crate::api::core::routes"},{"alias":"bay_routes","path":"bays::routes"},{"alias":"b","path":"a::routes"}]}"#
        );
        assert_eq!((read("use c as routes;"), read("fn kick() {}")), (String::new(), String::new()));
    }
}
