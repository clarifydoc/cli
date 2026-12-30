//! The handler that an argument of a registration names, and what it is wrapped in.

use js_regex::js_regex;
use model::trim;

use super::arguments::arguments_in;
use super::guards::{is_string, is_transparent, is_value_word, Guard};
use super::At;

/// A handler and the steps before it.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Handled<'t> {
    pub handler: Option<&'t str>,
    pub guards: Vec<Guard<'t>>,
}

/// A call around a value.
#[derive(Clone, Copy)]
struct Wrapper<'t> {
    callee: &'t str,
    text: &'t str,
}

/// A function that the calls of an argument hold.
struct Found<'t> {
    name: &'t str,
    /// From the outermost one on.
    wrappers: Vec<Wrapper<'t>>,
    /// One of the calls says that it takes the handler.
    stated: bool,
}

/// Whether a call says that what it is given is the handler: `timeout.WithHandler(h)`.
fn names_handler(callee: &str) -> bool {
    // port: src/extractors/plugins/go/routes.ts#STATES_HANDLER_RE@edb3c6f90294
    // port: src/extractors/plugins/go/routes.ts#namesGuard@14032402f91e
    js_regex!(r"(?:^|\.)(?:With)?Handler(?:Func)?$").test(callee)
}

// port: src/extractors/plugins/go/routes.ts#CALL_SHAPE_RE@be204bb05a29
fn call_of(text: &str) -> Option<(&str, &str)> {
    let found = js_regex!(r"^([\w.]+)\s*\(([\s\S]*)\)$").exec(text, 0)?;
    // With the bracket that ends it: quotes that stay open reach over that one too.
    Some((found.get(1)?, &text[found.span(2)?.start..]))
}

struct Search<'t, 'v> {
    is_value: &'v mut dyn FnMut(&str) -> bool,
    found: Vec<Found<'t>>,
    /// The calls that make a handler of values.
    factories: Vec<Found<'t>>,
}

impl<'t> Search<'t, '_> {
    fn visit(&mut self, inner: &'t str, wrappers: &[Wrapper<'t>], stated: bool) {
        let Some((own, around)) = wrappers.split_last() else { return };
        for argument in arguments_in(inner).list {
            if is_string(argument) {
                continue;
            }
            if js_regex!(r"^[A-Za-z_][\w.]*$").test(argument) {
                if is_value_word(argument) {
                    continue;
                }
                if !stated && !is_transparent(own.callee) && !names_handler(own.callee) && (self.is_value)(argument) {
                    if !self.factories.iter().any(|known| known.name == own.callee) {
                        self.factories.push(Found { name: own.callee, wrappers: around.to_vec(), stated });
                    }
                    continue;
                }
                self.found.push(Found { name: argument, wrappers: wrappers.to_vec(), stated });
                continue;
            }
            if let Some((callee, inner)) = call_of(argument).filter(|_| wrappers.len() < 4) {
                let wrappers = [wrappers, &[Wrapper { callee, text: argument }]].concat();
                self.visit(inner, &wrappers, stated || names_handler(callee));
            }
        }
    }
}

/// The handler that an argument is, or the one function that the calls hold which it is made of. A call that is given
/// nothing but values makes the handler itself. `is_value` says whether a name is a variable that holds data.
///
// port: src/extractors/plugins/go/routes.ts#unwrapHandler@4984e1d9cc86
pub fn unwrapped<'t>(argument: &'t str, at: At<'t, '_>, is_value: &mut dyn FnMut(&str) -> bool) -> Handled<'t> {
    let argument = trim(argument);
    if js_regex!(r"^[\w.]+$").test(argument) {
        return Handled { handler: Some(argument), guards: Vec::new() };
    }
    let Some((callee, inner)) = call_of(argument) else { return Handled::default() };
    let top = [Wrapper { callee, text: argument }];
    let mut search = Search { is_value, found: Vec::new(), factories: Vec::new() };
    search.visit(inner, &top, names_handler(callee));
    let Search { found, factories, .. } = search;
    let guards = |wrappers: &[Wrapper<'t>], is_guard: &dyn Fn(&Wrapper) -> bool| {
        wrappers.iter().filter(|wrapper| !is_transparent(wrapper.callee) && is_guard(wrapper)).map(|wrapper| Guard::of(wrapper.text, at)).collect()
    };
    if let ([], [factory]) = (&found[..], &factories[..]) {
        return Handled { handler: Some(factory.name), guards: guards(&factory.wrappers, &|_| true) };
    }
    let mut stated = found.iter().filter(|found| found.stated);
    let picked = match (stated.next(), stated.next(), &found[..]) {
        (Some(one), None, _) | (None, None, [one]) => Some(one),
        _ => None,
    };
    let wrappers = picked.map_or(&top[..], |picked| &picked.wrappers);
    // A call that names the handler is an option of the one around it.
    Handled { handler: picked.map(|picked| picked.name), guards: guards(wrappers, &|wrapper| !names_handler(wrapper.callee) || wrapper.callee == callee) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    fn read(argument: &'static str) -> (Option<String>, Vec<String>) {
        with_text("", |text| {
            let handled = unwrapped(argument, At { text, row: 0 }, &mut |name| matches!(name, "db" | "s.db"));
            (handled.handler.map(str::to_owned), handled.guards.iter().map(|guard| guard.text.to_owned()).collect())
        })
    }

    #[test]
    fn a_handler_is_found_in_its_wrappers() {
        for (argument, handler, guards) in [
            ("h.Show", Some("h.Show"), vec![]),
            ("auth(h.Show)", Some("h.Show"), vec!["auth(h.Show)"]),
            ("http.HandlerFunc(h.Show)", Some("h.Show"), vec![]),
            (
                "a.New(a.WithTime(5*time.Second), a.WithHandler(h.Ping), h.Late)",
                Some("h.Ping"),
                vec!["a.New(a.WithTime(5*time.Second), a.WithHandler(h.Ping), h.Late)"],
            ),
            ("otel.NewHandler(http.HandlerFunc(h), \"x\")", Some("h"), vec!["otel.NewHandler(http.HandlerFunc(h), \"x\")"]),
            ("chain(h.A, h.B)", None, vec!["chain(h.A, h.B)"]),
            ("clubs.List(db)", Some("clubs.List"), vec![]),
            ("auth(clubs.List(s.db, nil))", Some("clubs.List"), vec!["auth(clubs.List(s.db, nil))"]),
            ("clubs.List(\"db\")", None, vec!["clubs.List(\"db\")"]),
            ("func(c *gin.Context) {", None, vec![]),
            ("a(b(c(d(h))))", Some("h"), vec!["a(b(c(d(h))))", "b(c(d(h)))", "c(d(h))", "d(h)"]),
            ("a(b(c(d(e(h)))))", None, vec!["a(b(c(d(e(h)))))"]),
            ("clubs.WithHandler(db)", Some("db"), vec!["clubs.WithHandler(db)"]),
        ] {
            assert_eq!(read(argument), (handler.map(str::to_owned), guards.iter().map(|text: &&str| text.to_string()).collect()), "{argument}");
        }
    }
}
