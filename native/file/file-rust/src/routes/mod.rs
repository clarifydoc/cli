//! The routes of axum, actix-web and Rocket (`src/extractors/plugins/rust/routes.ts`).

mod attributes;
mod chains;
mod guards;
mod scopes;
mod told;

use std::rc::Rc;

use file_core::{joined_path, Auth, Guard};
use file_program::{Forms, Route, RouteFact};
use js_regex::js_regex;

use crate::syntax::closing;
use chains::Reading;

/// The routes that a file registers, read of its lines without comments. What only the project can follow goes to `facts`.
///
// port: src/extractors/plugins/rust/routes.ts#extractRustRoutes@23991eab6d13
pub fn routes<'t>(forms: &'t Forms<'t>, facts: &mut Vec<RouteFact<'t>>) -> Vec<Route<'t>> {
    let mut reading = Reading::new(forms);
    (0..forms.count()).for_each(|row| reading.read_line(row));
    let Reading { found, mut routers, layers, bound, scopes, .. } = reading;
    // A router in a variable that nothing nests is served where its function's is.
    for (router, function) in bound {
        routers.nest(router, "", function);
    }
    if !found.is_empty() || !routers.elsewhere.is_empty() {
        facts.push(routers.fact(forms.kept_text));
    }
    let placed = |Found { mut route, owner, layers: own_layers, own }| {
        let around = routers.around(owner);
        let prefix: String = around.iter().rev().map(|(_, nest)| &*nest.prefix).collect();
        let mut path = route.path.into_owned();
        if !prefix.is_empty() {
            path = joined_path(&prefix, &path);
        }
        let service = route.handler.as_deref().and_then(|handler| scopes.service(handler));
        if let Some(service) = service.filter(|service| !service.prefix.is_empty()) {
            path = joined_path(&service.prefix, &path);
        }
        route.path = path.into();
        let of_routers = around.iter().rev().filter_map(|(router, _)| layers.get(router)).flatten();
        let inherited: Vec<&Guard> = service.iter().flat_map(|service| &service.guards).chain(of_routers).chain(&own_layers).map(|guard| &**guard).collect();
        route.middleware = inherited.iter().copied().chain(own.iter().map(|guard| &**guard)).map(|guard| guard.text.clone().into()).collect();
        let asking = |guard: &&Guard| guard.is_auth();
        route.auth = Auth::of(inherited.iter().copied().filter(asking), own.iter().map(|guard| &**guard).filter(asking)).map(Auth::into_owned);
        route
    };
    found.into_iter().map(placed).collect()
}

/// A route, before it is known where its router is served.
struct Found<'t> {
    route: Route<'t>,
    /// The router that it is added to: a function, or a variable in one (`play#clubs:4`).
    owner: &'t str,
    /// What is laid around it later in its chain.
    layers: Vec<Rc<Guard>>,
    /// What its own handler asks for.
    own: Vec<Rc<Guard>>,
}

/// What stands in the brackets that are opened at a place.
struct Balanced<'t> {
    inside: &'t str,
    /// The place behind the last bracket. Where there is none, the end of the text.
    end: usize,
    is_closed: bool,
}

impl<'t> Balanced<'t> {
    // port: src/extractors/plugins/rust/routes.ts#balanced@742b4b96c7b1
    fn of(text: &'t str, open: usize) -> Self {
        match closing(text, open) {
            Some(close) => Balanced { inside: &text[open + 1..close], end: close + 1, is_closed: true },
            None => Balanced { inside: &text[open + 1..], end: text.len(), is_closed: false },
        }
    }
}

/// Whether the next line that is not blank goes on with a chain: `.route(…)`.
///
// port: src/extractors/plugins/rust/routes.ts#nextLineContinues@3fdd66c02811
fn goes_on(forms: &Forms, row: usize) -> bool {
    forms.kept[row + 1..].iter().find(|line| !line.is_blank()).is_some_and(|line| js_regex!(r"^\s*\.").test(line.text))
}
