//! The routes of NestJS.
//!
//! `@Get(":id")` on a method of a class with `@Controller("clubs")` is `GET /clubs/:id`. The decorators stand in the body of the
//! class before the method that they are of. `@UseGuards`, `@Roles`, `@Public`, `@Version`, pipes, interceptors and filters count
//! for one method, or for all of them where the class has them. A path that is a constant of another module is a template,
//! `${ClubPaths.DETAIL}`, which the project fills.
//!
//! What guards or wraps every route of an application is a fact: `app.useGlobalGuards(new KitGuard())` where the application is
//! made, or `{ provide: APP_GUARD, useClass: KitGuard }` in a module.

use file_core::{disables_filter, Guard};
use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::{trim, trim_start, without_space, Literal, Writer};

use crate::index::Index;
use crate::records::{Filter, Json, RequestParam, Response, Route, RouteFact, Text};
use crate::routes::objects::{key_of_text, pairs, property};
use crate::routes::path_helpers::is_constant_name;
use crate::shared::class_guards::{collect_class_guard_facts, Declared, GuardedClass, Says};
use crate::shared::inherited_routes::{collect_inherited_route_facts, RoutedClass};
use crate::shared::node_helpers::{given, strip_quotes};
use crate::shared::route_metadata::{apply_route_meta, bound_param, guard_middleware_calls, inferred_param};
use crate::shared::route_paths::join_rooted_path;
use crate::syntax::{fields, kinds, Steps};

mod more {
    file_tree::kinds! {
        crate::family();
        kinds: class_heritage;
        fields: ;
    }
}

/// The verb of a decorator that makes a route.
///
// port: src/extractors/plugins/javascript/routes/nestjs.ts#HTTP_DECORATORS@92102211b664
fn verb(decorator: &str) -> Option<&'static str> {
    Some(match decorator {
        "Get" => "GET",
        "Post" => "POST",
        "Put" => "PUT",
        "Patch" => "PATCH",
        "Delete" => "DELETE",
        "All" => "ALL",
        "Head" => "HEAD",
        "Options" => "OPTIONS",
        _ => return None,
    })
}

/// The usual names for "no guard here".
///
// port: src/extractors/plugins/javascript/routes/nestjs.ts#ANONYMOUS_DECORATORS@4436f96d1715
fn is_open(decorator: &str) -> bool {
    matches!(decorator, "Public" | "AllowAnonymous" | "SkipAuth" | "SkipJwtAuth" | "NoAuth" | "IsPublic")
}

/// Where a parameter with this decorator is read from. What the framework puts in is `services`.
///
// port: src/extractors/plugins/javascript/routes/nestjs.ts#PARAM_BINDINGS@d2a701f7c34f
fn binding_of(decorator: &str) -> Option<&'static str> {
    Some(match decorator {
        "Body" => "body",
        "Query" => "query",
        "Param" => "route",
        "Headers" => "header",
        "UploadedFile" | "UploadedFiles" => "form",
        "Req" | "Request" | "Res" | "Response" | "Session" | "Ip" | "HostParam" | "Next" => "services",
        _ => return None,
    })
}

/// The members of `HttpStatus` that `@HttpCode` is given most often.
///
// port: src/extractors/plugins/javascript/routes/nestjs.ts#HTTP_STATUS@c5782d9d50e3
fn status_of(name: &str) -> Option<u32> {
    Some(match name {
        "OK" => 200,
        "CREATED" => 201,
        "ACCEPTED" => 202,
        "NO_CONTENT" => 204,
        "MOVED_PERMANENTLY" => 301,
        "FOUND" => 302,
        "BAD_REQUEST" => 400,
        "UNAUTHORIZED" => 401,
        "FORBIDDEN" => 403,
        "NOT_FOUND" => 404,
        "CONFLICT" => 409,
        _ => return None,
    })
}

/// The call of a decorator and the last name of what is called: `Get` of `@common.Get()`. None for one without a call.
///
// port: src/extractors/plugins/javascript/routes/nestjs.ts#decoratorCall@9be7a0ca0fda
fn decorator_call<'t>(decorator: Node<'t>) -> Option<(&'t str, Node<'t>)> {
    let (k, f) = (kinds(), fields());
    let call = decorator.named_child(0).filter(|call| call.is(k.call_expression))?;
    let callee = call.child(f.function)?;
    let name = if callee.is(k.member_expression) { callee.text_of(f.property).unwrap_or_default() } else { callee.text() };
    Some((name, call))
}

/// A decorator without its `@`, on one line.
fn on_one_line(decorator: Node) -> String {
    let text = decorator.text();
    js_regex!(r"\s+", "g").replace(text.strip_prefix('@').unwrap_or(text), " ")
}

fn is_text(node: &Node) -> bool {
    node.is_one_of(&[kinds().string, kinds().template_string])
}

fn text_in<'t>(node: Node<'t>) -> Option<&'t str> {
    is_text(&node).then(|| strip_quotes(node.text()))
}

/// A string, or the first one of a list.
fn first_text<'t>(node: Node<'t>) -> Option<&'t str> {
    if node.is(kinds().array) {
        return node.named_child(0).and_then(text_in);
    }
    text_in(node)
}

// port: src/extractors/plugins/javascript/routes/nestjs.ts#firstString@87e6118ba257
fn first_string<'t>(call: Node<'t>) -> Option<&'t str> {
    given(call).next().and_then(first_text)
}

/// All strings that a call is given, those in a list too.
///
// port: src/extractors/plugins/javascript/routes/nestjs.ts#allStrings@a9455f93b943
fn all_strings(call: Node) -> Vec<String> {
    let mut texts = Vec::new();
    for one in given(call) {
        let own = is_text(&one).then_some(one);
        let listed = one.is(kinds().array).then(|| one.named_children().filter(is_text));
        texts.extend(own.into_iter().chain(listed.into_iter().flatten()).map(|text| strip_quotes(text.text()).to_string()));
    }
    texts
}

/// The text of a key that is written as `key`.
///
// port: src/extractors/plugins/javascript/routes/nestjs.ts#objectStringField@05c6d21646c1
fn text_field<'t>(object: Node<'t>, key: &str) -> Option<&'t str> {
    property(object, key).and_then(first_text)
}

/// The value of a key, in quotes or not (`/^['"]|['"]$/g`).
///
// port: src/extractors/plugins/javascript/routes/nestjs.ts#objectField@6b423db71109
fn field<'t>(object: Node<'t>, key: &str) -> Option<Node<'t>> {
    let bare = |name: Node<'t>| if is_text(&name) { strip_quotes(name.text()) } else { key_of_text(name.text()) };
    pairs(object).find(|pair| pair.child(fields().key).map(bare) == Some(key))?.child(fields().value)
}

/// A path that a decorator gives, and the template that it is of where it names a constant.
#[derive(Default)]
struct Written<'t> {
    path: &'t str,
    template: Option<Text<'t>>,
}

/// The paths that the first argument of a decorator gives: a string, each one of a list, or `path` of an object. What cannot be
/// read is a hole, and never the path of the controller alone.
///
// port: src/extractors/plugins/javascript/routes/nestjs.ts#pathArgs@23eea4148aee
fn paths_of<'t>(call: Node<'t>) -> Vec<Written<'t>> {
    let k = kinds();
    let Some(first) = given(call).next() else { return vec![Written::default()] };
    let template = |template: Text<'t>| Some(Written { path: "", template: Some(template) });
    let one = |node: Node<'t>| {
        if node.is(k.string) {
            return Some(Written { path: strip_quotes(node.text()), template: None });
        }
        if node.is(k.template_string) {
            let mut holes = node.named_children().filter(|part| part.is(k.template_substitution)).peekable();
            let text = strip_quotes(node.text());
            if holes.peek().is_none() {
                return Some(Written { path: text, template: None });
            }
            let is_name = |hole: Node| is_constant_name(hole.named_child(0).map_or("", Node::text));
            return if holes.all(is_name) { template(text.into()) } else { None };
        }
        if node.is_one_of(&[k.member_expression, k.identifier]) && is_constant_name(node.text()) {
            return template(["${", node.text(), "}"].concat().into());
        }
        None
    };
    if first.is(k.array) {
        let all: Vec<_> = first.named_children().filter_map(one).collect();
        return if all.is_empty() { vec![Written::default()] } else { all };
    }
    if first.is(k.object) {
        return vec![Written { path: text_field(first, "path").unwrap_or_default(), template: None }];
    }
    one(first).or_else(|| template(["${", &first.text().replace(['{', '}'], ""), "}"].concat().into())).into_iter().collect()
}

fn starts_large(name: &str) -> bool {
    name.starts_with(|first: char| first.is_ascii_uppercase())
}

/// The class of a guard that is given: `KitGuard`, `new KitGuard()`, `AuthGuard('jwt')`.
///
// port: src/extractors/plugins/javascript/routes/nestjs.ts#guardClassArg@db7ea8b47ff4
fn guard_class<'t>(given: Node<'t>) -> Option<&'t str> {
    let (k, f) = (kinds(), fields());
    let name = if given.is(k.new_expression) {
        let made = given.child(f.constructor)?;
        if made.is(k.member_expression) {
            made.child(f.property)?
        } else {
            Some(made).filter(|made| made.is(k.identifier))?
        }
    } else if given.is(k.call_expression) {
        given.child_of(f.function, k.identifier)?
    } else {
        Some(given).filter(|given| given.is(k.identifier))?
    };
    Some(name.text()).filter(|name| starts_large(name))
}

/// The same, and `app.get(KitGuard)`.
///
// port: src/extractors/plugins/javascript/routes/nestjs.ts#globalGuardClass@2ce12bd9f3c1
fn global_class<'t>(node: Node<'t>) -> Option<&'t str> {
    let (k, f) = (kinds(), fields());
    guard_class(node).or_else(|| {
        let callee = node.child_of(f.function, k.member_expression).filter(|_| node.is(k.call_expression))?;
        let first = given(node).next().filter(|first| callee.text_of(f.property) == Some("get") && first.is(k.identifier))?;
        Some(first.text()).filter(|name| starts_large(name))
    })
}

/// What a decorator says of who may call. None for one that says nothing of it.
///
// port: src/extractors/plugins/javascript/routes/nestjs.ts#guardOf@2870c990c5ce
// port: src/extractors/plugins/javascript/routes/nestjs.ts#decoratorText@0ceea720177e
fn guard_of(decorator: Node) -> Option<Declared> {
    let (k, f) = (kinds(), fields());
    let (name, call) = decorator_call(decorator)?;
    let guard = || Guard::of(trim(&on_one_line(decorator)));
    if is_open(name) {
        return Some(Declared { guard: Guard { anonymous: true, ..guard() }, says: Says::Open });
    }
    if name == "Roles" {
        return Some(Declared { guard: Guard { roles: all_strings(call), ..guard() }, says: Says::Roles });
    }
    if name != "UseGuards" {
        return None;
    }
    let mut guard = guard();
    for one in given(call) {
        guard.classes.extend(guard_class(one).map(str::to_string));
        if one.is(k.call_expression) {
            let callee = one.text_of(f.function).unwrap_or(one.text());
            let schemes: Vec<_> = given(one).filter_map(text_in).map(str::to_string).collect();
            if callee.ends_with("AuthGuard") && !schemes.is_empty() {
                guard.schemes.extend(schemes);
            } else {
                guard.policies.push(without_space(callee).into());
            }
        } else {
            let made = one.text_of(f.constructor).filter(|_| one.is(k.new_expression));
            guard.policies.push(made.unwrap_or(one.text()).into());
        }
    }
    Some(Declared { guard, says: Says::Asks })
}

/// The versions that `@Version` gives as texts.
///
// port: src/extractors/plugins/javascript/routes/nestjs.ts#versionsOf@5c9edcd9d359
fn versions_of(decorator: Node) -> Vec<String> {
    decorator_call(decorator).filter(|(name, _)| *name == "Version").map(|(_, call)| all_strings(call)).unwrap_or_default()
}

/// A decorator that does something to a request beside guarding it.
///
// port: src/extractors/plugins/javascript/routes/nestjs.ts#filterOf@c39eee421b0c
// port: src/extractors/plugins/javascript/routes/nestjs.ts#FILTER_DECORATORS@e6988cbfa14f
fn filter_of(decorator: Node) -> Option<String> {
    let (name, _) = decorator_call(decorator)?;
    let filters = matches!(name, "UseInterceptors" | "UsePipes" | "UseFilters" | "Throttle" | "SkipThrottle" | "CacheTTL" | "CacheKey");
    filters.then(|| on_one_line(decorator))
}

/// Filters by their texts. One whose text says nothing that is known is left out.
///
// port: src/extractors/shared/route-metadata.ts#routeFilters@3e9a852bd990
fn filters_of<'t>(texts: &[String], inherited: bool) -> impl Iterator<Item = Filter<'t>> + '_ {
    texts.iter().filter_map(move |text| {
        let Literal::Text(kind) = Guard::of(&**text).kind?.literal() else { return None };
        Some(Filter { text: text.clone().into(), kind, inherited, enabled: disables_filter(text).then_some(false) })
    })
}

/// What the decorators of a class or of a method say of its routes.
#[derive(Default)]
struct Scope<'t> {
    prefix: &'t str,
    /// The path is a constant of another file.
    prefix_name: Option<&'t str>,
    guards: Vec<Declared>,
    versions: Vec<String>,
    filters: Vec<String>,
}

impl Scope<'_> {
    fn add(&mut self, decorator: Node) {
        self.guards.extend(guard_of(decorator));
        self.filters.extend(filter_of(decorator));
        self.versions.extend(versions_of(decorator));
    }
}

/// The decorators of the class with this body: its own, else those before the `export` that it stands in.
///
// port: src/extractors/plugins/javascript/routes/nestjs.ts#classDecorators@7edf287b59f4
fn class_decorators(body: Node<'_>) -> Vec<Node<'_>> {
    let k = kinds();
    let Some(class) = body.parent() else { return Vec::new() };
    let exported = class.parent().filter(|parent| parent.is(k.export_statement) && !class.children().any(|part| part.is(k.decorator)));
    exported.unwrap_or(class).children().filter(|part| part.is(k.decorator)).collect()
}

// port: src/extractors/plugins/javascript/routes/nestjs.ts#controllerScope@274e54f9d365
fn controller_scope<'t>(decorators: &[Node<'t>]) -> Scope<'t> {
    let k = kinds();
    let mut scope = Scope::default();
    for decorator in decorators {
        let Some((name, call)) = decorator_call(*decorator) else { continue };
        if name != "Controller" {
            scope.add(*decorator);
            continue;
        }
        let first = given(call).next();
        if let Some(options) = first.filter(|first| first.is(k.object)) {
            scope.prefix = text_field(options, "path").unwrap_or_default();
            scope.versions.extend(text_field(options, "version").filter(|version| !version.is_empty()).map(str::to_string));
        } else if let Some(name) = first.filter(|first| first.is_one_of(&[k.member_expression, k.identifier]) && is_constant_name(first.text())) {
            scope.prefix_name = Some(name.text());
        } else {
            scope.prefix = first_string(call).unwrap_or_default();
        }
    }
    scope
}

// port: src/extractors/plugins/javascript/routes/nestjs.ts#joinPath@ac4463bef46e
fn joined(prefix: &str, path: &str) -> String {
    join_rooted_path(&[Some(prefix), Some(path)], false)
}

/// All decorators that stand with this one before a method, and the method. Comments between them do not part them.
///
// port: src/extractors/plugins/javascript/routes/nestjs.ts#decoratorRun@09cfa9f31d58
fn decorator_run<'t>(body: Node<'t>, decorator: Node<'t>) -> (Vec<Node<'t>>, Option<Node<'t>>) {
    let k = kinds();
    let mut run = Vec::new();
    for part in body.children() {
        if part.is(k.decorator) {
            run.push(part);
        } else if !part.is(k.comment) {
            if part.index() > decorator.index() {
                return (run, Some(part).filter(|part| part.is(k.method_definition)));
            }
            run.clear();
        }
    }
    (run, None)
}

/// What stands behind the colon of a type.
fn without_colon(of: &str) -> &str {
    of.strip_prefix(':').map_or(of, trim_start)
}

/// A parameter of a method: `@Body() kit: KitDto`, `@Param('id') id: string`. The string of its decorator is its name in the
/// request.
///
// port: src/extractors/plugins/javascript/routes/nestjs.ts#paramOf@43ecd247d4d1
fn param_of<'t>(param: Node<'t>, path: &str) -> Option<RequestParam<'t>> {
    let (k, f) = (kinds(), fields());
    let named = param.child(f.pattern).or_else(|| param.named_children().find(|part| part.is(k.identifier)))?;
    let name = named.text();
    if name.is_empty() {
        return None;
    }
    let of = param.text_of(f.type_name).map(|of| without_colon(of).into());
    let Some(decorator) = param.named_children().find(|part| part.is(k.decorator)) else {
        return Some(inferred_param(name.into(), of, path, None));
    };
    let call = decorator_call(decorator);
    let binding = call.and_then(|(name, _)| binding_of(name));
    let inferred = binding == Some("services");
    if binding.is_none() || inferred {
        return Some(RequestParam { name: name.into(), of, binding, inferred });
    }
    let written = call.and_then(|(_, call)| first_string(call));
    Some(bound_param(written.unwrap_or(name).into(), of, binding))
}

/// What a method answers with: the status that `@HttpCode` gives, 201 for a `@Post`, and the type that it returns.
fn answer_of<'t>(verb: &str, decorators: &[Node<'t>], method: Option<Node<'t>>) -> Option<Response<'t>> {
    let mut status = (verb == "POST").then_some(201);
    for (_, call) in decorators.iter().filter_map(|decorator| decorator_call(*decorator)).filter(|(name, _)| *name == "HttpCode") {
        let Some(code) = given(call).next().map(Node::text) else { continue };
        if code.len() == 3 && code.bytes().all(|digit| digit.is_ascii_digit()) {
            status = code.parse().ok();
        } else if let Some(name) = js_regex!(r"HttpStatus\.(\w+)").first_group(code) {
            status = status_of(name).or(status);
        }
    }
    let of = method.and_then(|method| method.text_of(fields().return_type)).map(|of| trim(without_colon(of)));
    let of = of.filter(|of| !of.is_empty() && !js_regex!(r"^(?:Promise<\s*)?(?:void|any|unknown)\s*>?$").test(*of));
    (of.is_some() || status.is_some()).then(|| Response { status, of: of.map(Text::from), ..Response::default() })
}

/// The routes of a decorator: one for each path that it gives.
///
// port: src/extractors/plugins/javascript/routes/nestjs.ts#visitNestjsRoute@6439f86887ab
pub fn visit_nestjs_route<'t>(index: &Index<'t>, node: Node<'t>, routes: &mut Vec<Route<'t>>, _: &mut Vec<RouteFact<'t>>) {
    let (k, f) = (kinds(), fields());
    if !node.is(k.decorator) {
        return;
    }
    let Some((call, verb)) = decorator_call(node).and_then(|(name, call)| Some((call, verb(name)?))) else { return };
    let Some(body) = node.parent().filter(|body| body.is(k.class_body)) else { return };

    let class = controller_scope(&class_decorators(body));
    let (decorators, method) = decorator_run(body, node);
    let mut own = Scope::default();
    decorators.iter().for_each(|decorator| own.add(*decorator));
    let answer = answer_of(verb, &decorators, method);
    let handler = method.and_then(|method| method.text_of(f.name));
    let params = method.and_then(|method| method.child(f.parameters)).into_iter().flat_map(|all| all.named_children());
    let params: Vec<_> = params.filter(|param| param.is_one_of(&[k.required_parameter, k.optional_parameter])).collect();
    let versions = if own.versions.is_empty() { &class.versions } else { &own.versions };
    let guards = |of: &[Declared]| of.iter().map(|declared| declared.guard.clone()).collect::<Vec<_>>();
    let (inherited, asked) = (guards(&class.guards), guards(&own.guards));
    let middleware_calls = guard_middleware_calls(&[&inherited[..], &asked[..]].concat());

    for Written { path, template } in paths_of(call) {
        let full = joined(class.prefix, path);
        let path_template = (class.prefix_name.is_some() || template.is_some()).then(|| {
            let prefix = class.prefix_name.map_or(class.prefix.into(), |name| ["${", name, "}"].concat());
            joined(&prefix, template.as_deref().unwrap_or(path)).into()
        });
        let route = Route {
            http_method: Some(verb.into()),
            kind: "api",
            handler: handler.map(Text::from),
            line: index.line(node),
            responses: answer.clone().into_iter().collect(),
            versions: versions.iter().map(|version| version.clone().into()).collect(),
            params: params.iter().filter_map(|param| param_of(*param, &full)).collect(),
            path: full.into(),
            path_template,
            order: vec![("pathTemplate", "path"), ("middlewareCalls", "filters")],
            ..Route::default()
        };
        let mut route = apply_route_meta(route, inherited.clone(), asked.clone());
        // The guards are filters too. Those of the class stand before the own ones, and guards behind the others.
        let (of_class, of_method): (Vec<_>, Vec<_>) = std::mem::take(&mut route.filters).into_iter().partition(|filter| filter.inherited);
        let inherited_filters = filters_of(&class.filters, true).chain(of_class);
        route.filters = inherited_filters.chain(filters_of(&own.filters, false)).chain(of_method).collect();
        route.middleware_calls = middleware_calls.clone();
        routes.push(route);
    }
}

/// The classes of a file with a name and a body.
fn classes<'t>(index: &Index<'t>) -> impl Iterator<Item = (Node<'t>, &'t str, Node<'t>)> {
    let (k, f) = (kinds(), fields());
    let all = index.of_kinds(&[k.class_declaration, k.abstract_class_declaration]);
    all.into_iter().filter_map(move |class| Some((class, class.text_of(f.name).filter(|name| !name.is_empty())?, class.child(f.body)?)))
}

fn extends_other(class: Node) -> bool {
    class.named_children().any(|part| part.is(more::kinds().class_heritage) && js_regex!(r"\bextends\b").test(part.text()))
}

// port: src/extractors/plugins/javascript/routes/nestjs.ts#collectNestClassGuards@6254aa901cb7
pub fn collect_nest_class_guards<'t>(index: &Index<'t>, routes: &[Route<'t>], facts: &mut Vec<RouteFact<'t>>) {
    let classes = classes(index).map(|(node, name, body)| {
        let guards = class_decorators(body).into_iter().filter_map(guard_of).collect();
        GuardedClass { node, name, guards, derived: extends_other(node) }
    });
    collect_class_guard_facts(index, &classes.collect::<Vec<_>>(), routes, facts);
}

// port: src/extractors/plugins/javascript/routes/nestjs.ts#collectNestInheritedRoutes@8c6ba1f80f3d
pub fn collect_nest_inherited_routes<'t>(index: &Index<'t>, routes: &[Route<'t>], facts: &mut Vec<RouteFact<'t>>) {
    let classes = classes(index).map(|(node, name, body)| {
        let decorators = class_decorators(body);
        let scope = controller_scope(&decorators);
        RoutedClass {
            node,
            name,
            controller: decorators.iter().any(|decorator| decorator_call(*decorator).is_some_and(|(name, _)| name == "Controller")),
            abstract_class: node.is(kinds().abstract_class_declaration),
            mounts_own: !decorators.is_empty(),
            prefix: scope.prefix.into(),
            prefix_is_name: scope.prefix_name.is_some(),
            guards: scope.guards,
            versions: scope.versions,
            derived: extends_other(node),
        }
    });
    collect_inherited_route_facts(index, &classes.collect::<Vec<_>>(), routes, facts);
}

/// The fact that these guards stand before every route, as `given` says it.
///
// port: src/extractors/plugins/javascript/routes/nestjs.ts#NEST_GLOBAL_GUARDS@ee1a3fadd922
fn guards_of_all<'t>(line: u32, given: &str, classes: &[&str]) -> RouteFact<'t> {
    let data = Writer::text_of(|out| {
        out.object(|out| {
            out.key("guards").list(classes, |out, class| {
                out.object(|out| {
                    out.key("text").text(&[given, "(", class, ")"].concat());
                    out.key("policies").list([class], |out, class| out.text(class));
                });
            });
            out.key("calls").list(classes, |out, class| out.text(&[class, ".canActivate"].concat()));
        });
    });
    RouteFact { kind: "nest-global-guards", line, owner: None, data: Json(data) }
}

/// The fact that these interceptors stand around every route.
///
// port: src/extractors/plugins/javascript/routes/nestjs.ts#NEST_GLOBAL_INTERCEPTORS@d86337b963c1
fn interceptors_of_all<'t>(line: u32, given: &str, classes: &[&str]) -> RouteFact<'t> {
    let data = Writer::text_of(|out| {
        out.object(|out| {
            out.key("middleware").list(classes, |out, class| out.text(&[given, "(", class, ")"].concat()));
            out.key("calls").list(classes, |out, class| out.text(&[class, ".intercept"].concat()));
        });
    });
    RouteFact { kind: "nest-global-interceptors", line, owner: None, data: Json(data) }
}

/// The calls of a method that the application is told something for all routes with, and the classes that each is given. Only a
/// file that makes an application has one: a method with this name can be of another class.
fn told_for_all<'t>(index: &Index<'t>, method: &str) -> Vec<(u32, Vec<&'t str>)> {
    let (k, f) = (kinds(), fields());
    if !js_regex!(r"\bNestFactory\b").test(index.text) && !js_regex!(r#"['"]@nestjs\/core['"]"#).test(index.text) {
        return Vec::new();
    }
    let calls = index.of(k.call_expression);
    let calls = calls.filter(|call| call.child_of(f.function, k.member_expression).is_some_and(|callee| callee.text_of(f.property) == Some(method)));
    calls.map(|call| (index.line(call), given(call).filter_map(global_class).collect::<Vec<_>>())).filter(|(_, classes)| !classes.is_empty()).collect()
}

// port: src/extractors/plugins/javascript/routes/nestjs.ts#collectNestGlobalGuards@49b2e3df4cf5
pub fn collect_nest_global_guards<'t>(index: &Index<'t>, facts: &mut Vec<RouteFact<'t>>) {
    facts.extend(told_for_all(index, "useGlobalGuards").iter().map(|(line, classes)| guards_of_all(*line, "useGlobalGuards", classes)));
}

// port: src/extractors/plugins/javascript/routes/nestjs.ts#collectNestGlobalInterceptors@d55d5bed9b79
pub fn collect_nest_global_interceptors<'t>(index: &Index<'t>, facts: &mut Vec<RouteFact<'t>>) {
    facts.extend(told_for_all(index, "useGlobalInterceptors").iter().map(|(line, classes)| interceptors_of_all(*line, "useGlobalInterceptors", classes)));
}

/// The lists of `providers` of the modules in a file. Nothing without the word `@Module`.
fn provider_lists<'t>(index: &Index<'t>) -> Vec<Node<'t>> {
    let k = kinds();
    if !js_regex!(r"@Module\b").test(index.text) {
        return Vec::new();
    }
    let modules = index.of(k.decorator).filter_map(decorator_call).filter(|(name, _)| *name == "Module");
    let options = modules.filter_map(|(_, call)| given(call).next()).filter(|options| options.is(k.object));
    options.filter_map(|options| field(options, "providers")).filter(|list| list.is(k.array)).collect()
}

/// The class that an entry of `providers` puts in for a name of the framework: `useClass`, `useExisting` or `useValue`.
///
// port: src/extractors/plugins/javascript/routes/nestjs.ts#pushAppGuardFact@5d16589bb4b6
// port: src/extractors/plugins/javascript/routes/nestjs.ts#providerGuardClass@c0be224cb81d
// port: src/extractors/plugins/javascript/routes/nestjs.ts#providerInterceptorClass@f0cc39bb8a23
// port: src/extractors/plugins/javascript/routes/nestjs.ts#isAppGuardToken@241921a7959a
// port: src/extractors/plugins/javascript/routes/nestjs.ts#isAppInterceptorToken@d4131eed32da
fn provided_for<'t>(entry: Node<'t>, name: &str) -> Option<&'t str> {
    field(entry, "provide").filter(|provided| provided.is(kinds().identifier) && provided.text() == name)?;
    ["useClass", "useExisting", "useValue"].iter().find_map(|key| global_class(field(entry, key)?))
}

/// Every list that a variable has, wherever it stands. Of two with one name the last one counts.
///
// port: src/extractors/plugins/javascript/routes/nestjs.ts#moduleLevelArrays@13b3d4fbb519
fn named_lists<'t>(index: &Index<'t>) -> LookupMap<&'t str, Node<'t>> {
    let (k, f) = (kinds(), fields());
    let mut lists = LookupMap::new();
    // A declaration gives all its names before anything that stands in their values does.
    for declaration in index.of_kinds(&[k.lexical_declaration, k.variable_declaration]) {
        for variable in declaration.named_children().filter(|child| child.is(k.variable_declarator)) {
            let name = variable.text_of(f.name).filter(|name| !name.is_empty());
            if let Some((name, list)) = name.zip(variable.child_of(f.value, k.array)) {
                lists.insert(name, list);
            }
        }
    }
    lists
}

/// The guards that modules put before every route, also in a list that is spread into the one of the module.
///
// port: src/extractors/plugins/javascript/routes/nestjs.ts#collectNestAppGuards@b0ebd543c17c
// port: src/extractors/plugins/javascript/routes/nestjs.ts#walkProviderArray@e3634a332170
pub fn collect_nest_app_guards<'t>(index: &Index<'t>, facts: &mut Vec<RouteFact<'t>>) {
    let k = kinds();
    let lists = provider_lists(index);
    if lists.is_empty() {
        return;
    }
    let named = named_lists(index);
    for list in lists {
        let mut seen = LookupSet::new();
        let mut open = vec![list.named_children()];
        while let Some(entries) = open.last_mut() {
            let Some(entry) = entries.next() else {
                open.pop();
                continue;
            };
            if entry.is(k.object) {
                facts.extend(provided_for(entry, "APP_GUARD").map(|class| guards_of_all(index.line(entry), "APP_GUARD", &[class])));
            } else if let Some(name) = entry.named_child(0).filter(|name| entry.is(k.spread_element) && name.is(k.identifier)) {
                if seen.insert(name.text()) {
                    open.extend(named.get(name.text()).map(|list| list.named_children()));
                }
            }
        }
    }
}

// port: src/extractors/plugins/javascript/routes/nestjs.ts#collectNestAppInterceptors@0f18d83ff5b1
pub fn collect_nest_app_interceptors<'t>(index: &Index<'t>, facts: &mut Vec<RouteFact<'t>>) {
    for entry in provider_lists(index).into_iter().flat_map(|list| list.named_children()).filter(|entry| entry.is(kinds().object)) {
        facts.extend(provided_for(entry, "APP_INTERCEPTOR").map(|class| interceptors_of_all(index.line(entry), "APP_INTERCEPTOR", &[class])));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn read(text: &str) -> Vec<String> {
        with_tree(text, |index| {
            let (mut routes, mut facts) = (Vec::new(), Vec::new());
            index.tree.nodes().for_each(|node| visit_nestjs_route(index, node, &mut routes, &mut facts));
            let route = |route: &Route| {
                let params: Vec<_> = route.params.iter().map(|param| format!("{}:{}", param.name, param.binding.unwrap_or("-"))).collect();
                let filters = route.filters.iter().map(|filter| format!("{}{}", filter.kind, if filter.enabled.is_some() { " off" } else { "" }));
                let answer = route.responses.first().map(|answer| format!("{} {}", answer.status.unwrap_or(0), answer.of.as_deref().unwrap_or("-")));
                let parts = [params.join(" "), filters.collect::<Vec<_>>().join(" "), route.versions.join(" "), answer.unwrap_or_default()];
                format!("{} {} {} | {}", route.line, route.http_method.as_deref().unwrap(), route.handler.as_deref().unwrap_or("-"), parts.join(" | "))
            };
            routes.iter().map(route).collect()
        })
    }

    fn facts(text: &str, of: impl for<'t> Fn(&Index<'t>, &mut Vec<RouteFact<'t>>)) -> Vec<String> {
        with_tree(text, |index| {
            let mut facts = Vec::new();
            of(index, &mut facts);
            facts.iter().map(|fact| format!("{} {} {} {}", fact.line, fact.kind, fact.owner.as_deref().unwrap_or("-"), fact.data.0)).collect()
        })
    }

    fn classes_of(text: &str) -> Vec<String> {
        facts(text, |index, facts| {
            let mut routes = Vec::new();
            index.tree.nodes().for_each(|node| visit_nestjs_route(index, node, &mut routes, &mut Vec::new()));
            collect_nest_class_guards(index, &routes, facts);
            collect_nest_inherited_routes(index, &routes, facts);
        })
    }

    #[test]
    fn a_decorator_makes_a_route_of_the_method_behind_it() {
        let text = "@UsePipes(new ValidationPipe())\n@Controller({ path: 'clubs', version: '1' })\nexport class Clubs {\n constructor() {}\n\
            @Get(':id') // the club\n @HttpCode(HttpStatus.FOUND) one(@Param('id') id: string, @Body() kit: Kit, @Req() req, @Own() own, @Plain plain) {}\n\
            @Version(['2', '3']) @SkipThrottle() @Post(['a', `b`]) sign(): Promise<Club> {}\n @Get() left = 1;\n @common.Delete() @HttpCode(204) drop(): Promise<void> {}\n}";
        assert_eq!(
            read(text),
            [
                "5 GET one | id:route kit:body req:services own:- plain:- | validation | 1 | 302 -",
                "7 POST sign |  | validation rate-limit off | 2 3 | 201 Promise<Club>",
                "7 POST sign |  | validation rate-limit off | 2 3 | 201 Promise<Club>",
                "9 DELETE drop |  | validation | 1 | 204 -",
            ]
        );
    }

    #[test]
    fn a_path_can_be_a_name_of_another_file() {
        with_tree("class A { @Get(Paths.ONE) a() {} @Get(`${Paths.ONE}/x`) b() {} @Get(`${a()}`) c() {} @Get(on ? 'a' : 'b') d() {} @Get({ path: 'e' }) e() {} @Get([]) f() {} }", |index| {
            let paths = |node: Node<'_>| {
                let (_, call) = decorator_call(node).unwrap();
                paths_of(call).iter().map(|written| format!("{} {}", written.path, written.template.as_deref().unwrap_or("-"))).collect::<Vec<_>>().join(", ")
            };
            let all: Vec<_> = index.of(kinds().decorator).map(paths).collect();
            assert_eq!(all, [" ${Paths.ONE}", " ${Paths.ONE}/x", " ${`$a()`}", " ${on ? 'a' : 'b'}", "e -", " -"]);
        });
    }

    #[test]
    fn a_class_says_its_guards_and_what_it_extends() {
        let text = "@UseGuards(KitGuard, AuthGuard('jwt'), new league.CupGuard(), other)\nclass Base { @Get() all() {} }\n\
            @Controller('clubs')\nclass Clubs extends Base {\n @Get('x') one() {}\n}\n@Public() abstract class Open {}\n@Roles() class Empty {}";
        let asks = r#"{"text":"UseGuards(KitGuard, AuthGuard('jwt'), new league.CupGuard(), other)","schemes":["jwt"],"policies":["KitGuard","league.CupGuard","other"],"classes":["KitGuard","AuthGuard","CupGuard"]}"#;
        let found = classes_of(text);
        assert_eq!(found[0], format!(r#"1 class-guards Base {{"guards":[{asks}]}}"#));
        assert_eq!(found[1], r#"3 class-routes Clubs {"lines":[5]}"#);
        assert_eq!(found[2], r#"7 class-guards Open {"guards":[{"text":"Public()","anonymous":true}]}"#);
        assert_eq!(found[3], r#"8 class-guards Empty {"guards":[{"text":"Roles()","roles":[]}]}"#);
        assert!(
            found[4].starts_with(r#"1 inherited-routes Base {"controller":false,"abstract":false,"mountsOwnRows":true,"prefix":"","guards":[{"#),
            "{}",
            found[4]
        );
        assert!(found[5].starts_with(r#"3 inherited-routes Clubs {"controller":true,"abstract":false,"mountsOwnRows":true,"prefix":"clubs","guards":[],"versions":[],"routes":[{"line":5,"httpMethod":"GET","handler":"one","tail":"#), "{}", found[5]);
        assert_eq!(found.len(), 6);
    }

    #[test]
    fn an_application_has_guards_and_interceptors_for_all_routes() {
        let text = "const app = NestFactory.create(M);\napp.useGlobalGuards(new KitGuard(), app.get(CupGuard), other, app.find(No));\napp.useGlobalGuards(other);\napp.useGlobalInterceptors(new Log());";
        assert_eq!(
            facts(text, collect_nest_global_guards),
            [
                r#"2 nest-global-guards - {"guards":[{"text":"useGlobalGuards(KitGuard)","policies":["KitGuard"]},{"text":"useGlobalGuards(CupGuard)","policies":["CupGuard"]}],"calls":["KitGuard.canActivate","CupGuard.canActivate"]}"#
            ]
        );
        assert_eq!(
            facts(text, collect_nest_global_interceptors),
            [r#"4 nest-global-interceptors - {"middleware":["useGlobalInterceptors(Log)"],"calls":["Log.intercept"]}"#]
        );
        assert!(facts("app.useGlobalGuards(new KitGuard());", collect_nest_global_guards).is_empty());
    }

    #[test]
    fn a_module_has_them_among_its_providers() {
        let text = "const more = [{ provide: APP_GUARD, useClass: KitGuard }, ...more, ...rest];\nconst rest = [{ 'provide': APP_GUARD, useValue: new CupGuard() }];\n\
            @Module({ providers: [\n { provide: APP_INTERCEPTOR, useExisting: Log },\n ...more, ...more, { provide: APP_GUARD, useClass: small }, { provide: 'APP_GUARD', useClass: No } ] })\nclass M {}";
        let found: Vec<_> = facts(text, collect_nest_app_guards).iter().map(|fact| fact[..45].to_string()).collect();
        assert_eq!(found, [r#"1 nest-global-guards - {"guards":[{"text":"AP"#, r#"2 nest-global-guards - {"guards":[{"text":"AP"#]);
        assert_eq!(
            facts(text, collect_nest_app_interceptors),
            [r#"4 nest-global-interceptors - {"middleware":["APP_INTERCEPTOR(Log)"],"calls":["Log.intercept"]}"#]
        );
    }

    #[test]
    fn a_list_in_a_value_counts_after_the_names_beside_it() {
        let text = "const make = () => { const more = [{ provide: APP_GUARD, useClass: Inner }]; }, more = [{ provide: APP_GUARD, useClass: Outer }];\n\
            @Module({ providers: [...more] }) class M {}";
        let found = facts(text, collect_nest_app_guards);
        assert!(found.len() == 1 && found[0].contains("APP_GUARD(Inner)"), "{found:?}");
    }

    #[test]
    fn lists_that_are_spread_in_one_another_end() {
        let lists: String = (0..20_000).map(|at| format!("const a{at} = [...a{}];\n", at + 1)).collect();
        let text = format!("{lists}const a20000 = [{{ provide: APP_GUARD, useClass: KitGuard }}];\n@Module({{ providers: [...a0] }}) class M {{}}");
        assert_eq!(facts(&text, collect_nest_app_guards).len(), 1);
    }
}
