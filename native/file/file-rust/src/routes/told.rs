//! What a file tells of its routers, for the project to follow into other files.

use std::borrow::Cow;

use file_program::RouteFact;
use js_regex::js_regex;
use model::{is_word, trim, Ordered};

/// The prefix that the routes of a router are served below, and the router that says so.
pub struct Nest<'t> {
    pub prefix: String,
    pub owner: &'t str,
}

/// A router of another file: what makes it, as it is written, and where it is served.
pub struct Elsewhere<'t> {
    pub callee: &'t str,
    pub nest: Nest<'t>,
}

/// The routers of a file, each by the function that gives it or the variable that holds it.
#[derive(Default)]
pub struct Routers<'t> {
    pub nests: Ordered<&'t str, Nest<'t>>,
    pub elsewhere: Vec<Elsewhere<'t>>,
    /// The router that each line with a route adds it to.
    pub owners: Vec<(u32, &'t str)>,
}

impl<'t> Routers<'t> {
    /// Says where a router is served, where nothing said it before.
    pub fn nest(&mut self, router: &'t str, prefix: &str, owner: &'t str) {
        self.nests.get_or_set(router, || Nest { prefix: prefix.to_string(), owner });
    }

    pub fn nest_elsewhere(&mut self, callee: &'t str, prefix: String, owner: &'t str) {
        self.elsewhere.push(Elsewhere { callee, nest: Nest { prefix, owner } });
    }

    /// The router of a line is the last one that is named.
    pub fn own(&mut self, line: u32, owner: &'t str) {
        self.owners.pop_if(|last| last.0 == line);
        self.owners.push((line, owner));
    }

    /// The router and those that it is served in, up to one that nothing serves.
    pub fn around(&self, router: &'t str) -> Vec<(&'t str, &Nest<'t>)> {
        let mut all: Vec<(&str, &Nest)> = Vec::new();
        let mut router = router;
        while let Some(nest) = self.nests.get(router).filter(|_| all.iter().all(|(known, _)| *known != router)) {
            all.push((router, nest));
            router = nest.owner;
        }
        all
    }

    // port: src/extractors/plugins/rust/routes.ts#RUST_NEST_FACT@ce2e0eb54048
    pub fn fact(&self, text: &'t str) -> RouteFact<'t> {
        RouteFact::new("rust:nest", 1, |out| {
            out.key("local").list(self.nests.rows(), |out, (name, nest)| {
                out.object(|out| {
                    out.key("fn").text(name);
                    out.key("prefix").text(&nest.prefix);
                    out.key("owner").text(nest.owner);
                });
            });
            out.key("calls").list(&self.elsewhere, |out, Elsewhere { callee, nest }| {
                out.object(|out| {
                    out.key("prefix").text(&nest.prefix);
                    out.key("callee").text(callee);
                    out.key("owner").text(nest.owner);
                });
            });
            out.key("owners").object(|out| self.owners.iter().for_each(|(line, owner)| out.key(&line.to_string()).text(owner)));
            out.key("uses").object(|out| used(text).iter().for_each(|(name, path)| out.key(name).text(path)));
        })
    }
}

/// The names that a file imports, each with its path. Lists in lists are not read.
///
// port: src/extractors/plugins/rust/routes.ts#useMap@10faa72f2637
fn used(text: &str) -> Vec<(&str, Cow<'_, str>)> {
    let mut names: Ordered<&str, Cow<str>> = Ordered::default();
    for found in js_regex!(r"^[^\S\r\n\u2028\u2029]*(?:pub(?:\([^)]*\))?\s+)?use\s+([^;]+);", "gm").match_all(text) {
        let of = trim(found.get(1).unwrap_or_default());
        let (head, items) = match js_regex!(r"^((?:\w+::)*)\{([^}]*)\}$").exec(of, 0) {
            Some(list) => (list.get(1).unwrap_or_default(), list.get(2).unwrap_or_default().split(',').map(trim).collect()),
            None => ("", vec![of]),
        };
        for item in items {
            let mut parts = js_regex!(r"\s+as\s+").split(item, Some(2)).into_iter().flatten();
            let path = parts.next().unwrap_or_default();
            let name = parts.next().or_else(|| path.rsplit("::").next()).unwrap_or_default();
            // An object of the TypeScript takes no text as its `__proto__`.
            if !name.is_empty() && name.chars().all(is_word) && name != "__proto__" {
                names.set(name, if head.is_empty() { path.into() } else { [head, path].concat().into() });
            }
        }
    }
    names.into_object_rows(|name| name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_imported_with_its_path() {
        let text = "use league::clubs;\npub(crate) use crate::{\n    kits::routes as kit_routes,\n    bays, a::{b, c},\n};\nuse a::b as __proto__; use kit;\n    use a::*;\nuse m::9;\nuse n::clubs;";
        let names: Vec<_> = used(text).into_iter().map(|(name, path)| format!("{name}={path}")).collect();
        assert_eq!(names, ["9=m::9", "clubs=n::clubs"]);
        let names: Vec<_> = used("use crate::{\n    kits::routes as kit_routes,\n    bays,\n};\nuse a::b\n  as c;")
            .into_iter()
            .map(|(name, path)| format!("{name}={path}"))
            .collect();
        assert_eq!(names, ["kit_routes=crate::kits::routes", "bays=crate::bays", "c=a::b"]);
    }

    #[test]
    fn a_router_is_served_in_others() {
        let mut routers = Routers::default();
        routers.nest("clubs", "/clubs", "api");
        routers.nest("clubs", "/kits", "main");
        routers.nest("api", "/api", "clubs");
        assert_eq!(routers.around("clubs").iter().map(|(name, nest)| (*name, &*nest.prefix)).collect::<Vec<_>>(), [("clubs", "/clubs"), ("api", "/api")]);
        assert_eq!(routers.around("kits").len(), 0);
        routers.own(2, "api");
        routers.own(2, "clubs");
        routers.nest_elsewhere("bays::routes", String::new(), "api");
        assert_eq!(
            routers.fact("use a::b;").data,
            r#"{"local":[{"fn":"clubs","prefix":"/clubs","owner":"api"},{"fn":"api","prefix":"/api","owner":"clubs"}],"calls":[{"prefix":"","callee":"bays::routes","owner":"api"}],"owners":{"2":"clubs"},"uses":{"b":"a::b"}}"#
        );
    }
}
