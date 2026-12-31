//! The routes that a file registers with a router: `src/extractors/plugins/go/routes.ts`.

mod arguments;
mod guards;
mod handlers;
mod paths;
mod reading;
mod spans;
mod told;
mod values;

use std::ops::Range;

use file_program::{calls_between, CallList, Route, RouteFact};
use js_regex::js_regex;
use lookup::LookupSet;

use crate::syntax::statement_end;
use crate::text::{with_spaces, Text};
use crate::Go;

/// The routes of a file, read from its lines without samples (`Text::served`), and what it tells of routers that it is
/// given or hands on.
///
// port: src/extractors/plugins/go/routes.ts#extractGoRoutes@c64151ac9a7e
pub fn routes<'t>(text: &Text<'t>, facts: &mut Vec<RouteFact<'t>>) -> Vec<Route<'t>> {
    let mut reading = reading::Reading::new(text);
    (0..text.count()).for_each(|row| reading.read(row));
    reading.name_handlers();
    facts.extend(reading.told.into_iter().map(told::Told::fact));
    reading.routes
}

/// The names that the file hands on or stores without a call, as the fact that says so. None: it has no such name.
///
// port: src/extractors/plugins/go/routes.ts#goFunctionValueNames@8cf2f962dc32
pub fn function_values<'t>(text: &Text<'t>) -> Option<RouteFact<'t>> {
    /// Values that are no function, and variables that nearly each file hands on.
    // port: src/extractors/plugins/go/routes.ts#NEVER_REGISTERS@1574d0c41971
    const OTHERS: [&str; 16] = ["nil", "true", "false", "iota", "_", "err", "ctx", "c", "w", "r", "req", "res", "ok", "i", "id", "s"];
    let mut names = Vec::new();
    let mut seen = LookupSet::new();
    let spaced = with_spaces(text.served.text, text.forms);
    for (row, line) in spaced.split('\n').enumerate() {
        if js_regex::units(text.served.row(row)) > 400 {
            continue;
        }
        // port: src/extractors/plugins/go/routes.ts#VALUE_POSITION@6e947ac435e4
        let value = js_regex!(r"(?:[=,({:]|\breturn|^)[ \t]*&?((?:[A-Za-z_]\w*\.)*[A-Za-z_]\w*)[ \t]*(?=[,)}\]]|$)", "g");
        for name in value.match_all(line).filter_map(|found| found.get(1)) {
            let name = name.rsplit('.').next().unwrap_or(name);
            if !OTHERS.contains(&name) && seen.insert(name) {
                names.push(name);
            }
        }
    }
    if names.is_empty() {
        return None;
    }
    // port: src/extractors/plugins/go/routes.ts#FUNC_REF@0935fef1b36e
    Some(RouteFact::new("func-ref", 0, |out| out.key("names").list(names, |out, name| out.text(name))))
}

/// The calls of a function that is written where a route is registered, from behind its `{` to its `}`. Both are a line and
/// a byte of it, counted from 0. What follows in the same statement on that line is of the route too, and what stands behind
/// that is of the function around it.
pub fn closure_calls<'t>(text: &Text<'t>, begin: (usize, usize), end: (usize, usize)) -> CallList<'t> {
    let last = statement_end(text.forms.code[end.0].text, end.1 + 1);
    calls_between::<Go>(text.forms, begin, (end.0, last))
}

/// A line of a file, and what is made of it.
#[derive(Clone, Copy)]
pub struct At<'t, 'f> {
    pub text: &'f Text<'t>,
    pub row: usize,
}

impl<'t> At<'t, '_> {
    pub fn line(&self) -> &'t str {
        self.text.served.row(self.row)
    }

    /// The lines below that are less than `limit` away.
    pub fn below(&self, limit: usize) -> Range<usize> {
        self.row + 1..self.text.count().min(self.row + limit)
    }

    pub fn hold(&self, text: String) -> &'t str {
        self.text.forms.hold(text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    #[test]
    fn a_function_on_the_spot_has_its_calls() {
        with_text("r.Get(\"/clubs\", func(c Ctx) { find(c)\n\tc.Send() }).Bind(quiet(\";)\")); stop()\nstop()", |text| {
            let calls = closure_calls(text, (0, text.raw(0).find('{').unwrap() + 1), (1, text.raw(1).find('}').unwrap()));
            assert_eq!(calls.iter().map(|call| (&*call.name, call.line)).collect::<Vec<_>>(), [("find", 1), ("c.Send", 2), ("quiet", 2)]);
        });
        with_text("if open { r.Get(\"/clubs\", func(c Ctx) { find(c) }, audit(1)) } else { stop() }", |text| {
            let line = text.raw(0);
            let calls = closure_calls(text, (0, line.find("{ find").unwrap() + 1), (0, line.find("}, audit").unwrap()));
            assert_eq!(calls.iter().map(|call| &*call.name).collect::<Vec<_>>(), ["find", "audit"]);
        });
        with_text("r.Get(\"/clubs\", func(c Ctx) { find(c) }).Bind(func(c Ctx) { audit(c) }, []byte(key(1))); stop()", |text| {
            let line = text.raw(0);
            let calls = closure_calls(text, (0, line.find("{ find").unwrap() + 1), (0, line.find("}).Bind").unwrap()));
            assert_eq!(calls.iter().map(|call| &*call.name).collect::<Vec<_>>(), ["find", "audit", "key"]);
        });
    }

    #[test]
    fn a_name_without_a_call_is_a_value() {
        with_text("add(api.Clubs, err, \"x\")\n\tshow,\nreturn &docs.Get\na := b.C\nadd(d.E(1))\nadd(show)", |text| {
            let fact = function_values(text).unwrap();
            assert_eq!((fact.kind, fact.line, &*fact.data), ("func-ref", 0, r#"{"names":["Clubs","show","Get","C"]}"#));
        });
        with_text("a()", |text| assert_eq!(function_values(text), None));
        with_text("a = /* é */ show // 漢\nadd(b /* 🏆 */, c.D /* x */)\nadd(e\u{a0}, f)", |text| {
            assert_eq!(function_values(text).unwrap().data, r#"{"names":["show","b","D","f"]}"#);
        });
    }
}
