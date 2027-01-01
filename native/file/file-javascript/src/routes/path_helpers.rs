//! Functions that register a route on a router and at a path that they are both given, and what a file binds and makes as routers.
//!
//! ```text
//! function mountTable(app, routePath) { app.get(routePath, showTable); }
//! mountTable(app, "/leagues/:id/table");
//! ```
//!
//! The route of such a function has no path of its own. Each call that gives it a router and a path is told of, and the project
//! puts the two together.

use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupSet;
use model::Writer;

use crate::block_scope::NameSet;
use crate::imports_exports::source_of_require;
use crate::index::Index;
use crate::records::{Json, RouteFact, Text};
use crate::shared::node_helpers::{enclosing_function_node, literal_string, param_names, unquoted};
use crate::syntax::{fields, kinds, Steps};

/// What `Router()`, `express()`, `new Hono()` and their like make in a file.
#[derive(Default)]
pub struct MadeRouters<'t> {
    /// In small letters.
    names: LookupSet<String>,
    /// Those that are an application and no router, as they are written.
    apps: NameSet<'t>,
}

impl MadeRouters<'_> {
    /// Whether a router has this name in small letters.
    pub fn has(&self, small: &str) -> bool {
        self.names.contains(small)
    }

    pub fn has_app(&self, name: &str) -> bool {
        self.apps.contains(name)
    }
}

// port: src/extractors/plugins/javascript/routes/path-helpers.ts#ROUTER_FACTORY@90c7b74ae5b7
// port: src/extractors/plugins/javascript/routes/path-helpers.ts#routerFactoryNames@9d8da5d4933d
// port: src/extractors/plugins/javascript/routes/path-helpers.ts#appFactoryNames@e212dc153911
pub fn made_routers<'t>(index: &Index<'t>) -> MadeRouters<'t> {
    let mut made = MadeRouters::default();
    let factory = js_regex!(
        r#"\b([A-Za-z_$][\w$]*)\s*=\s*(?:new\s+)?(?:require\(\s*['"][\w@/.-]+['"]\s*\)\s*\.\s*)?(?:express\s*\.\s*)?(express|Router|Hono|Koa|KoaRouter|fastify|polka)\s*\("#,
        "gi"
    );
    for router in factory.match_all(index.text) {
        let (name, of) = (router.get(1).unwrap_or_default(), router.get(2).unwrap_or_default());
        made.names.insert(name.to_lowercase());
        if !js_regex!(r"^(?:Router|KoaRouter)$", "i").test(of) {
            made.apps.insert(name);
        }
    }
    made
}

/// A name by which a call hands on a router.
///
// port: src/extractors/plugins/javascript/routes/path-helpers.ts#ROUTER_ARG@099c2e033c7a
pub fn is_router_argument(name: &str) -> bool {
    js_regex!(r"^(?:app|router|server|api|routes?|r)$", "i").test(name)
}

/// Whether a call of the file is given such a name: only then its calls are looked at.
///
// port: src/extractors/plugins/javascript/routes/path-helpers.ts#ROUTER_ARG_PASSED@e6bd63ec8c3b
pub fn passes_a_router(text: &str) -> bool {
    js_regex!(r"[(,]\s*(?:app|router|server|api|routes?|r)\s*[,)]", "i").test(text)
}

/// Calls that take a path and never register a route.
///
// port: src/extractors/plugins/javascript/routes/path-helpers.ts#NOT_HELPERS@ca269a640eec
pub fn is_no_helper(callee: &str) -> bool {
    matches!(
        callee,
        "fetch"
            | "require"
            | "import"
            | "get"
            | "post"
            | "put"
            | "patch"
            | "delete"
            | "use"
            | "all"
            | "route"
            | "listen"
            | "join"
            | "resolve"
            | "redirect"
            | "render"
            | "sendFile"
    )
}

/// A name that a path of the project can be filled from: `ClubPaths.DETAIL`.
///
// port: src/extractors/plugins/javascript/routes/path-helpers.ts#CONSTANT_REF@64d68c3910d3
pub fn is_constant_name(text: &str) -> bool {
    js_regex!(r"^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*){0,3}$").test(text)
}

/// The calls that hand on a router with a path.
///
// port: src/extractors/plugins/javascript/routes/path-helpers.ts#collectPathHelperCalls@be061d7dec40
// port: src/extractors/plugins/javascript/routes/path-helpers.ts#PATH_HELPER_CALL@9a1a160852ee
pub fn collect_path_helper_calls<'t>(index: &Index<'t>, facts: &mut Vec<RouteFact<'t>>) {
    let (k, f) = (kinds(), fields());
    if !js_regex!(r#"['"`]\/"#).test(index.text) {
        return;
    }
    let made = index.made_routers();
    if made.names.is_empty() && !passes_a_router(index.text) {
        return;
    }
    for call in index.of(k.call_expression) {
        let Some(function) = call.child(f.function) else { continue };
        let callee = if function.is(k.member_expression) { function.text_of(f.property) } else { function.is(k.identifier).then(|| function.text()) };
        let Some(callee) = callee.filter(|callee| !callee.is_empty() && !is_no_helper(callee)) else { continue };
        let Some(arguments) = call.child(f.arguments) else { continue };
        let is_router = |given: Node| given.is(k.identifier) && (is_router_argument(given.text()) || made.has(&given.text().to_lowercase()));
        if !arguments.named_children().any(is_router) {
            continue;
        }
        let texts: Vec<_> = arguments.named_children().map(|given| literal_string(index, Some(given), false, false)).collect();
        if texts.iter().flatten().any(|text| text.starts_with('/')) {
            let data = Writer::text_of(|out| {
                out.object(|out| {
                    out.key("callee").text(callee);
                    out.key("args").list(&texts, |out, text| out.text_or_null(text.as_deref()));
                });
            });
            facts.push(RouteFact { kind: "express-path-helper-call", line: index.line(call), data: Json(data), ..RouteFact::default() });
        }
    }
}

/// A function that has a name, or is held by one.
pub struct NamedFunction<'t> {
    pub name: &'t str,
    pub parameters: Vec<Text<'t>>,
}

impl NamedFunction<'_> {
    pub fn has_parameter(&self, name: &str) -> bool {
        self.parameters.iter().any(|parameter| parameter == name)
    }
}

/// The one that a node stands in. Nothing where the innermost function has no name.
///
// port: src/extractors/plugins/javascript/routes/path-helpers.ts#enclosingFunction@d0dfb2f3b5eb
pub fn enclosing_function<'t>(index: &Index<'t>, node: Node<'t>) -> Option<NamedFunction<'t>> {
    let (k, f) = (kinds(), fields());
    let function = enclosing_function_node(index, node)?;
    let holder = || {
        let holder = function.parent()?;
        let field = if holder.is(k.variable_declarator) { f.name } else { f.key };
        holder.text_of(field).filter(|_| holder.is_one_of(&[k.variable_declarator, k.pair]))
    };
    let name = function.text_of(f.name).or_else(holder).filter(|name| !name.is_empty())?;
    Some(NamedFunction { name, parameters: param_names(index, function) })
}

/// Whether the file loads Express, and not a router of something else.
///
// port: src/extractors/plugins/javascript/routes/path-helpers.ts#readsAsExpress@93107cc18d0b
// port: src/extractors/plugins/javascript/routes/path-helpers.ts#EXPRESS_SOURCE@2a80d66121fd
pub fn reads_as_express(index: &Index) -> bool {
    index.tree.root().named_children().any(|statement| {
        if statement.is(kinds().import_statement) {
            return statement.text_of(fields().source).is_some_and(|source| js_regex!(r"^express(?:-[\w-]+)?$").test(unquoted(source)));
        }
        statement.text().contains("require") && js_regex!(r#"\brequire\(\s*['"]express(?:-[\w-]+)?['"]\s*\)"#).test(statement.text())
    })
}

/// The names in a pattern that binds some, or in what an import takes.
///
// port: src/extractors/plugins/javascript/routes/path-helpers.ts#patternBindingNames@67e067358816
pub fn names_in<'i, 't>(index: &'i Index<'t>, pattern: Node<'t>) -> impl Iterator<Item = &'t str> + use<'i, 't> {
    let k = kinds();
    index.below(pattern, k.identifier).chain(index.below(pattern, k.shorthand_property_identifier_pattern)).map(Node::text)
}

/// The names that a file binds to what modules beside it export.
#[derive(Default)]
pub struct RelativeBindings<'t> {
    pub names: NameSet<'t>,
    /// The same names in the order of the file.
    pub in_order: Vec<&'t str>,
    /// Those of them that are a whole module, or what it exports as its default.
    pub modules: NameSet<'t>,
}

/// What a declaration `const club = require("./club")` binds, and the path.
pub fn required_in<'t>(declarator: Node<'t>) -> Option<(Option<Node<'t>>, &'t str)> {
    let value = declarator.child(fields().value).filter(|_| declarator.is(kinds().variable_declarator))?;
    Some((declarator.child(fields().name), source_of_require(value)?))
}

// port: src/extractors/plugins/javascript/routes/path-helpers.ts#readRelativeBindings@de07fb40cc4b
// port: src/extractors/plugins/javascript/routes/path-helpers.ts#relativeBindings@c34c9c1f5bb6
pub fn relative_bindings<'t>(index: &Index<'t>) -> RelativeBindings<'t> {
    let (k, f) = (kinds(), fields());
    let mut bound = RelativeBindings::default();
    for statement in index.tree.root().named_children() {
        if statement.is(k.import_statement) {
            if !statement.text_of(f.source).is_some_and(|source| unquoted(source).starts_with('.')) {
                continue;
            }
            let Some(clause) = statement.named_children().find(|child| child.is(k.import_clause)) else { continue };
            bound.in_order.extend(names_in(index, clause));
            for part in clause.named_children() {
                if part.is_one_of(&[k.identifier, k.namespace_import]) {
                    index.below(part, k.identifier).for_each(|name| _ = bound.modules.insert(name.text()));
                }
            }
        } else if statement.is_one_of(&[k.lexical_declaration, k.variable_declaration]) {
            for (name, source) in statement.named_children().filter_map(required_in) {
                let Some(name) = name.filter(|_| source.starts_with('.')) else { continue };
                bound.in_order.extend(names_in(index, name));
                if name.is(k.identifier) {
                    bound.modules.insert(name.text());
                }
            }
        }
    }
    bound.names = bound.in_order.iter().copied().collect();
    bound
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{at, with_tree};

    #[test]
    fn a_call_hands_on_a_router_with_a_path() {
        let text = "const league = express();\nmountTable(league, '/table', 3);\nkit.mountTable(app, `/x`);\nmountTable(club, '/no');\nleague.get(app, '/no');\nmountTable(app, 'no');";
        with_tree(text, |index| {
            let mut facts = Vec::new();
            collect_path_helper_calls(index, &mut facts);
            let told: Vec<_> = facts.iter().map(|fact| (fact.line, &*fact.data.0)).collect();
            assert_eq!(told, [(2, r#"{"callee":"mountTable","args":[null,"/table",null]}"#), (3, r#"{"callee":"mountTable","args":[null,"/x"]}"#)]);
        });
    }

    #[test]
    fn a_function_has_the_name_of_what_holds_it() {
        with_tree("function club(app) { one; }\nconst league = (r, kit) => two;\nplay({ 'cup': function () { three } });\nplay(() => four);", |index| {
            let named = |text| enclosing_function(index, at(index, text)).map(|function| (function.name, function.parameters.len()));
            assert_eq!(["one", "two", "three", "four"].map(named), [Some(("club", 1)), Some(("league", 2)), Some(("'cup'", 0)), None]);
        });
    }

    #[test]
    fn a_file_binds_the_modules_beside_it() {
        let text = "import kit, * as cup from './kit';\nimport { club as team } from '../club';\nimport far from 'far';\nconst { goal, ball: shot } = require('./goal'), list = require('./list');\nconst own = require('own');";
        with_tree(text, |index| {
            let bound = index.relative_bindings();
            let is_name = |name: &&str| bound.names.contains(*name);
            let is_module = |name: &&str| bound.modules.contains(*name);
            let all = ["kit", "cup", "club", "team", "far", "goal", "ball", "shot", "list", "own"];
            assert_eq!(all.iter().filter(|name| is_name(name)).collect::<Vec<_>>(), [&"kit", &"cup", &"club", &"team", &"goal", &"shot", &"list"]);
            assert_eq!(all.iter().filter(|name| is_module(name)).collect::<Vec<_>>(), [&"kit", &"cup", &"list"]);
            assert!(!reads_as_express(index));
        });
        with_tree("const app = require('express')();", |index| assert!(reads_as_express(index)));
    }
}
