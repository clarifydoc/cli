//! The routes that a controller has from the class it extends. The methods of a base class are served under the path of each
//! controller that extends it. A file says of each of its classes which path it has and what each of its routes adds to it. The
//! project follows the classes through the files and copies the routes.

use file_tree::Node;
use js_regex::js_regex;
use model::Writer;

use super::class_guards::{innermost_first, write_guards, Declared};
use super::route_paths::join_rooted_path;
use crate::index::Index;
use crate::records::{Json, Route, RouteFact};

pub struct RoutedClass<'t> {
    pub node: Node<'t>,
    pub name: &'t str,
    pub controller: bool,
    pub abstract_class: bool,
    /// Its own routes are served, and not only those of the classes that extend it.
    pub mounts_own: bool,
    /// Its path as it is written.
    pub prefix: String,
    /// The path is a constant of another module.
    pub prefix_is_name: bool,
    pub guards: Vec<Declared>,
    pub versions: Vec<String>,
    /// It extends another one.
    pub derived: bool,
}

/// What a route adds to the path of its class, where that path is a constant: its template is the constant and its own path.
///
// port: src/extractors/plugins/shared/inherited-routes.ts#tailAfterConstant@505c6c0570cb
fn behind_name<'r>(route: &'r Route) -> Option<&'r str> {
    let template = route.path_template.as_deref().unwrap_or_default();
    let written = js_regex!(r"^\/?\$\{[^}]*\}([^$]*)$").first_group(template)?;
    let rooted = |path: &str| join_rooted_path(&[Some(path)], false);
    (rooted(written) == rooted(&route.path)).then_some(&*route.path)
}

/// What a path adds to the one that it begins with.
///
// port: src/extractors/plugins/shared/inherited-routes.ts#tailUnder@55dcb860d57d
fn behind<'r>(prefix: &str, path: &'r str) -> Option<&'r str> {
    let root = join_rooted_path(&[Some(prefix)], false);
    if root == "/" {
        return Some(path);
    }
    path.strip_prefix(&*root).filter(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// The facts of a file: one for each class with routes, and one for each controller that extends a class.
///
// port: src/extractors/plugins/shared/inherited-routes.ts#collectInheritedRouteFacts@8c0c06b76bd6
// port: src/extractors/plugins/shared/inherited-routes.ts#INHERITED_ROUTES@c8ea7a85d6dc
pub fn collect_inherited_route_facts<'t>(index: &Index<'t>, classes: &[RoutedClass<'t>], routes: &[Route<'t>], facts: &mut Vec<RouteFact<'t>>) {
    let class_at = innermost_first(classes.iter().map(|class| (index.line(class.node), index.end_line(class.node))));
    let mut own: Vec<Vec<&Route>> = vec![Vec::new(); classes.len()];
    for route in routes.iter().filter(|route| route.kind == "api" && !route.mount) {
        if let Some(place) = class_at(route.line) {
            own[place].push(route);
        }
    }
    for (class, own) in classes.iter().zip(own) {
        if own.is_empty() && !(class.controller && class.derived) {
            continue;
        }
        let data = Writer::text_of(|out| {
            out.object(|out| {
                out.key("controller").boolean(class.controller);
                out.key("abstract").boolean(class.abstract_class);
                out.key("mountsOwnRows").boolean(class.mounts_own);
                out.key("prefix").text(&class.prefix);
                if class.prefix_is_name {
                    out.key("prefixIsRef").boolean(true);
                }
                write_guards(out, &class.guards);
                out.key("versions").list(&class.versions, |out, version| out.text(version));
                out.key("routes").list(&own, |out, route| {
                    let tail = match route.path_template {
                        _ if class.prefix_is_name => behind_name(route),
                        Some(ref template) if !template.is_empty() => None,
                        _ => behind(&class.prefix, &route.path),
                    };
                    out.object(|out| {
                        out.key("line").whole(route.line.into());
                        out.key("httpMethod").text_or_null(route.http_method.as_deref());
                        out.key("handler").text_or_null(route.handler.as_deref());
                        out.key("tail").text_or_null(tail);
                    });
                });
            });
        });
        facts.push(RouteFact { kind: "inherited-routes", line: index.line(class.node), owner: Some(class.name.into()), data: Json(data) });
    }
}
