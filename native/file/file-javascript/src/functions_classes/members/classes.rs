//! A class: what it extends, its methods and its fields.

use file_tree::Node;
use js_regex::{dynamic, escape, js_regex, units};
use lookup::LookupSet;

use super::by_field::ByField;
use super::fields::{assigned_to_this, constructor_assignments, field_name, has_word, is_field, method_assigned_types, parameter_properties, parse_field};
use super::signatures::type_behind;
use super::{extract_decorators, own};
use crate::destructured_params::param_name_set;
use crate::functions_classes::bodies::{accessor_of, finish_body, typed_local_names};
use crate::functions_classes::origins::{
    bare_type_name, extract_url_templates, request_access_of, returned_segment, span_columns, url_template_record, UrlTemplateFound,
};
use crate::functions_classes::reader::{extract_js_params, jsdoc_of, parse_js_arrow_or_expr, put_effects};
use crate::index::Index;
use crate::jsdoc::{js_doc_implements, js_doc_is_interface, js_doc_return_type};
use crate::member_effects::member_effects_of;
use crate::records::{Cell, Class, Flow, Function, Invoked, Keyed, Param, Property, Text};
use crate::responses::responses_of;
use crate::shared::call_graph::extract_calls;
use crate::shared::node_helpers::get_visibility;
use crate::shared::type_parameter_bounds::type_parameter_names_of;
use crate::syntax::{fields, kinds, Steps};
use crate::type_binders::function_type_names;
use crate::url_expr::render_url_expr;
use crate::value_flow::field_value_flow;

/// What is read of the body of a class.
struct Reading<'i, 't> {
    index: &'i Index<'t>,
    class: Node<'t>,
    methods: Vec<Function<'t>>,
    properties: Vec<Property<'t>>,
    /// The texts that fields are given: `base = environment.apiUrl`, `this.resource = 'clubs'`.
    values: ByField<'t, Text<'t>>,
    concrete_members: usize,
    abstract_members: usize,
    constructor: Option<(Vec<Param<'t>>, Node<'t>)>,
    /// The bodies of the methods that run on an object of the class.
    instance_bodies: Vec<Node<'t>>,
}

/// A class by its own name, or by that of the variable that holds it.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.parseJsClass@e47aeb2489bb
pub fn parse_js_class<'t>(index: &Index<'t>, node: Node<'t>, is_exported: bool, bound_name: Option<&'t str>) -> Class<'t> {
    let (k, f) = (kinds(), fields());
    let doc = jsdoc_of(index, Some(node));
    let (extends, mut implements) = heritage(node);
    // JavaScript states in the comment what TypeScript has behind the name.
    for name in doc.map(js_doc_implements).unwrap_or_default() {
        if !implements.contains(&name) {
            implements.push(name);
        }
    }
    let mut read = Reading {
        index,
        class: node,
        methods: Vec::new(),
        properties: Vec::new(),
        values: ByField::default(),
        concrete_members: 0,
        abstract_members: 0,
        constructor: None,
        instance_bodies: Vec::new(),
    };
    let body = node.child(f.body);
    for member in body.into_iter().flat_map(Node::children) {
        read.member(member);
    }
    for member in body.into_iter().flat_map(Node::children).filter(|member| member.is(k.method_definition) && has_word(*member, "get")) {
        read.getter(member);
    }
    let constructor = read.constructor.take();
    if let Some((params, body)) = &constructor {
        let values = &mut read.values;
        constructor_assignments(index, *body, params, &mut read.properties, |field, value| state_value(index, values, field, Some(value)));
        read.constructor_handlers(*body);
    }
    let constructor = constructor.map(|(_, body)| body);
    method_assigned_types(index, &read.instance_bodies, constructor, &mut read.properties);
    let super_args = constructor.map(|body| arguments_of_base(index, body)).unwrap_or_default();
    read.value_flow(body, extends.is_some());

    // An abstract class with abstract members and nothing else is an interface but for its name: no behavior of its own, and
    // whatever extends it implements it. One member, field or constructor that is not abstract makes it a class.
    let is_abstract = node.is(k.abstract_class_declaration);
    let is_interface = doc.is_some_and(js_doc_is_interface) || (is_abstract && read.abstract_members > 0 && read.concrete_members == 0);
    Class {
        name: bound_name.or_else(|| node.text_of(f.name)).unwrap_or("anonymous").into(),
        extends,
        implements,
        decorators: extract_decorators(index, node),
        methods: read.methods,
        properties: read.properties,
        is_exported,
        line: index.line(node),
        end_line: index.end_line(node),
        type_parameter_names: type_parameter_names_of(index, node),
        kind: is_interface.then_some("interface"),
        is_abstract: is_abstract && !is_interface,
        field_values: known_field_values(read.values),
        super_args,
        order: vec![("kind", "typeParameterNames")],
        ..Class::default()
    }
}

/// The base of a class and the interfaces that it implements. TypeScript has clauses for them, JavaScript the bare expression.
fn heritage<'t>(class: Node<'t>) -> (Option<Text<'t>>, Vec<Text<'t>>) {
    let named = |node: Node<'t>| Some(bare_type_name(node.text())).filter(|name| !name.is_empty());
    let (mut extends, mut implements) = (None, Vec::new());
    for clause in class.children().filter(|child| child.is(own().class_heritage)).flat_map(Node::named_children) {
        if clause.is(own().extends_clause) {
            // The value has no type arguments.
            extends = clause.child(fields().value).and_then(named);
        } else if clause.is(kinds().implements_clause) {
            implements.extend(clause.named_children().filter_map(named));
        } else {
            extends = extends.or_else(|| named(clause));
        }
    }
    (extends, implements)
}

/// States the text that a field is given. A constant of the file stands for its value (`this.resource = endpoint`).
fn state_value<'t>(index: &Index<'t>, values: &mut ByField<'t, Text<'t>>, field: &'t str, value: Option<Node<'t>>) {
    let constants = index.module_strings();
    let Some(mut text) = render_url_expr(index, value) else { return };
    if !constants.is_empty() && text.contains("${") {
        text = js_regex!(r"\$\{([\w$]+)\}", "g")
            .replace_with(&*text, |hole| constants.get(hole.get(1).unwrap_or_default()).map_or(hole.as_str().to_string(), |known| known.to_string()))
            .into();
    }
    if units(&text) <= 300 {
        values.state(field.into(), Some(text));
    }
}

/// The texts of the fields that have one. A class with very many of them is a table.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#knownFieldValues@9fdd3a30f01a
pub(super) fn known_field_values<'t>(values: ByField<'t, Text<'t>>) -> Keyed<'t, Text<'t>> {
    values.known().take(50).collect()
}

/// What a constructor hands to the one of the base, as addresses with holes.
fn arguments_of_base<'t>(index: &Index<'t>, body: Node<'t>) -> Vec<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let calls = body.named_children().filter(|statement| statement.is(k.expression_statement)).filter_map(|statement| statement.named_child(0));
    let call = calls.filter(|call| call.is(k.call_expression)).find(|call| call.child_of(f.function, own().super_word).is_some());
    let arguments = call.and_then(|call| call.child(f.arguments)).into_iter().flat_map(Node::named_children).filter(|argument| !argument.is(k.comment));
    arguments.map(|argument| render_url_expr(index, Some(argument)).unwrap_or_else(|| format!("${{{}}}", argument.text()).into())).collect()
}

impl<'t> Reading<'_, 't> {
    fn member(&mut self, member: Node<'t>) {
        let k = kinds();
        if member.is(k.method_definition) {
            self.concrete_members += 1;
            self.method(member);
        } else if member.is(own().abstract_method_signature) {
            self.abstract_members += 1;
            self.methods.push(abstract_method(self.index, member));
        } else if is_field(member) {
            if has_word(member, "abstract") {
                self.abstract_members += 1;
            } else {
                self.concrete_members += 1;
            }
            self.field(member);
        } else if member.is(k.class_static_block) {
            self.concrete_members += 1;
        }
    }

    fn method(&mut self, member: Node<'t>) {
        let (index, f) = (self.index, fields());
        let name = member.text_of(f.name).unwrap_or("anonymous");
        let doc = jsdoc_of(index, Some(member));
        let list = member.child(f.parameters);
        let params = extract_js_params(index, list, doc);
        let body = member.child(f.body);
        let names = param_name_set(&params);
        // A method can build an address as a function does: `settings.apiUrl(path)`.
        let mut found = UrlTemplateFound::default();
        let mut templates = extract_url_templates(index, body, &names, Some(&mut found));
        // `static getCollectionResource() { return "albums"; }` names its part of a path.
        if templates.is_empty() && params.is_empty() && is_named_for_address(name) {
            templates.extend(returned_segment(body).filter(|segment| !segment.is_empty()));
        }
        let addresses = url_template_record(templates, found);
        let read = finish_body(index, extract_calls(index, body, None), body, &names, &params, None);
        let effects = member_effects_of(index, body, &params, &typed_local_names(&read.local_types), name == "constructor", None);
        let return_type = type_behind(member.child(f.return_type)).map(Text::Borrowed).or_else(|| doc.and_then(js_doc_return_type));
        let is_static = has_word(member, "static");
        let (column, end_column) = span_columns(index, member);
        let is_constructor = name == "constructor";
        let mut method = Function {
            name: name.into(),
            is_async: member.text().starts_with("async "),
            decorators: extract_decorators(index, member),
            calls: read.calls,
            line: index.line(member),
            end_line: index.end_line(member),
            type_parameter_names: function_type_names(index, member),
            column: Some(column),
            end_column: Some(end_column),
            is_static,
            sees_outer_type_parameters: is_static.then_some(false),
            accessor: accessor_of(member),
            local_types: read.local_types,
            value_flow: read.value_flow,
            returns_entry_of: addresses.returns_entry_of,
            // A type that is written says more than what is returned.
            returned_from: if return_type.as_deref().is_none_or(str::is_empty) { read.returned_from } else { Vec::new() },
            request_access: request_access_of(&params, body),
            responses: responses_of(index, &params, body),
            returned_spreads: read.returned_spreads,
            url_template: addresses.url_template,
            url_template_alternatives: addresses.url_template_alternatives,
            request_descriptor: addresses.request_descriptor,
            url_template_base: addresses.url_template_base,
            return_type,
            params,
            ..Function::default()
        };
        put_effects(&mut method, effects, doc);
        self.methods.push(method);
        if is_constructor {
            let params = self.methods.last().map(|method| method.params.clone()).unwrap_or_default();
            self.properties.extend(parameter_properties(index, list, &params));
            if let Some(body) = body {
                self.constructor = Some((params, body));
            }
        } else if let Some(body) = body.filter(|_| !is_static) {
            self.instance_bodies.push(body);
        }
    }

    fn field(&mut self, member: Node<'t>) {
        let k = kinds();
        let field = parse_field(self.index, member);
        let name = field_name(member).unwrap_or("unknown");
        self.properties.push(field);
        let value = member.child(fields().value);
        state_value(self.index, &mut self.values, name, value);
        // `onSave = (event) => { … }`: a method but for how it is written.
        let Some(value) = value else { return };
        if value.is_one_of(&[k.arrow_function, k.function_expression]) {
            self.held_method(name, value, member);
        } else if value.is(k.call_expression) && handed_on_only(self.class, name) {
            // `onHome = trackField('home')`: a factory makes the handler.
            self.methods.push(factory_handler(self.index, name, value, None, self.index.line(member)));
        }
    }

    /// The function that a field holds. It stands where the field does.
    fn held_method(&mut self, name: &'t str, value: Node<'t>, at: Node<'t>) {
        let method = parse_js_arrow_or_expr(self.index, name.into(), value, false, None);
        self.methods.push(Function { line: self.index.line(at), column: Some(self.index.column(at)), ..method });
    }

    /// `get stand() { return this.standRef; }` is read as `this.stand`: a field with the type that the getter states, or that of the field
    /// that it returns.
    fn getter(&mut self, member: Node<'t>) {
        let (k, f) = (kinds(), fields());
        let Some(name) = member.text_of(f.name).filter(|name| !name.is_empty()) else { return };
        if self.properties.iter().any(|known| known.name == name) {
            return;
        }
        let returned = || {
            let statement = model::only(member.child(f.body)?.named_children().filter(|statement| !statement.is(k.comment)))?;
            let value = statement.named_child(0).filter(|_| statement.is(k.return_statement))?;
            let target = if value.is_one_of(&[k.as_expression, k.non_null_expression]) { value.named_child(0)? } else { value };
            target.child_of(f.object, k.this).filter(|_| target.is(k.member_expression))?;
            let field = target.text_of(f.property)?;
            self.properties.iter().find(|known| known.name == field)?.of.clone()
        };
        let of = type_behind(member.child(f.return_type)).filter(|of| !of.is_empty()).map(Text::Borrowed).or_else(returned);
        if let Some(of) = of.filter(|of| !of.is_empty()) {
            let visibility = get_visibility(self.index, member);
            self.properties.push(Property { name: name.into(), of: Some(of), visibility, is_readonly: true, ..Property::default() });
        }
    }

    /// `this.onSave = (event) => { … }` in the constructor is a method too. Its calls are its own then, and not the constructor's.
    fn constructor_handlers(&mut self, body: Node<'t>) {
        let k = kinds();
        let mut own: LookupSet<Text> = self.methods.iter().map(|method| method.name.clone()).collect();
        let mut lines = Vec::new();
        for statement in body.named_children().filter(|statement| statement.is(k.expression_statement)) {
            let Some((field, Some(value))) = statement.named_child(0).and_then(assigned_to_this) else { continue };
            if own.contains(field) {
                continue;
            }
            if value.is(k.call_expression) && handed_on_only(self.class, field) {
                self.methods.push(factory_handler(self.index, field, value, Some(body), self.index.line(statement)));
            } else if value.is_one_of(&[k.arrow_function, k.function_expression]) {
                self.held_method(field, value, statement);
                lines.push(self.index.line(value)..=self.index.end_line(value));
            } else {
                continue;
            }
            own.insert(field.into());
        }
        if lines.is_empty() {
            return;
        }
        if let Some(constructor) = self.methods.iter_mut().find(|method| method.name == "constructor") {
            constructor.calls.retain(|call| !lines.iter().any(|lines| lines.contains(&call.line)));
            constructor.calls.forget_held();
        }
    }

    /// Where values that can be called go in a class. What a field is given at first (`onSave = this.save.bind(this)`,
    /// `handlers = [save]`) is said of the constructor, or of the first method. A call `this.kick()` of a field that the class stores a
    /// value in, and that is no method, runs what the field holds.
    ///
    // port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.classValueFlow@015ae4da52f3
    fn value_flow(&mut self, body: Option<Node<'t>>, has_base: bool) {
        let Some(body) = body.filter(|_| !self.methods.is_empty()) else { return };
        let holder = self.methods.iter().position(|method| method.name == "constructor").unwrap_or_default();
        for member in body.children().filter(|member| is_field(*member) && !has_word(*member, "static")) {
            let Some(name) = field_name(member).filter(|name| !name.is_empty()) else { continue };
            for flow in field_value_flow(self.index, name, member.child(fields().value)) {
                add_flow(&mut self.methods[holder], flow);
            }
        }
        let mut stored: LookupSet<Text> = LookupSet::new();
        for flow in self.methods.iter().flat_map(|method| &method.value_flow) {
            if let Flow::Copy { to, .. } | Flow::Seed { to, .. } | Flow::Result { to, .. } = flow {
                if let Some(member) = to.member.clone().filter(|_| to.name == "this") {
                    stored.insert(member);
                }
            }
        }
        if stored.is_empty() {
            return;
        }
        let own: LookupSet<Text> = self.methods.iter().map(|method| method.name.clone()).collect();
        let is_declared = |name: &str| self.properties.iter().any(|property| property.name == name);
        for method in &mut self.methods {
            let mut runs = Vec::new();
            for call in method.calls.iter().filter(|call| call.passed.is_none()) {
                let Some(member) = call.name.strip_prefix("this.") else { continue };
                if !stored.contains(member) || (own.contains(member) && !member.contains('.')) {
                    continue;
                }
                // It may be a method of the base: only a field that the class itself declares is its own.
                if has_base && !is_declared(member.split('.').next().unwrap_or_default()) {
                    continue;
                }
                let cell = Cell { name: "this".into(), member: Some(member.to_string().into()), module: false };
                runs.push(Flow::Invoke { cell, call: call.name.clone(), line: call.line, by: Invoked::default() });
            }
            runs.into_iter().for_each(|flow| add_flow(method, flow));
        }
    }
}

/// Adds a flow to a method. Where it is the first one, its key comes behind the others.
fn add_flow<'t>(method: &mut Function<'t>, flow: Flow<'t>) {
    if method.value_flow.is_empty() {
        method.order.push(("valueFlow", "blockScope"));
    }
    method.value_flow.push(flow);
}

/// Whether a method is named for the address that it gives: `getCollectionResource`, `apiPath`, `endpointUrl`.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#RESOURCE_METHOD@0127ba8c2f0e
fn is_named_for_address(name: &str) -> bool {
    js_regex!(r"(?:Resource|Url|Uri|Path|Endpoint|Route)$", "i").test(name)
}

/// `abstract find(name: string): Club;`: each class that extends this one has it. It is there so that a call on such an object reaches a
/// declaration.
fn abstract_method<'t>(index: &Index<'t>, member: Node<'t>) -> Function<'t> {
    let f = fields();
    let (column, end_column) = span_columns(index, member);
    Function {
        name: member.text_of(f.name).unwrap_or("anonymous").into(),
        params: extract_js_params(index, member.child(f.parameters), None),
        return_type: type_behind(member.child(f.return_type)).map(Text::Borrowed),
        line: index.line(member),
        end_line: index.end_line(member),
        column: Some(column),
        end_column: Some(end_column),
        is_abstract: true,
        type_parameter_names: function_type_names(index, member),
        ..Function::default()
    }
}

/// Whether the markup of a class hands `this.<field>` on as the handler of an event (`onChange={this.onHome}`), and the class
/// never calls it or reads a member of it. A field that holds a service, a signal or a store is not like that.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#handedOnOnly@cd03b1d82aba
fn handed_on_only(class: Node, field: &str) -> bool {
    let (text, name) = (class.text(), escape(field));
    let is_used = dynamic(&format!(r"\bthis\.{name}\s*(?:[.(\[]|\?\.)"), "").is_ok_and(|pattern| pattern.test(text));
    !is_used && dynamic(&format!(r"\bon[A-Z]\w*=\{{\s*this\.{name}\s*\}}"), "").is_ok_and(|pattern| pattern.test(text))
}

/// The handler that the call of a factory makes, as a method: its calls are those of the factory. Where the constructor declares the
/// factory, no other function has them, and they are those of its body. Else it is the call itself, which leads to the factory.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#factoryHandler@5a682543a6f8
fn factory_handler<'t>(index: &Index<'t>, name: &'t str, call: Node<'t>, constructor: Option<Node<'t>>, line: u32) -> Function<'t> {
    let (k, f) = (kinds(), fields());
    let callee = call.child_of(f.function, k.identifier).map(Node::text);
    let declarations =
        constructor.into_iter().flat_map(Node::named_children).filter(|statement| statement.is_one_of(&[k.lexical_declaration, k.variable_declaration]));
    let declarators = declarations.flat_map(Node::named_children).filter(|declarator| declarator.is(k.variable_declarator));
    let values = declarators.filter(|declarator| callee.is_some() && declarator.text_of(f.name) == callee).filter_map(|declarator| declarator.child(f.value));
    let factory = values.filter(|value| value.is_one_of(&[k.arrow_function, k.function_expression])).last();
    let body = factory.map_or(call, |factory| factory.child(f.body).unwrap_or(factory));
    Function { name: name.into(), calls: extract_calls(index, Some(body), None), line, end_line: index.end_line(call), ..Function::default() }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{first, with_grammar};
    use crate::Grammar;

    fn class<R>(text: &str, ask: impl FnOnce(Class) -> R) -> R {
        with_grammar(Grammar::Tsx, text, |index| {
            let is_class = |kind| kind == kinds().class_declaration || kind == kinds().abstract_class_declaration || kind == kinds().class;
            let node = index.tree.nodes().find(|node| is_class(node.kind()) && node.child(fields().body).is_some()).expect("a class");
            ask(parse_js_class(index, node, true, None))
        })
    }

    #[test]
    fn an_abstract_class_without_behavior_is_an_interface() {
        let kind = |text: &str| class(text, |class| (class.kind, class.is_abstract));
        assert_eq!(kind("abstract class Match { abstract play(): void; abstract score: number; }"), (Some("interface"), false));
        assert_eq!(kind("abstract class Match { abstract play(): void; end() {} }"), (None, true));
        assert_eq!(kind("abstract class Match { abstract play(): void; score = 4; }"), (None, true));
        assert_eq!(kind("abstract class Match { abstract play(): void; static { start(); } }"), (None, true));
        assert_eq!(kind("abstract class Match {}"), (None, true));
        assert_eq!(kind("class Match { play() {} }"), (None, false));
    }

    #[test]
    fn the_members_have_their_names_and_lines() {
        class("const Cup = class {\n  constructor(home) {}\n  static async play() {}\n  abstract stop(): void;\n}", |class| {
            assert_eq!((&*class.name, class.line, class.end_line), ("anonymous", 1, 5));
            let methods: Vec<_> = class.methods.iter().map(|method| (&*method.name, method.line, method.is_static, method.is_abstract)).collect();
            assert_eq!(methods, [("constructor", 2, false, false), ("play", 3, true, false), ("stop", 4, false, true)]);
        });
    }

    #[test]
    fn a_getter_is_read_as_a_field() {
        let text = "class Club { stand = new Stand(); get home() { /* it */ return this.stand; } get away(): Stand { return find(); } get fans() { return find(); } get stand() { return 1; } get cup() { return this.stand!; } get name() { log(); return this.stand; } }";
        let fields = class(text, |class| {
            class.properties.iter().map(|field| format!("{}:{}", field.name, field.of.as_deref().unwrap_or("-"))).collect::<Vec<_>>().join(" ")
        });
        assert_eq!(fields, "stand:Stand home:Stand away:Stand cup:Stand");
    }

    #[test]
    fn a_field_has_the_text_that_all_places_give_it() {
        let text = "class Clubs extends Resource { base = '/api'; path = '/clubs'; size = 4; constructor() { super('/league', /* all */ kind); this.path = '/cars'; this.name = 'clubs'; } }";
        class(text, |class| {
            let value = |name: &str| class.field_values.get(name).map(|value| value.to_string());
            assert_eq!([value("base"), value("path"), value("name")], [Some("/api".to_string()), None, Some("clubs".to_string())]);
            assert_eq!(class.super_args.iter().map(|value| &**value).collect::<Vec<_>>(), ["/league", "${kind}"]);
        });
        let long = |length| class(&format!("class Club {{ base = '{}'; }}", "/".repeat(length)), |class| class.field_values.get("base").is_some());
        assert_eq!((long(300), long(301)), (true, false));
        let many: String = (0..60).map(|at| format!("f{at} = '/{at}'; ")).collect();
        class(&format!("class Club {{ {many} }}"), |class| {
            assert_eq!((class.field_values.get("f49").is_some(), class.field_values.get("f50").is_some()), (true, false))
        });
    }

    #[test]
    fn a_handler_that_a_factory_makes_is_a_method() {
        let text =
            "class Page { onHome = track('home');\n onAway = track('away');\n onCup = track('cup');\n constructor() {\n this.onKick = track('kick'); }\n \
                    render() { this.onCup(); return <Club onHome={this.onHome} onKick={ this.onKick } onCup={this.onCup} />; } }";
        class(text, |class| {
            let methods: Vec<_> = class.methods.iter().map(|method| (&*method.name, method.line)).collect();
            assert_eq!(methods, [("onHome", 1), ("constructor", 4), ("render", 6), ("onKick", 5)]);
        });
    }

    #[test]
    fn a_name_can_say_that_a_method_gives_an_address() {
        let names = ["getCollectionResource", "apiURL", "path", "endpoint", "paths", "routeOf"];
        assert_eq!(names.map(is_named_for_address), [true, true, true, true, false, false]);
    }

    #[test]
    fn a_constant_of_the_file_stands_for_its_value() {
        with_grammar(Grammar::Tsx, "const ENDPOINT = 'clubs'; class Clubs { path = ENDPOINT; other = LATE; }", |index| {
            let clubs = parse_js_class(index, first(index, kinds().class_declaration), false, None);
            let expected = index.module_strings().get("ENDPOINT").map_or("${ENDPOINT}", |known| known);
            assert_eq!(clubs.field_values.get("path").map(|value| value.to_string()).as_deref(), Some(expected));
            assert_eq!(clubs.field_values.get("other").map(|value| value.to_string()).as_deref(), Some("${LATE}"));
        });
    }

    #[test]
    fn a_class_says_what_it_extends_and_implements() {
        let bases = |text: &str| {
            class(text, |class| {
                let implements: Vec<_> = class.implements.iter().map(|name| &**name).collect();
                format!("{} < {}", class.extends.as_deref().unwrap_or("-"), implements.join(","))
            })
        };
        assert_eq!(bases("class Cup extends league.Match<Kit> implements Final<Kit>, league.Round {}"), "league.Match < Final,league.Round");
        assert_eq!(bases("/** @implements {Round} */ class Cup extends Match {}"), "Match < Round");
        assert_eq!(bases("class Cup {}"), "- < ");
        with_grammar(Grammar::JavaScript, "/**\n * @implements {Round}\n */\nclass Cup extends Match {}", |index| {
            let cup = parse_js_class(index, first(index, kinds().class_declaration), false, None);
            assert_eq!((cup.extends.as_deref(), &*cup.implements), (Some("Match"), &["Round".into()][..]));
        });
    }

    #[test]
    fn what_a_field_holds_runs_where_it_is_called() {
        let flows = |text: &str| {
            class(text, |class| {
                let invoked = |flow: &Flow| match flow {
                    Flow::Invoke { cell, call, .. } if cell.name == "this" => Some(format!("{}@{call}", cell.member.as_deref().unwrap_or_default())),
                    _ => None,
                };
                class
                    .methods
                    .iter()
                    .map(|method| format!("{} {}", method.name, method.value_flow.iter().filter_map(invoked).collect::<Vec<_>>().join(",")))
                    .collect::<Vec<_>>()
            })
        };
        assert_eq!(flows("function save() {} class Club { onSave = save; run() { this.onSave(); this.other(); } }"), ["run onSave@this.onSave"]);
        assert_eq!(flows("class Club extends Base { run() { this.onSave(); } set(save: () => void) { this.onSave = save; } }"), ["run ", "set "]);
        assert_eq!(
            flows("class Club extends Base { onSave; run() { this.onSave(); } set(save: () => void) { this.onSave = save; } }"),
            ["run onSave@this.onSave", "set "]
        );
    }
}
