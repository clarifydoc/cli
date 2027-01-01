//! What guards the routes of a class from another file: a class takes over the guards of the one that it extends, and the
//! nearest one that has any counts. A file says which guards each of its classes has, and which routes stand in a class that
//! has none and extends another. The project puts the two together.

use file_core::Guard;
use file_tree::Node;
use model::Writer;

use crate::index::Index;
use crate::records::{Json, Route, RouteFact};

/// What a guard says beside its text, there also where it is empty.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Says {
    /// It lets everyone in.
    Open,
    Roles,
    /// Whom it asks: schemes, policies, and classes where it names some.
    Asks,
}

/// A guard as a class or a method declares it.
#[derive(Clone)]
pub struct Declared {
    pub guard: Guard,
    pub says: Says,
}

/// Writes guards as a fact has them.
pub fn write_guards(out: &mut Writer, guards: &[Declared]) {
    out.key("guards").list(guards, |out, Declared { guard, says }| {
        let texts = |out: &mut Writer, key: &str, all: &[String]| {
            out.key(key).list(all, |out, text| out.text(text));
        };
        out.object(|out| {
            out.key("text").text(&guard.text);
            match says {
                Says::Open => {
                    out.key("anonymous").boolean(true);
                }
                Says::Roles => texts(out, "roles", &guard.roles),
                Says::Asks => {
                    texts(out, "schemes", &guard.schemes);
                    texts(out, "policies", &guard.policies);
                    if !guard.classes.is_empty() {
                        texts(out, "classes", &guard.classes);
                    }
                }
            }
        });
    });
}

/// A class with its guards.
pub struct GuardedClass<'t> {
    pub node: Node<'t>,
    pub name: &'t str,
    pub guards: Vec<Declared>,
    /// It extends another one.
    pub derived: bool,
}

/// The nodes in the order in which they are asked for a line: the one with the fewest lines first. A place in it is one in
/// `nodes`.
///
// port: src/extractors/plugins/shared/class-guards.ts#innermostClassAt@0c55f5895020
pub fn innermost_first(nodes: impl Iterator<Item = (u32, u32)>) -> impl Fn(u32) -> Option<usize> {
    let mut all: Vec<_> = nodes.enumerate().collect();
    all.sort_by_key(|(_, (start, end))| end - start);
    move |line| all.iter().find(|(_, (start, end))| (*start..=*end).contains(&line)).map(|(place, _)| *place)
}

/// The facts of a file: the guards of each class, and the lines of the routes in a class without one that extends another.
/// Classes with one name share those lines.
///
// port: src/extractors/plugins/shared/class-guards.ts#collectClassGuardFacts@35aa05f113ab
// port: src/extractors/plugins/shared/class-guards.ts#CLASS_GUARDS@5ced77b86564
// port: src/extractors/plugins/shared/class-guards.ts#CLASS_ROUTES@42f09650e06b
pub fn collect_class_guard_facts<'t>(index: &Index<'t>, classes: &[GuardedClass<'t>], routes: &[Route<'t>], facts: &mut Vec<RouteFact<'t>>) {
    let class_at = innermost_first(classes.iter().map(|class| (index.line(class.node), index.end_line(class.node))));
    let owned = routes.iter().filter(|route| route.kind == "api").filter_map(|route| Some((&classes[class_at(route.line)?], route.line)));
    let unguarded: Vec<_> = owned.filter(|(class, _)| class.guards.is_empty() && class.derived).map(|(class, line)| (class.name, line)).collect();
    for class in classes {
        let mut fact = |kind, data: String| facts.push(RouteFact { kind, line: index.line(class.node), owner: Some(class.name.into()), data: Json(data) });
        if !class.guards.is_empty() {
            fact("class-guards", Writer::text_of(|out| out.object(|out| write_guards(out, &class.guards))));
        }
        let mut lines: Vec<u32> = Vec::new();
        for (_, line) in unguarded.iter().filter(|(name, _)| *name == class.name) {
            if !lines.contains(line) {
                lines.push(*line);
            }
        }
        if !lines.is_empty() {
            let written = |out: &mut Writer| {
                out.key("lines").list(&lines, |out, line| {
                    out.whole((*line).into());
                });
            };
            fact("class-routes", Writer::text_of(|out| out.object(written)));
        }
    }
}
