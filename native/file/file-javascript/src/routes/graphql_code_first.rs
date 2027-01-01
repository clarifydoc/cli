//! Schemas of GraphQL that are written as code, as the fields that they serve (`POST /graphql/<field>`).
//!
//! - NestJS and TypeGraphQL: `@Query(() => [Club], { name: "clubs" }) all(@Args("first") first: number) { … }` in a class. The
//!   method is the handler, `@Args` and `@Arg` are the arguments of the field.
//! - Pothos: `builder.queryField("me", (t) => …)`, `builder.queryType({ fields: (t) => ({ me: t.string() }) })`.
//! - Nexus: `queryType({ definition(t) { t.list.field("clubs", { … }) } })`, `extendType({ type: "Mutation", … })`.
//! - graphql-js: `new GraphQLObjectType({ name: "Query", fields: { … } })`.
//!
//! A field that a call declares has the calls of its definition. Each way is looked for only in a file that names its library.

use file_core::Guard;
use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupSet;
use model::trim;

use crate::index::Index;
use crate::records::{Call, RequestParam, Route, Text};
use crate::shared::call_graph::collect_call_names;
use crate::shared::node_helpers::{first_given, given, is_function_expression, strip_quotes, unwrap_parenthesized};
use crate::shared::route_metadata::apply_route_meta;
use crate::syntax::{fields, kinds, Steps};

// port: src/extractors/plugins/javascript/routes/graphql-code-first.ts#mayDefineGraphqlCode@32316748822f
pub fn may_define_graphql_code(text: &str) -> bool {
    js_regex!(r#"from\s+['"](?:@nestjs\/graphql|type-graphql|@pothos\/core|nexus|graphql)['"]|require\(\s*['"](?:graphql|nexus)['"]\s*\)"#).test(text)
}

/// The route of a field, with the guards of its type and its own.
///
// port: src/extractors/plugins/shared/graphql-code-first.ts#graphqlFieldRoute@54ce6d5b0e75
pub fn field_route<'t>(
    field: Text<'t>,
    handler: Option<Text<'t>>,
    line: u32,
    params: Vec<RequestParam<'t>>,
    (inherited, own): (Vec<Guard>, Vec<Guard>),
) -> Route<'t> {
    let route = Route { path: ["/graphql/", &field].concat().into(), http_method: Some("POST".into()), kind: "api", handler, line, params, ..Route::default() };
    apply_route_meta(route, inherited, own)
}

/// A field that a call or a pair declares.
fn declared<'t>(index: &Index<'t>, field: &'t str, at: Node<'t>, definition: Option<Node<'t>>) -> Route<'t> {
    let calls = definition.map_or_else(Vec::new, |definition| deep_calls(index, definition));
    Route { calls, ..field_route(field.into(), None, index.line(at), Vec::new(), Default::default()) }
}

/// The calls of a definition and those of the functions in it, each name once for a line.
///
// port: src/extractors/plugins/javascript/routes/graphql-code-first.ts#deepCalls@195d824de80e
fn deep_calls<'t>(index: &Index<'t>, definition: Node<'t>) -> Vec<Call<'t>> {
    let k = kinds();
    let mut calls = collect_call_names(index, definition);
    let mut known: LookupSet<(Text, u32)> = calls.iter().map(|call| (call.name.clone(), call.line)).collect();
    for function in definition.of_kinds(&[k.arrow_function, k.function_expression, k.method_definition]).filter(|node| *node != definition) {
        calls.extend(collect_call_names(index, function).into_iter().filter(|call| known.insert((call.name.clone(), call.line))));
    }
    calls
}

/// The key of a pair, where it is a name or a string.
///
// port: src/extractors/plugins/javascript/routes/graphql-code-first.ts#keyName@2391f9230055
fn key_name<'t>(pair: Node<'t>) -> Option<&'t str> {
    let k = kinds();
    let key = pair.child(fields().key)?;
    if key.is(k.string) {
        return Some(strip_quotes(key.text()));
    }
    key.is_one_of(&[k.property_identifier, k.identifier]).then(|| key.text())
}

/// The first pair of an object with this key, and its value.
fn pair_value<'t>(object: Node<'t>, key: &str) -> Option<Node<'t>> {
    let mut pairs = object.named_children().filter(|part| part.is(kinds().pair));
    pairs.find(|pair| key_name(*pair) == Some(key))?.child(fields().value)
}

/// What a call is made on, if on anything, and the name of what is called.
///
// port: src/extractors/plugins/javascript/routes/graphql-code-first.ts#calleeOf@39fcc5adb0d5
fn callee_of<'t>(call: Node<'t>) -> Option<(&'t str, &'t str)> {
    let (k, f) = (kinds(), fields());
    let callee = call.child(f.function)?;
    if callee.is(k.identifier) {
        return Some(("", callee.text()));
    }
    callee.is(k.member_expression).then(|| (callee.text_of(f.object).unwrap_or_default(), callee.text_of(f.property).unwrap_or_default()))
}

/// The object that a value is, or that a function gives back at once: `(t) => ({ … })`.
///
// port: src/extractors/plugins/javascript/routes/graphql-code-first.ts#objectOf@57d71edf0574
fn object_of<'t>(node: Option<Node<'t>>) -> Option<Node<'t>> {
    let k = kinds();
    let mut node = node?;
    if is_function_expression(node) {
        node = node.child(fields().body)?;
    }
    unwrap_parenthesized(node).filter(|object| object.is(k.object))
}

/// A decorator without its `@`: its call, if it is one, and its name.
fn decorator_name<'t>(decorator: Node<'t>) -> (Option<Node<'t>>, Option<&'t str>) {
    let Some(named) = decorator.named_child(0) else { return (None, None) };
    if named.is(kinds().call_expression) {
        (Some(named), callee_of(named).map(|(_, name)| name))
    } else {
        (None, Some(named.text()))
    }
}

/// The methods of a class that decorators make fields of.
///
// port: src/extractors/plugins/javascript/routes/graphql-code-first.ts#decoratedResolvers@569b49a507b7
// port: src/extractors/plugins/javascript/routes/graphql-code-first.ts#ROOT_DECORATORS@3367e1e4942c
fn decorated_resolvers<'t>(index: &Index<'t>, body: Node<'t>, class: &'t str, routes: &mut Vec<Route<'t>>) {
    let (k, f) = (kinds(), fields());
    let mut decorators = Vec::new();
    for member in body.named_children() {
        if member.is(k.decorator) {
            decorators.push(member);
            continue;
        }
        let decorators = std::mem::take(&mut decorators);
        if !member.is(k.method_definition) {
            continue;
        }
        let (mut is_field, mut field, mut guards) = (false, None, Vec::new());
        for decorator in decorators {
            match decorator_name(decorator) {
                (call, Some("Query" | "Mutation" | "Subscription")) => {
                    is_field = true;
                    let options = call.and_then(|call| given(call).find(|one| one.is(k.object)));
                    let pairs =
                        options.into_iter().flat_map(|options| options.named_children()).filter(|part| part.is(k.pair) && key_name(*part) == Some("name"));
                    field = pairs.filter_map(|pair| pair.child_of(f.value, k.string)).last().map(|name| strip_quotes(name.text())).or(field);
                }
                (_, Some("UseGuards" | "Authorized" | "Roles")) => {
                    let text = decorator.text();
                    let text = text.strip_prefix('@').unwrap_or(text);
                    guards.push(Guard { policies: vec![text.to_string()], ..Guard::of(text) });
                }
                _ => {}
            }
        }
        let Some(method) = member.text_of(f.name).filter(|name| is_field && !name.is_empty()) else { continue };
        let params = member.child(f.parameters).into_iter().flat_map(|all| all.named_children()).filter_map(argument_of_field).collect();
        let handler = [class, ".", method].concat().into();
        routes.push(field_route(field.unwrap_or(method).into(), Some(handler), index.line(member), params, (Vec::new(), guards)));
    }
}

/// `@Args("first") first: number`.
fn argument_of_field<'t>(param: Node<'t>) -> Option<RequestParam<'t>> {
    let (k, f) = (kinds(), fields());
    let (Some(call), Some("Args" | "Arg")) = decorator_name(param.named_children().find(|part| part.is(k.decorator))?) else { return None };
    let own = param.child(f.pattern).or_else(|| param.named_children().find(|part| part.is(k.identifier))).map(Node::text);
    let written = given(call).find(|one| one.is(k.string)).map(|name| strip_quotes(name.text()));
    let of = param.child(f.type_name).and_then(|of| of.named_child(0)).map(|of| of.text().into());
    Some(RequestParam { name: written.or(own).unwrap_or("args").into(), of, binding: Some("body"), ..RequestParam::default() })
}

/// The fields of `(t) => ({ me: t.field(…) })`.
///
// port: src/extractors/plugins/javascript/routes/graphql-code-first.ts#objectFields@9a656b10d107
fn object_fields<'t>(index: &Index<'t>, object: Node<'t>, routes: &mut Vec<Route<'t>>) {
    for pair in object.named_children().filter(|part| part.is(kinds().pair)) {
        if let (Some(name), Some(value)) = (key_name(pair).filter(|name| !name.is_empty()), pair.child(fields().value)) {
            routes.push(declared(index, name, pair, Some(value)));
        }
    }
}

/// A field that a call names first and describes then.
fn named_field<'t>(index: &Index<'t>, call: Node<'t>) -> Option<Route<'t>> {
    let mut given = given(call);
    let name = given.next().filter(|name| name.is(kinds().string))?;
    Some(declared(index, strip_quotes(name.text()), call, given.next()))
}

/// `builder.queryFields((t) => ({ … }))`.
///
// port: src/extractors/plugins/javascript/routes/graphql-code-first.ts#POTHOS@3b012f3ba534
fn is_pothos(name: &str) -> bool {
    let of = ["query", "mutation", "subscription"].iter().find_map(|root| name.strip_prefix(root));
    matches!(of, Some("Field" | "Fields" | "Type"))
}

fn pothos<'t>(index: &Index<'t>, call: Node<'t>, name: &str, routes: &mut Vec<Route<'t>>) {
    if let Some(route) = named_field(index, call) {
        routes.push(route);
        return;
    }
    let first = first_given(call);
    let object = if name.ends_with("Type") { first.filter(|first| first.is(kinds().object)).and_then(|first| pair_value(first, "fields")) } else { first };
    if let Some(object) = object_of(object) {
        object_fields(index, object, routes);
    }
}

/// `queryField("me", { … })`, and `queryType` or `extendType` with a `definition(t)` in which each call on `t` names a field.
///
// port: src/extractors/plugins/javascript/routes/graphql-code-first.ts#nexusDefinition@db090da5c400
// port: src/extractors/plugins/javascript/routes/graphql-code-first.ts#NEXUS@96e1a255034c
fn nexus<'t>(index: &Index<'t>, call: Node<'t>, name: &str, routes: &mut Vec<Route<'t>>) {
    let (k, f) = (kinds(), fields());
    if name.ends_with("Field") {
        if let Some(route) = named_field(index, call) {
            routes.push(route);
            return;
        }
    }
    let Some(options) = first_given(call).filter(|options| options.is(k.object)) else { return };
    if name == "extendType" && !pair_value(options, "type").is_some_and(names_root) {
        return;
    }
    let definition = options
        .named_children()
        .find(|part| part.is(k.method_definition) && part.text_of(f.name) == Some("definition") || part.is(k.pair) && key_name(*part) == Some("definition"));
    let function = definition.and_then(|part| if part.is(k.pair) { part.child(f.value) } else { Some(part) });
    let Some(body) = function.and_then(|function| function.child(f.body)) else { return };
    let builder = function.and_then(|function| function.child(f.parameters)).and_then(|all| all.named_child(0));
    let builder = builder.map_or("t", |builder| trim(before(builder.text(), ':')));
    let mut read = 0;
    for call in body.of_kinds(&[k.call_expression]) {
        let is_on_builder = || call.child_of(f.function, k.member_expression).is_some_and(|callee| before(callee.text(), '.') == builder);
        if call.index() < read || !is_on_builder() {
            continue;
        }
        if let Some(route) = named_field(index, call) {
            routes.push(route);
            read = call.end_index();
        }
    }
}

fn before(text: &str, sign: char) -> &str {
    text.split(sign).next().unwrap_or_default()
}

fn names_root(name: Node) -> bool {
    name.is(kinds().string) && matches!(strip_quotes(name.text()), "Query" | "Mutation" | "Subscription")
}

/// A call of Pothos or of Nexus is read as a whole: what stands in it is no schema of its own.
///
// port: src/extractors/plugins/javascript/routes/graphql-code-first.ts#extractGraphqlCodeFirst@b39d0e18ab32
pub fn extract_graphql_code_first<'t>(index: &Index<'t>, routes: &mut Vec<Route<'t>>) {
    let (k, f) = (kinds(), fields());
    let text = index.text;
    let has_decorators = text.contains("@nestjs/graphql") || text.contains("type-graphql");
    let has_pothos = text.contains("@pothos/core");
    let has_nexus = js_regex!(r#"['"]nexus['"]"#).test(text);
    let has_objects = js_regex!(r"\bGraphQLObjectType\b").test(text);
    let mut read = 0;
    for node in index.of_kinds(&[k.class_declaration, k.call_expression, k.new_expression]) {
        if node.index() < read {
            continue;
        }
        if node.is(k.class_declaration) {
            let name = node.text_of(f.name).filter(|name| has_decorators && !name.is_empty());
            if let Some((body, name)) = node.child(f.body).zip(name) {
                decorated_resolvers(index, body, name, routes);
            }
        } else if node.is(k.call_expression) {
            let (of, name) = callee_of(node).unwrap_or_default();
            if has_pothos && !of.is_empty() && is_pothos(name) {
                pothos(index, node, name, routes);
            } else if has_nexus && of.is_empty() && (name == "extendType" || is_pothos(name) && !name.ends_with("Fields")) {
                nexus(index, node, name, routes);
            } else {
                continue;
            }
            read = node.end_index();
        } else if has_objects && node.text_of(f.constructor) == Some("GraphQLObjectType") {
            let Some(options) = first_given(node).filter(|options| options.is(k.object)) else { continue };
            if let Some(object) = object_of(pair_value(options, "fields")).filter(|_| pair_value(options, "name").is_some_and(names_root)) {
                object_fields(index, object, routes);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn read(text: &str) -> Vec<String> {
        assert!(may_define_graphql_code(text));
        with_tree(text, |index| {
            let mut routes = Vec::new();
            extract_graphql_code_first(index, &mut routes);
            let route = |route: &Route| {
                let params: Vec<_> = route.params.iter().map(|param| format!("{}: {}", param.name, param.of.as_deref().unwrap_or("-"))).collect();
                format!("{} {} {} ({})", route.line, route.path, route.handler.as_deref().unwrap_or("-"), params.join(", "))
            };
            routes.iter().map(route).collect()
        })
    }

    #[test]
    fn a_decorated_method_is_a_field() {
        let text = "import { Query } from '@nestjs/graphql';\n@Resolver()\nclass Clubs {\n\
            @Query(() => [Club], { name: 'clubs' }) all(@Args('first') count: number, @Arg() rest: Rest, other: X) {}\n\
            @UseGuards(Kit) @Mutation() sign(@Args({ name: 'a' }) input) {}\n @Field() name() {}\n\
            @Query() squad = 1;\n late() {}\n @Subscription live() {}\n}";
        assert_eq!(
            read(text),
            ["4 /graphql/clubs Clubs.all (first: number, rest: Rest)", "5 /graphql/sign Clubs.sign (input: -)", "9 /graphql/live Clubs.live ()"]
        );
    }

    #[test]
    fn the_builder_of_pothos_is_given_fields() {
        let text = "import B from '@pothos/core';\nbuilder.queryField('me', (t) => t.field({}));\nbuilder.mutationFields((t) => ({ sign: t.field({}), 'sell': 1, ...rest }));\n\
            builder.queryType({ description: 'x', fields: (t) => ({ hello: t.string() }) });\nbuilder.queryType({ hello: 1 });\nqueryField('no', x);\nbuilder.objectType('Club');";
        assert_eq!(read(text), ["2 /graphql/me - ()", "3 /graphql/sign - ()", "3 /graphql/sell - ()", "4 /graphql/hello - ()"]);
    }

    #[test]
    fn a_definition_of_nexus_calls_its_builder() {
        let text =
            "import { queryType } from \"nexus\";\nqueryType({ definition(t) { t.list.field('clubs', { a: t.x('no') }); t.string(name); x.field('no'); } });\n\
            extendType({ type: 'Mutation', definition: (b: Kit) => b.field('sign', {}) });\nextendType({ type: 'Club', definition(t) { t.field('no') } });\n\
            mutationField('sell', {});\nkit.queryType({ definition(t) { t.field('no') } });\nqueryFields('no');";
        assert_eq!(read(text), ["2 /graphql/clubs - ()", "3 /graphql/sign - ()", "5 /graphql/sell - ()"]);
    }

    #[test]
    fn an_object_type_of_the_name_of_a_root_has_fields() {
        let text = "const { GraphQLObjectType } = require('graphql');\nnew GraphQLObjectType({ name: 'Query', fields: () => ({ clubs: { type: C } }) });\n\
            new GraphQLObjectType({ name: 'Club', fields: { no: {} } });\nnew GraphQLObjectType({ fields: ({ sign: {} }), name: `Mutation` });";
        assert_eq!(read(text), ["2 /graphql/clubs - ()"]);
    }
}
