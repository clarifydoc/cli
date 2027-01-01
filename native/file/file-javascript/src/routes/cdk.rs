//! The routes of an API Gateway that a stack of the AWS CDK wires to functions:
//! `api.root.addResource("clubs").addMethod("GET", new LambdaIntegration(list))`.
//!
//! Each is a fact with the module and the name of the function's handler. The project looks for that function. A path that is
//! only written is one from where the CDK runs, one with `__dirname` is one from the stack's own file.

use file_core::is_http_verb;
use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::{trim, Writer};

use crate::cdk_resources::{last_name, uses_cdk, written};
use crate::index::Index;
use crate::records::{Json, RouteFact, Text};
use crate::shared::node_helpers::given;
use crate::syntax::{fields, kinds, Steps};

/// Where the handler of a function is: its folder, what that is relative to (`file` or `cwd`), and `module.export`.
#[derive(Clone)]
struct Lambda {
    dir: String,
    base: &'static str,
    spec: String,
}

/// What the parameters of a function that makes a construct are given where it is called.
type Bound<'a, 't> = Option<&'a LookupMap<&'t str, Node<'t>>>;

/// A parameter is what it is given.
///
// port: src/extractors/plugins/javascript/routes/cdk.ts#bound@658ac2e20789
fn bound<'t>(node: Option<Node<'t>>, by: Bound<'_, 't>) -> Option<Node<'t>> {
    let k = kinds();
    let node = node?;
    let given = by.filter(|_| node.is_one_of(&[k.identifier, k.shorthand_property_identifier])).and_then(|by| by.get(node.text()));
    Some(given.copied().unwrap_or(node))
}

// port: src/extractors/plugins/javascript/routes/cdk.ts#propOfRaw@a562c4261cb5
fn property<'t>(object: Option<Node<'t>>, key: &str) -> Option<Node<'t>> {
    let (k, f) = (kinds(), fields());
    let mut parts = object?.named_children();
    let part = parts.find(|part| part.is(k.pair) && part.text_of(f.key) == Some(key) || part.is(k.shorthand_property_identifier) && part.text() == key)?;
    if part.is(k.pair) {
        part.child(f.value)
    } else {
        Some(part)
    }
}

/// A path, and what it is relative to: one that is written, `path.join(__dirname, …)`, `${__dirname}/…`.
///
// port: src/extractors/plugins/javascript/routes/cdk.ts#pathOf@4ff816480ce8
fn path_of<'t>(index: &Index<'t>, node: Option<Node<'t>>, by: Bound<'_, 't>) -> Option<(Text<'t>, &'static str)> {
    let (k, f) = (kinds(), fields());
    if let Some(path) = written(index, node) {
        return Some((path, "cwd"));
    }
    let node = node?;
    if node.is(k.template_string) {
        let path = js_regex!(r"^`\$\{__dirname\}\/?([^`$]*)`$").first_group(node.text())?;
        return Some((path.into(), "file"));
    }
    if node.is(k.call_expression) && js_regex!(r"^(?:path\.)?(?:join|resolve)$").test(node.text_of(f.function).unwrap_or_default()) {
        let mut parts = given(node);
        parts.next().filter(|first| first.text() == "__dirname")?;
        let parts: Option<Vec<_>> = parts.map(|part| written(index, bound(Some(part), by))).collect();
        return Some((parts?.join("/").into(), "file"));
    }
    None
}

/// The folder of a path and the name in it.
///
// port: src/extractors/plugins/javascript/routes/cdk.ts#dirname@b10590941898
// port: src/extractors/plugins/javascript/routes/cdk.ts#basename@b96be59c17b2
fn folder_and_name(path: &str) -> (&str, &str) {
    path.rsplit_once('/').unwrap_or(("", path))
}

/// The construct of a function, `/(?:^|\.)(Function|NodejsFunction|PythonFunction|SingletonFunction)$/`.
///
// port: src/extractors/plugins/javascript/routes/cdk.ts#FUNCTION_CTOR@66ac6ba160e9
fn function_construct<'t>(made: Node<'t>) -> Option<&'t str> {
    let name = last_name(made.text_of(fields().constructor)?);
    matches!(name, "Function" | "NodejsFunction" | "PythonFunction" | "SingletonFunction").then_some(name)
}

/// The handler that the properties of a construct name.
///
// port: src/extractors/plugins/javascript/routes/cdk.ts#lambdaOf@649166bc434a
fn lambda_of<'t>(index: &Index<'t>, construct: &str, props: Option<Node<'t>>, by: Bound<'_, 't>) -> Option<Lambda> {
    let (k, f) = (kinds(), fields());
    let props = bound(props, by);
    let node_of = |key: &str| bound(property(props, key), by);
    let text_of = |key: &str| written(index, node_of(key));
    let handler = text_of("handler");
    if construct == "NodejsFunction" {
        let (entry, base) = path_of(index, node_of("entry"), by)?;
        let (dir, name) = folder_and_name(&entry);
        let module = js_regex!(r"\.[cm]?[jt]sx?$").replace(name, "");
        return Some(Lambda { dir: dir.to_string(), base, spec: format!("{module}.{}", handler.as_deref().unwrap_or("handler")) });
    }
    if construct == "PythonFunction" {
        let (entry, base) = path_of(index, node_of("entry"), by)?;
        let module = text_of("index").unwrap_or("index.py".into());
        let module = module.strip_suffix(".py").unwrap_or(&module);
        return Some(Lambda { dir: entry.into_owned(), base, spec: format!("{module}.{}", handler.as_deref().unwrap_or("handler")) });
    }
    let code = node_of("code")
        .filter(|code| code.is(k.call_expression) && js_regex!(r"(?:^|\.)Code\.fromAsset$").test(code.text_of(f.function).unwrap_or_default()))?;
    let (dir, base) = path_of(index, bound(given(code).next(), by), by)?;
    Some(Lambda { dir: dir.into_owned(), base, spec: handler.filter(|handler| !handler.is_empty())?.into_owned() })
}

/// A function of the file that makes a construct and gives it back: its parameters and the construct.
type Factory<'t> = (Vec<&'t str>, Node<'t>);

fn factories<'t>(index: &Index<'t>) -> LookupMap<&'t str, Factory<'t>> {
    let (k, f) = (kinds(), fields());
    let mut all = LookupMap::new();
    if !js_regex!(r"\breturn\s+new\b|=>\s*new\b").test(index.text) {
        return all;
    }
    for node in index.of_kinds(&[k.function_declaration, k.method_definition, k.variable_declarator]) {
        let function = if node.is(k.variable_declarator) {
            node.child(f.value).filter(|value| value.is_one_of(&[k.arrow_function, k.function_expression, k.generator_function]))
        } else {
            Some(node)
        };
        let Some((function, name)) = function.zip(node.text_of(f.name).filter(|name| !name.is_empty())) else { continue };
        let made = function.child(f.body).and_then(|body| {
            if body.is(k.new_expression) {
                return Some(body);
            }
            let mut returned = body.named_children().filter(|part| part.is(k.return_statement)).filter_map(|part| part.named_child(0));
            returned.find(|value| value.is(k.new_expression))
        });
        let Some(made) = made.filter(|made| function_construct(*made).is_some()) else { continue };
        let params = function.child(f.parameters).into_iter().flat_map(|all| all.named_children()).map(|param| {
            let own = param.child(f.pattern).or_else(|| param.child(f.name)).unwrap_or(param).text();
            trim(&own[..own.find(['?', ':']).unwrap_or(own.len())])
        });
        all.insert(name, (params.collect(), made));
    }
    all
}

/// What the variables of a stack hold.
#[derive(Default)]
struct Stack<'t> {
    lambdas: LookupMap<&'t str, Option<Lambda>>,
    integrations: LookupMap<&'t str, &'t str>,
    resources: LookupMap<&'t str, String>,
    apis: LookupSet<&'t str>,
}

impl<'t> Stack<'t> {
    /// The variable of the function that an integration runs: `new LambdaIntegration(list)`, `new HttpLambdaIntegration("I", list)`.
    fn integrated(&self, node: Option<Node<'t>>) -> Option<&'t str> {
        let (k, f) = (kinds(), fields());
        let node = node?;
        if node.is(k.identifier) {
            return self.integrations.get(node.text()).copied();
        }
        let is_one = node.is(k.new_expression) && node.text_of(f.constructor).unwrap_or_default().ends_with("LambdaIntegration");
        given(node).filter(|_| is_one).find(|part| part.is(k.identifier)).map(Node::text)
    }

    /// The path that an expression stands for: `api.root`, a variable, and `….addResource("clubs")` of either.
    fn path_of(&self, index: &Index<'t>, node: Option<Node<'t>>) -> Option<String> {
        let (k, f) = (kinds(), fields());
        let mut node = node?;
        let mut parts = Vec::new();
        while node.is(k.call_expression) {
            let callee = node.child_of(f.function, k.member_expression)?;
            matches!(callee.text_of(f.property), Some("addResource" | "resourceForPath")).then_some(())?;
            parts.push(written(index, given(node).next())?);
            node = callee.child(f.object)?;
        }
        let mut path = if node.is(k.identifier) {
            self.resources.get(node.text())?.clone()
        } else {
            let is_root =
                node.is(k.member_expression) && node.text_of(f.property) == Some("root") && self.apis.contains(node.text_of(f.object).unwrap_or_default());
            is_root.then(String::new)?
        };
        for part in parts.iter().rev() {
            path.push('/');
            // `/^\/+|(?<!\/)\/+$/g`
            path.push_str(part.trim_matches('/'));
        }
        Some(path)
    }

    // port: src/extractors/plugins/javascript/routes/cdk.ts#CDK_ROUTE@4b90dd8f43d9
    fn fact(&self, line: u32, method: Option<&str>, path: &str, function: Option<&str>) -> RouteFact<'t> {
        let lambda = function.and_then(|function| self.lambdas.get(function)).and_then(Option::as_ref);
        let data = Writer::text_of(|out| {
            out.object(|out| {
                out.key("method").text_or_null(method.filter(|method| *method != "ANY"));
                out.key("path").text(if path.is_empty() { "/" } else { path });
                out.key("lambda");
                match lambda {
                    Some(lambda) => out.object(|out| {
                        out.key("dir").text(&lambda.dir);
                        out.key("base").text(lambda.base);
                        out.key("spec").text(&lambda.spec);
                    }),
                    None => out.null(),
                }
            });
        });
        RouteFact { kind: "cdk:route", line, data: Json(data), ..RouteFact::default() }
    }

    fn declare(&mut self, index: &Index<'t>, declared: Node<'t>, factories: &LookupMap<&'t str, Factory<'t>>, facts: &mut Vec<RouteFact<'t>>) {
        let (k, f) = (kinds(), fields());
        let (Some(name), Some(value)) = (declared.text_of(f.name).filter(|name| !name.is_empty()), declared.child(f.value)) else { return };
        if value.is(k.call_expression) {
            let callee = value.child(f.function);
            let callee = callee.and_then(|callee| if callee.is(k.member_expression) { callee.text_of(f.property) } else { Some(callee.text()) });
            if let Some((params, made)) = callee.and_then(|callee| factories.get(callee)) {
                let mut by = LookupMap::new();
                for (param, value) in params.iter().zip(given(value)) {
                    by.insert(*param, value);
                }
                self.lambdas.insert(name, lambda_of(index, function_construct(*made).unwrap_or_default(), given(*made).nth(2), Some(&by)));
            }
        }
        if !value.is(k.new_expression) {
            if let Some(path) = self.path_of(index, Some(value)) {
                self.resources.insert(name, path);
            }
            return;
        }
        let construct = value.text_of(f.constructor).unwrap_or_default();
        let props = given(value).nth(2);
        if let Some(function) = function_construct(value) {
            self.lambdas.insert(name, lambda_of(index, function, props, None));
        } else if construct.ends_with("LambdaIntegration") {
            if let Some(function) = self.integrated(Some(value)).filter(|function| !function.is_empty()) {
                self.integrations.insert(name, function);
            }
        } else if matches!(last_name(construct), "RestApi" | "LambdaRestApi" | "SpecRestApi" | "HttpApi") {
            self.apis.insert(name);
            // One that hands on every request.
            let hands_on = last_name(construct) == "LambdaRestApi" && property(props, "proxy").is_none_or(|proxy| proxy.text() != "false");
            if let Some(handler) = property(props, "handler").filter(|handler| hands_on && handler.is(k.identifier)) {
                facts.push(self.fact(index.line(declared), None, "/{proxy+}", Some(handler.text())));
            }
        }
    }

    fn call(&self, index: &Index<'t>, call: Node<'t>, facts: &mut Vec<RouteFact<'t>>) {
        let (k, f) = (kinds(), fields());
        let Some(callee) = call.child_of(f.function, k.member_expression) else { return };
        let line = index.line(call);
        match callee.text_of(f.property) {
            Some("addMethod") => {
                let Some(verb) = written(index, given(call).next()).filter(|verb| !verb.is_empty()) else { return };
                let Some(path) = self.path_of(index, callee.child(f.object)) else { return };
                facts.push(self.fact(line, Some(&verb.to_uppercase()), &path, self.integrated(given(call).nth(1))));
            }
            Some("addRoutes") if self.apis.contains(callee.text_of(f.object).unwrap_or_default()) => {
                let options = given(call).next();
                let Some(path) = written(index, property(options, "path")) else { return };
                let function = self.integrated(property(options, "integration"));
                let methods =
                    property(options, "methods").into_iter().flat_map(|all| all.named_children()).map(|method| last_name(method.text()).to_uppercase());
                let mut methods: Vec<_> = methods.filter(|method| is_http_verb(method) || method == "ANY").collect();
                if methods.is_empty() {
                    methods.push("ANY".to_string());
                }
                facts.extend(methods.iter().map(|method| self.fact(line, Some(method), &path, function)));
            }
            _ => {}
        }
    }
}

// port: src/extractors/plugins/javascript/routes/cdk.ts#collectCdkRoutes@ef63d35fe539
pub fn collect_cdk_routes<'t>(index: &Index<'t>, facts: &mut Vec<RouteFact<'t>>) {
    if !uses_cdk(index.text) {
        return;
    }
    let k = kinds();
    let factories = factories(index);
    let mut stack = Stack::default();
    for node in index.of_kinds(&[k.variable_declarator, k.call_expression]) {
        if node.is(k.variable_declarator) {
            stack.declare(index, node, &factories, facts);
        } else {
            stack.call(index, node, facts);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn facts(text: &str) -> Vec<String> {
        with_tree(&["import { App } from 'aws-cdk-lib';\n", text].concat(), |index| {
            let mut facts = Vec::new();
            collect_cdk_routes(index, &mut facts);
            facts.iter().map(|fact| format!("{} {}", fact.line, fact.data.0)).collect()
        })
    }

    #[test]
    fn a_method_of_a_resource_is_a_route() {
        let text = r#"const list = new lambda.Function(this, "List", { handler: "clubs.list", code: lambda.Code.fromAsset("lambda") });
const get = new NodejsFunction(this, "Get", { entry: path.join(__dirname, "../src", "get.ts"), handler: "run" });
const api = new apigw.RestApi(this, "Api");
const clubs = api.root.addResource("/clubs/");
const integration = new LambdaIntegration(get);
clubs.addMethod("get", new apigw.LambdaIntegration(list));
clubs.addResource("{id}").addMethod("ANY", integration);
api.root.addMethod("POST");
other.root.addMethod("POST", integration);"#;
        assert_eq!(
            facts(text),
            [
                r#"7 {"method":"GET","path":"/clubs","lambda":{"dir":"lambda","base":"cwd","spec":"clubs.list"}}"#,
                r#"8 {"method":null,"path":"/clubs/{id}","lambda":{"dir":"../src","base":"file","spec":"get.run"}}"#,
                r#"9 {"method":"POST","path":"/","lambda":null}"#,
            ]
        );
    }

    #[test]
    fn an_api_takes_several_methods_or_every_request() {
        let text = r#"const run = new PythonFunction(this, "R", { entry: `${__dirname}/lambda`, index: "goals.py" });
const api = new HttpApi(this, "Api");
api.addRoutes({ path: "/goals", methods: [HttpMethod.POST, HttpMethod.get, HttpMethod.NONE], integration: new HttpLambdaIntegration("I", run) });
api.addRoutes({ path: "/", integration: x });
const all = new LambdaRestApi(this, "All", { handler: run });
const some = new LambdaRestApi(this, "Some", { handler: run, proxy: false });"#;
        let lambda = r#""lambda":{"dir":"lambda","base":"file","spec":"goals.handler"}"#;
        assert_eq!(
            facts(text),
            [
                format!(r#"4 {{"method":"POST","path":"/goals",{lambda}}}"#),
                format!(r#"4 {{"method":"GET","path":"/goals",{lambda}}}"#),
                r#"5 {"method":null,"path":"/","lambda":null}"#.to_string(),
                format!(r#"6 {{"method":null,"path":"/{{proxy+}}",{lambda}}}"#),
            ]
        );
    }

    #[test]
    fn a_construct_of_a_helper_has_what_the_helper_is_given() {
        let text = r#"const api = new RestApi(this, "Api");
const list = this.make(this, "List", "clubs.list");
class S { make(scope: S, id: string, handler?: string) { log(); return new Function(scope, id, { handler, code: Code.fromAsset(id) }); } }
api.root.addMethod("GET", new LambdaIntegration(list));"#;
        assert_eq!(facts(text), [r#"5 {"method":"GET","path":"/","lambda":{"dir":"List","base":"cwd","spec":"clubs.list"}}"#]);
    }
}
