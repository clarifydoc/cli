//! What a stack of the AWS CDK creates and how it is wired: `new sqs.Queue(this, "Orders", { queueName: "orders" })` is a queue,
//! and `orders.grantConsumeMessages(worker)` lets the function `worker` read from it.
//!
//! A resource has the name that its properties give it, or the one of its construct.

use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupMap;

use crate::index::Index;
use crate::records::{DeployedEdge, DeployedResource, Text};
use crate::shared::node_helpers::{given, literal_string, strip_quotes};
use crate::syntax::{fields, kinds, Steps};

/// What a construct makes: a kind of service, its family, and the property that names it. A construct is known by its last
/// name, `/(?:^|\.)Queue$/`.
///
// port: src/extractors/plugins/javascript/cdk-resources.ts#CONSTRUCTS@439ac4be562c
fn service_of(construct: &str) -> Option<(&'static str, &'static str, &'static str)> {
    Some(match last_name(construct) {
        "Queue" => ("queue", "sqs", "queueName"),
        "Topic" => ("queue", "sns", "topicName"),
        "Table" | "TableV2" => ("datastore", "dynamodb", "tableName"),
        "Bucket" => ("datastore", "s3", "bucketName"),
        "DatabaseInstance" | "DatabaseCluster" | "ServerlessCluster" => ("datastore", "rds", "databaseName"),
        "Function" | "NodejsFunction" | "PythonFunction" | "DockerImageFunction" => ("app", "lambda", "functionName"),
        "CfnCacheCluster" | "CfnReplicationGroup" => ("cache", "redis", "clusterName"),
        _ => return None,
    })
}

/// What stands behind the last point of a name.
pub fn last_name(name: &str) -> &str {
    name.rfind('.').map_or(name, |point| &name[point + 1..])
}

// port: src/extractors/plugins/javascript/cdk-resources.ts#str@82cb30920ce3
// port: src/extractors/plugins/javascript/routes/cdk.ts#str@82cb30920ce3
pub fn written<'t>(index: &Index<'t>, node: Option<Node<'t>>) -> Option<Text<'t>> {
    literal_string(index, node, false, false)
}

// port: src/extractors/plugins/javascript/cdk-resources.ts#propOf@6f1540210fc4
fn property<'t>(object: Option<Node<'t>>, key: &str) -> Option<Node<'t>> {
    let (k, f) = (kinds(), fields());
    let mut pairs = object.filter(|object| object.is(k.object))?.named_children().filter(|part| part.is(k.pair));
    pairs.find(|pair| strip_quotes(pair.text_of(f.key).unwrap_or_default()) == key)?.child(f.value)
}

/// The variable that an expression begins with: `orders` of `orders.queueUrl`, and of `this.orders`.
fn root_variable<'t>(node: Option<Node<'t>>) -> Option<&'t str> {
    let (k, f) = (kinds(), fields());
    let mut node = node?;
    while node.is(k.member_expression) {
        let object = node.child(f.object)?;
        if object.is(k.this) {
            return node.text_of(f.property);
        }
        node = object;
    }
    node.is(k.identifier).then(|| node.text())
}

/// The resources that are found, and the wires between them, which are drawn when all are known.
#[derive(Default)]
struct Stack<'t> {
    all: Vec<DeployedResource<'t>>,
    /// The resource that a variable holds, by its number.
    held: LookupMap<&'t str, usize>,
    /// The variables that a resource is given, with what each comes from.
    wires: Vec<(usize, Option<&'t str>, Text<'t>)>,
}

impl<'t> Stack<'t> {
    fn declare(&mut self, index: &Index<'t>, holder: &'t str, value: Node<'t>) {
        let (k, f) = (kinds(), fields());
        let Some((kind, family, name)) = service_of(value.text_of(f.constructor).unwrap_or_default()) else { return };
        let props = given(value).nth(2);
        let name = written(index, property(props, name)).or_else(|| written(index, given(value).nth(1))).unwrap_or(holder.into());
        let handler = written(index, property(props, "handler")).filter(|handler| !handler.is_empty());
        let at = self.all.len();
        let mut made = DeployedResource { name, kind, family: Some(family), line: index.line(value), handler, ..DeployedResource::default() };
        for pair in
            property(props, "environment").filter(|env| env.is(k.object)).into_iter().flat_map(|env| env.named_children()).filter(|part| part.is(k.pair))
        {
            let key: Text = strip_quotes(pair.text_of(f.key).unwrap_or_default()).into();
            let from = pair.child(f.value);
            let value = written(index, from).unwrap_or_else(|| ["${", from.map_or("", Node::text), "}"].concat().into());
            made.env.get_or_insert_default().set(key.clone(), value);
            self.wires.push((at, root_variable(from), key));
        }
        self.held.insert(holder, at);
        self.all.push(made);
    }

    fn holds(&self, variable: Option<&str>) -> Option<usize> {
        self.held.get(variable?).copied()
    }

    fn link(&mut self, from: Option<usize>, to: Option<usize>, via: Text<'t>) {
        let (Some(from), Some(to)) = (from, to) else { return };
        if from == to {
            return;
        }
        let kind = match self.all[to].kind {
            "queue" => "bus",
            "app" => "http",
            _ => "db",
        };
        let to = self.all[to].name.clone();
        let edges = &mut self.all[from].edges;
        if !edges.iter().any(|edge| edge.to == to && edge.via == via) {
            edges.push(DeployedEdge { to, kind, via });
        }
    }
}

/// Whether a method lets a function use a resource.
///
// port: src/extractors/plugins/javascript/cdk-resources.ts#GRANT_RE@1d39ff3f0ee3
fn is_grant(method: &str) -> bool {
    js_regex!(r"^grant(?:SendMessages|ConsumeMessages|Publish|Subscribe|Read|Write|ReadWrite|ReadData|WriteData|ReadWriteData|FullAccess|Connect|DataApiAccess|Put|Delete)?$").test(method)
}

// port: src/extractors/plugins/javascript/cdk-resources.ts#extractCdkResources@f3566b312c73
pub fn extract_cdk_resources<'t>(index: &Index<'t>) -> Vec<DeployedResource<'t>> {
    if !uses_cdk(index.text) {
        return Vec::new();
    }
    let (k, f) = (kinds(), fields());
    let mut stack = Stack::default();
    let mut calls = Vec::new();
    for node in index.of_kinds(&[k.variable_declarator, k.assignment_expression, k.call_expression]) {
        if node.is(k.call_expression) {
            let Some(callee) = node.child_of(f.function, k.member_expression) else { continue };
            let method = callee.text_of(f.property).unwrap_or_default();
            if is_grant(method) || matches!(method, "addEventSource" | "addSubscription") {
                calls.push((root_variable(callee.child(f.object)), method, given(node).next()));
            }
            continue;
        }
        let (holder, value) = if node.is(k.variable_declarator) {
            (node.child(f.name), node.child(f.value))
        } else {
            let own = node.child_of(f.left, k.member_expression).filter(|left| left.child_of(f.object, k.this).is_some());
            (own.and_then(|own| own.child(f.property)), node.child(f.right))
        };
        let holder = holder.map(Node::text).filter(|holder| !holder.is_empty());
        if let (Some(holder), Some(value)) = (holder, value.filter(|value| value.is(k.new_expression))) {
            stack.declare(index, holder, value);
        }
    }
    for (from, variable, key) in std::mem::take(&mut stack.wires) {
        let to = stack.holds(variable);
        stack.link(Some(from), to, key);
    }
    for (variable, method, argument) in calls {
        let target = stack.holds(variable);
        // `worker.addEventSource(new SqsEventSource(orders))` and `goals.addSubscription(new LambdaSubscription(worker))`.
        let is_wrapped = !is_grant(method);
        let inner = if is_wrapped {
            argument.and_then(|argument| if argument.is(k.new_expression) { given(argument).next() } else { Some(argument) })
        } else {
            argument
        };
        let other = stack.holds(root_variable(inner));
        match method {
            "addEventSource" => stack.link(target, other, "event source".into()),
            "addSubscription" => stack.link(other, target, "subscription".into()),
            _ => stack.link(other, target, method.into()),
        }
    }
    stack.all
}

pub fn uses_cdk(text: &str) -> bool {
    js_regex!(r"aws-cdk-lib|@aws-cdk\/").test(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn resources(text: &str) -> Vec<String> {
        with_tree(&["import 'aws-cdk-lib';\n", text].concat(), |index| {
            let all = extract_cdk_resources(index);
            let shown = all.iter().map(|one| {
                let edges: Vec<_> = one.edges.iter().map(|edge| format!(" -{}-> {} ({})", edge.kind, edge.to, edge.via)).collect();
                let env: Vec<_> = one.env.iter().flat_map(|env| env.rows()).map(|(key, value)| format!(" {key}={value}")).collect();
                format!(
                    "{} {} {}/{}{}{}{}",
                    one.line,
                    one.name,
                    one.kind,
                    one.family.unwrap_or_default(),
                    one.handler.as_deref().map(|own| format!(" {own}")).unwrap_or_default(),
                    env.concat(),
                    edges.concat()
                )
            });
            shown.collect()
        })
    }

    #[test]
    fn each_construct_is_a_resource_with_its_name() {
        assert_eq!(resources("const a = new sqs.Queue(this, 'Goals', { 'queueName': `goals` });\nconst b = new Topic(this, 'News');\nthis.c = new TableV2(this);\nconst d = new Garage(this, 'D');\nd.e = new Queue();"), [
            "2 goals queue/sqs",
            "3 News queue/sns",
            "4 c datastore/dynamodb",
        ]);
        assert!(with_tree("const a = new Queue(this, 'Goals')", |index| extract_cdk_resources(index).is_empty()));
    }

    #[test]
    fn a_function_is_wired_to_what_it_is_given() {
        let text = "const goals = new Queue(this, 'Goals');
this.clubs = new Table(this, 'Clubs');
const worker = new lambda.Function(this, 'Worker', { handler: 'w.handle', environment: { GOALS: goals.queueUrl, 'CLUBS': this.clubs.tableName, STAGE: 'prod', 7: x(), ...all } });
goals.grantConsumeMessages(worker);
goals.grantConsumeMessages(worker);
worker.addEventSource(new SqsEventSource(goals));
goals.addSubscription(worker);
worker.grantRead(worker);
goals.grantAll(worker);
unknown.grantRead(worker);";
        assert_eq!(resources(text), [
            "2 Goals queue/sqs",
            "3 Clubs datastore/dynamodb",
            "4 Worker app/lambda w.handle 7=${x()} GOALS=${goals.queueUrl} CLUBS=${this.clubs.tableName} STAGE=prod -bus-> Goals (GOALS) -db-> Clubs (CLUBS) -bus-> Goals (grantConsumeMessages) -bus-> Goals (event source) -bus-> Goals (subscription)",
        ]);
    }
}
