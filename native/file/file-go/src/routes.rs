//! The routes that a file registers with a router: `src/extractors/plugins/go/routes.ts`. Not written yet: no file has one.

use std::ops::Range;

use file_program::{calls_in, CallList, Language, Route, RouteFact};

use crate::text::Text;
use crate::Go;

/// The routes of a file (`extractGoRoutes`), read from its lines without samples (`Text::served`), and what it tells of
/// routers that it is given or hands on.
pub fn routes<'t>(_text: &Text<'t>, _facts: &mut Vec<RouteFact<'t>>) -> Vec<Route<'t>> {
    Vec::new()
}

/// The names that the file hands on or stores without a call (`goFunctionValueNames`), as the fact that says so. None: it
/// has no such name.
pub fn function_values<'t>(_text: &Text<'t>) -> Option<RouteFact<'t>> {
    None
}

/// The calls of a function that is written where a route is registered. Its body begins at a place, in bytes, of a line and
/// goes on over the lines behind it; all are counted from 0.
#[cfg_attr(not(test), expect(dead_code, reason = "what a route with its handler on the spot has"))]
pub fn closure_calls<'t>(text: &Text<'t>, begin: (usize, usize), rows: Range<usize>) -> CallList<'t> {
    calls_in(text.forms, Go::chains, Some(begin), rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    #[test]
    fn a_function_on_the_spot_has_its_calls() {
        with_text("r.Get(\"/clubs\", func(c Ctx) { find(c)\n\tc.Send()\n})\nstop()", |text| {
            let calls = closure_calls(text, (0, text.raw(0).find('{').unwrap() + 1), 1..2);
            assert_eq!(calls.iter().map(|call| (&*call.name, call.line)).collect::<Vec<_>>(), [("find", 1), ("c.Send", 2)]);
        });
    }
}
