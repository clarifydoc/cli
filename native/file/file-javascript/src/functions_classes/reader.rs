//! The walk that finds functions and classes, and one function of it.

use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupSet;
use model::without_space;

use crate::anonymous_scopes::anonymous_holder;
use crate::call_hooks::callback_target;
use crate::commonjs_exports::{common_js_export, CommonJsExport};
use crate::destructured_params::param_name_set;
use crate::di::{injection_of, Injection};
use crate::functions_classes::bodies::{accessor_of, composable_getter_of, composable_locals, finish_body, handed_back, typed_local_names, unwrap_value};
use crate::functions_classes::members::{
    add_other_classes, add_other_functions, collect_js_class_like, component_factory_object, extract_call_argument_members, extract_decorators,
    extract_namespace_functions, extract_store_call_actions, extract_vue_options_members, factory_object, function_object_returned, namespace_of,
    object_assign_args, pinia_store_function, returned_object, type_behind,
};
use crate::functions_classes::origins::{
    action_key_name, block_scope_of, extract_url_templates, object_key_name, pinia_store_of, request_access_of, type_parameter_bound, url_template_record,
    vue_component_options, UrlTemplateFound,
};
use crate::iife_locals::iife_local;
use crate::index::{Index, Skip};
use crate::jsdoc::{js_doc_param_types, js_doc_return_type, preceding_js_doc};
use crate::member_effects::{member_effects_of, with_js_doc_throws, Effects};
use crate::name_binding::declared_field;
use crate::node_utils::is_name;
use crate::records::{Call, Class, Function, Param, Returned, Text};
use crate::responses::responses_of;
use crate::shared::call_graph::extract_calls;
use crate::syntax::{fields, kinds, Steps};
use crate::type_binders::function_type_names;
use crate::wrapped_functions::{exported_function, handler_of, is_function_expression, nested_handler_of, wrapped_callee_name, wrapped_function};

/// How deep the objects of a namespace stand in one another whose members have a name (`api.clubs.admin.get`).
///
// port: src/extractors/plugins/javascript/functions-classes.ts#MAX_NAMESPACE_DEPTH@fa77835f011c
pub const MAX_NAMESPACE_DEPTH: u32 = 3;

/// The functions of a file. A method that is given to a prototype is one of its class, and none here.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.extractFunctions@cb6d43e35c0d
pub fn extract_functions<'t>(index: &Index<'t>) -> Vec<Function<'t>> {
    let mut functions = Vec::new();
    extract_js_functions(index, index.tree.root(), &mut functions);
    add_other_functions(index, functions)
}

/// The classes of a file, and what stands for one.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.extractClasses@7729f8b8020b
pub fn extract_classes<'t>(index: &Index<'t>) -> Vec<Class<'t>> {
    let mut classes = Vec::new();
    extract_js_classes(index, index.tree.root(), &mut classes);
    add_other_classes(index, &mut classes);
    classes
}

/// Whether a comment of the file may state a type.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JSDOC_TAG_RE@1394fa950340
pub fn states_types_in_comments(index: &Index) -> bool {
    js_regex!(r"@(?:param|arg|argument|returns?|type|implements|interface|throws|exception)\b").test(index.text)
}

/// The comment above a node, where the file has any that states a type.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.jsdocOf@8832663994f3
pub fn jsdoc_of<'t>(index: &Index<'t>, node: Option<Node<'t>>) -> Option<&'t str> {
    node.filter(|_| *index.states_types_in_comments()).and_then(|node| preceding_js_doc(index, node))
}

/// What is left to read of a file.
#[derive(Clone, Copy)]
enum Step<'t> {
    /// All children of a node.
    Below(Node<'t>, Seen),
    Child(Node<'t>, Seen),
    /// One name of a declaration.
    Name(Node<'t>, Node<'t>, Seen),
}

/// Where a node stands.
#[derive(Clone, Copy, Default)]
struct Seen {
    is_exported: bool,
    /// It stands in the module itself, or in an export of it: there an object of functions is a namespace. Elsewhere it is a value
    /// that a function builds and hands on.
    in_module: bool,
    /// It stands in the function that wraps a whole script (`(function () { … })();`).
    in_script: bool,
}

/// The walk over a file.
struct Reader<'i, 'f, 't> {
    index: &'i Index<'t>,
    functions: &'f mut Vec<Function<'t>>,
    /// The next one stands last.
    left: Vec<Step<'t>>,
    has_stores: bool,
    has_components: bool,
}

/// The functions below a node, in the order of the text: those that a name holds, wherever they stand. One without a name is
/// part of the function around it.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.extractJsFunctions@581e7bb4c892
fn extract_js_functions<'t>(index: &Index<'t>, node: Node<'t>, functions: &mut Vec<Function<'t>>) {
    let mut reader =
        Reader { index, functions, left: Vec::new(), has_stores: index.text.contains("defineStore"), has_components: index.text.contains("Alpine.data(") };
    reader.left.push(Step::Below(node, Seen::default()));
    while let Some(step) = reader.left.pop() {
        match step {
            Step::Below(node, seen) => {
                let is_program = |node: Node| node.is(kinds().program);
                let in_module = is_program(node) || (node.is(kinds().export_statement) && node.parent().is_some_and(is_program));
                let seen = Seen { in_module, ..seen };
                reader.next(node.children().map(|child| Step::Child(child, seen)));
            }
            Step::Child(node, seen) => reader.child(node, seen),
            Step::Name(declaration, declarator, seen) => reader.declared(declaration, declarator, seen),
        }
    }
}

/// Whether a function of the list is called so.
fn has(functions: &[Function], name: &str) -> bool {
    functions.iter().any(|function| function.name == name)
}

/// What the block of a function holds: its body, and then what its parameters are if they are not given. Nothing where the
/// function only has a value (`() => kick()`).
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.extractFunctionValueBody@5d9bc8d4ced5
fn block_and_parameters(function: Node<'_>) -> Option<[Option<Node<'_>>; 2]> {
    let body = function.child_of(fields().body, kinds().statement_block)?;
    Some([Some(body), function.child(fields().parameters)])
}

impl<'t> Reader<'_, '_, 't> {
    /// Puts steps before all others, in their order.
    fn next(&mut self, steps: impl Iterator<Item = Step<'t>>) {
        let from = self.left.len();
        self.left.extend(steps);
        self.left[from..].reverse();
    }

    fn below(&mut self, nodes: impl IntoIterator<Item = Option<Node<'t>>>) {
        self.next(nodes.into_iter().flatten().map(|node| Step::Below(node, Seen::default())));
    }

    fn members(&mut self, prefix: Option<&str>, object: Option<Node<'t>>, is_exported: bool) {
        if let Some(object) = object {
            extract_object_members(self.index, prefix, object, self.functions, is_exported, 0, false);
        }
    }

    fn hold(&mut self, name: impl Into<Text<'t>>, node: Node<'t>, is_exported: bool) {
        self.functions.push(parse_js_arrow_or_expr(self.index, name.into(), node, is_exported, None));
    }

    fn child(&mut self, node: Node<'t>, seen: Seen) {
        let k = kinds();
        if node.is(k.export_statement) {
            self.export(node, seen);
            self.next([Step::Below(node, Seen { is_exported: true, ..Seen::default() })].into_iter());
            return;
        }
        let is_statement = node.is(k.expression_statement);
        let expression = node.named_child(0).filter(|_| is_statement);
        if let Some(namespace) = namespace_of(node) {
            extract_namespace_functions(self.index, namespace, "", self.functions);
            return;
        }
        if is_statement && self.statement(expression, seen) {
            return;
        }
        if node.is_one_of(&[k.function_declaration, k.generator_function_declaration]) {
            self.functions.push(parse_js_function(self.index, node, seen.is_exported));
            self.result_of_factory(node, seen);
            self.below([node.child(fields().body)]);
        } else if node.is_one_of(&[k.lexical_declaration, k.variable_declaration]) {
            self.next(node.children().filter(|child| child.is(k.variable_declarator)).map(|child| Step::Name(node, child, seen)));
        } else if !node.is_one_of(&[k.class_declaration, k.abstract_class_declaration, k.class_body]) {
            self.below([Some(node)]);
        }
    }

    /// The functions that the default of a module is or has.
    fn export(&mut self, node: Node<'t>, seen: Seen) {
        if !seen.in_module {
            return;
        }
        let (k, f, index) = (kinds(), fields(), self.index);
        if let Some(value) = node.child(f.value) {
            if let Some(options) = vue_component_options(value) {
                extract_vue_options_members(index, options, self.functions);
            } else if value.is(k.object) {
                self.members(None, Some(value), true);
            } else {
                self.exported_value(value);
            }
        }
        let is_default = node.children().any(|child| child.is_word("default"));
        let declaration = node.child_of(f.declaration, k.function_declaration).filter(|_| is_default);
        // `export default function clubForm() { return { save() { … } } }`: a template calls its members.
        if let Some((name, declaration)) = declaration.and_then(|declaration| Some((declaration.text_of(f.name)?, declaration))) {
            if !name.is_empty() && !js_regex!(r"^use[A-Z]").test(name) {
                self.members(Some(name), component_factory_object(declaration), true);
            }
        }
    }

    fn exported_value(&mut self, value: Node<'t>) {
        let (k, f, index) = (kinds(), fields(), self.index);
        self.members(None, returned_object(value), true);
        let is_call = value.is(k.call_expression);
        if let Some(wrapped) = is_call.then_some(value).and_then(|value| wrapped_function(index, value)) {
            // `export default memo(function ClubBadge() { … })`
            let name = wrapped.text_of(f.name).filter(|name| wrapped.is(k.function_expression) && !name.is_empty());
            if let Some(name) = name {
                self.hold(name, wrapped, true);
            }
        } else {
            let anonymous = if is_function_expression(value) && value.child(f.name).is_none() {
                Some(value)
            } else {
                is_call.then_some(value).and_then(|value| handler_of(index, value, true))
            };
            if let Some(function) = anonymous.filter(|_| !has(self.functions, "default")) {
                self.hold("default", function, true);
            }
        }
        if is_call || value.is(k.new_expression) {
            extract_store_call_actions(index, value, self.functions);
            extract_call_argument_members(index, value, Some("default"), self.functions);
        }
    }

    /// A statement that stores or registers functions. Whether what is below it is read with that.
    fn statement(&mut self, expression: Option<Node<'t>>, seen: Seen) -> bool {
        let (k, f, index) = (kinds(), fields(), self.index);
        let mut exported = None;
        if seen.in_module {
            // `Alpine.data("clubForm", (id) => ({ open() { … } }))`
            let call = expression.filter(|call| call.is(k.call_expression));
            let registers = |call: &Node<'t>| call.child_of(f.function, k.member_expression).is_some_and(|callee| callee.text() == "Alpine.data");
            let factory = call.filter(registers).and_then(|call| call.child(f.arguments)?.named_child(1));
            self.members(None, factory.and_then(returned_object), false);

            exported = common_js_export(index, expression);
            if let Some(CommonJsExport { name: None, value }) = exported {
                if let Some(options) = vue_component_options(value) {
                    extract_vue_options_members(index, options, self.functions);
                } else if value.is(k.object) {
                    self.members(None, Some(value), true);
                }
            }
        }
        let Some(expression) = expression.filter(|_| seen.in_module || seen.in_script) else { return false };
        if seen.in_module && self.wrapped_script(expression) {
            return true;
        }
        expression.is(k.assignment_expression) && self.assigned(expression, exported)
    }

    /// `(function () { … })();`: the script stands in that function.
    fn wrapped_script(&mut self, expression: Node<'t>) -> bool {
        let (k, f) = (kinds(), fields());
        let callee = Some(expression).filter(|call| call.is(k.call_expression)).and_then(|call| call.child(f.function));
        let function = callee.and_then(|callee| if callee.is(k.parenthesized_expression) { callee.named_child(0) } else { Some(callee) });
        let Some([body, parameters]) = function.filter(|function| is_function_expression(*function)).and_then(block_and_parameters) else {
            return false;
        };
        self.below([expression.child(f.arguments), parameters]);
        self.next(body.into_iter().map(|body| Step::Below(body, Seen { in_script: true, ..Seen::default() })));
        true
    }

    /// `exports.listClubs = async () => { … }`, `League.Club = function () { … }`, `Club.prototype.kick = function () { … }`.
    fn assigned(&mut self, assignment: Node<'t>, exported: Option<CommonJsExport<'t>>) -> bool {
        let (k, f) = (kinds(), fields());
        let left = assignment.child_of(f.left, k.member_expression).map(|left| without_space(left.text())).unwrap_or_default();
        let right = assignment.child(f.right);
        if let Some((export, function)) = exported.and_then(|export| exported_function(self.index, export.value).map(|function| (export, function))) {
            let is_value = function == export.value;
            // A function that is the module has its own name, and `default` where it has none.
            let own_name = || function.text_of(f.name).filter(|_| is_value).map(Text::from);
            let name = export.name.or_else(own_name).unwrap_or("default".into());
            if !name.is_empty() && !(name == "default" && has(self.functions, "default")) {
                self.hold(name, function, true);
                // A wrapper has other arguments too, which the walk reads.
                return is_value && self.block_of(function);
            }
        }
        let Some(right) = right.filter(|right| is_function_expression(*right)) else { return false };
        if js_regex!(r"^(?:module\.)?exports\b|^this\.").test(&*left) || !js_regex!(r"^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$").test(&*left) {
            return false;
        }
        let parts: Vec<&str> = left.split('.').collect();
        let name = match parts.iter().rposition(|part| *part == "prototype") {
            Some(at) if at > 0 => format!("{}.{}", parts[at - 1], parts[at + 1..].join(".")),
            _ => parts[parts.len() - 1].to_string(),
        };
        if name.ends_with('.') {
            return false;
        }
        self.hold(name, right, false);
        self.block_of(right)
    }

    /// Reads the block of a function that is held here, and says whether it has one.
    fn block_of(&mut self, function: Node<'t>) -> bool {
        let parts = block_and_parameters(function);
        self.below(parts.into_iter().flatten());
        parts.is_some()
    }

    /// `const leftMenu = menuController(leftStore)`, exported: the module exports what the function returns, so each function of
    /// that object is one of its own.
    fn result_of_factory(&mut self, function: Node<'t>, seen: Seen) {
        let Some(name) = function.text_of(fields().name).filter(|name| seen.in_module && self.index.exported_factories().contains(name)) else {
            return;
        };
        let is_split = |held: &Function| held.name.strip_prefix(name).is_some_and(|rest| rest.starts_with('.'));
        if !self.functions.iter().any(is_split) {
            self.members(Some(name), function_object_returned(function, 1, true), false);
        }
    }

    fn declared(&mut self, declaration: Node<'t>, declarator: Node<'t>, seen: Seen) {
        let (k, f) = (kinds(), fields());
        let name = declarator.text_of(f.name).filter(|name| !name.is_empty());
        let Some(value) = declarator.child(f.value) else { return };
        if seen.in_module && value.is_one_of(&[k.call_expression, k.new_expression]) {
            self.made_by_call(declarator, name.filter(|name| is_name(name)), value, seen);
        }
        if let Some(name) = name {
            self.named(declaration, declarator, name, value, seen);
        }
        self.below([Some(value)]);
    }

    /// `const useClubs = createStore({ actions: () => ({ get() { … } }) })`: a screen calls it for the store, whose members are
    /// those actions.
    fn made_by_call(&mut self, declarator: Node<'t>, name: Option<&'t str>, value: Node<'t>, seen: Seen) {
        let before = self.functions.len();
        extract_store_call_actions(self.index, value, self.functions);
        let action = |function: &Function<'t>| {
            let local = function.name.clone();
            let key = local.get("actions.".len()..).unwrap_or_default().to_string();
            Returned { key: key.into(), local: Some(local), kind: "function", from: None }
        };
        let actions: Vec<Returned> = self.functions[before..].iter().map(action).collect();
        if let Some(name) = name.filter(|_| !actions.is_empty()) {
            let store = Function { name: name.into(), is_exported: seen.is_exported, ..standing(self.index, declarator) };
            self.functions.push(Function { returned_members: Some(actions), ..store });
        }
        extract_call_argument_members(self.index, value, name, self.functions);
    }

    fn named(&mut self, declaration: Node<'t>, declarator: Node<'t>, name: &'t str, value: Node<'t>, seen: Seen) {
        let (k, index) = (kinds(), self.index);
        // `const actions = { async refresh() { … } }` in a function that hands it back.
        if !seen.in_module && is_name(name) && value.is(k.object) && handed_back(index, declarator, name) {
            extract_object_members(index, Some(name), value, self.functions, false, 1, true);
        }
        if let Some(store) = (seen.in_module && self.has_stores).then_some(declarator).and_then(|node| pinia_store_of(index, node)) {
            self.functions.push(pinia_store_function(index, &store, declarator, seen.is_exported));
            return;
        }
        if value.is_one_of(&[k.arrow_function, k.function_expression, k.generator_function]) {
            let held = parse_js_arrow_or_expr(index, name.into(), value, seen.is_exported, None);
            self.functions.push(Function { block_scope: block_scope_of(declaration), ..held });
            if seen.in_module {
                self.members(Some(name), self.object_of_factory(name, value, seen), false);
            }
            return;
        }
        let handler = || if seen.in_module { handler_of(index, value, seen.is_exported) } else { nested_handler_of(index, value, Some(name)) };
        if let Some(wrapped) = wrapped_function(index, value).or_else(handler) {
            // `const save = useCallback(async () => { … }, [club])`
            self.hold(name, wrapped, seen.is_exported);
            return;
        }
        if let Some(callee) = wrapped_callee_name(index, value).filter(|callee| !callee.is_empty() && is_name(name)) {
            // `const onSearch = useDebounceFn(search, 300)`
            let mut call = Call { name: callee.clone(), line: index.line(value), ..Call::default() };
            declared_field(index, &mut call, value, &callee);
            let runs = Function { name: name.into(), is_exported: seen.is_exported, ..standing(index, declarator) };
            self.functions.push(Function { calls: vec![call].into(), ..runs });
            return;
        }
        if !seen.in_module || declarator.child_of(fields().name, k.identifier).is_none() {
            return;
        }
        if let Some(object) = unwrap_value(Some(value)).filter(|object| object.is(k.object)) {
            // `const Clubs = { get: (id) => requests.get(…) }`
            self.members(Some(name), Some(object), seen.is_exported);
        } else if name == "actions" && value.is(k.call_expression) {
            // `const actions = defineActions({ async load() { … } })`
            let arguments = value.child(fields().arguments).into_iter().flat_map(Node::named_children);
            for object in arguments.filter(|argument| argument.is(k.object)) {
                self.members(Some(name), Some(object), seen.is_exported);
            }
        }
    }

    /// The object of functions that a function of the module makes, where someone calls those by themselves.
    fn object_of_factory(&self, name: &str, value: Node<'t>, seen: Seen) -> Option<Node<'t>> {
        let index = self.index;
        let built = self.has_components.then_some(value).and_then(factory_object);
        let members = || {
            if index.exported_factories().contains(name) {
                function_object_returned(value, 1, true)
            } else {
                seen.is_exported.then_some(value).and_then(|value| function_object_returned(value, 2, false))
            }
        };
        // `mapDispatchToProps = (dispatch) => ({ onSave: … })`
        let mapped = || index.dispatch_mappers().contains(name).then_some(value).and_then(factory_object);
        built.or_else(members).or_else(mapped)
    }
}

/// A function of which nothing is known but where it stands.
pub fn standing<'t>(index: &Index<'t>, node: Node<'t>) -> Function<'t> {
    Function {
        line: index.line(node),
        end_line: index.end_line(node),
        column: Some(index.column(node)),
        end_column: Some(index.end_column(node)),
        ..Function::default()
    }
}

/// The type that a function returns: as it is written, or as the comment above it says it.
pub fn return_type_of<'t>(function: Node<'t>, doc: Option<&'t str>) -> Option<Text<'t>> {
    type_behind(function.child(fields().return_type)).map(Text::from).or_else(|| js_doc_return_type(doc?))
}

/// A function that has a name: `function kick() { … }`, and a method of an object.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.parseJsFunction@ae5770de33bc
pub fn parse_js_function<'t>(index: &Index<'t>, node: Node<'t>, is_exported: bool) -> Function<'t> {
    let name = node.text_of(fields().name).unwrap_or("anonymous");
    let doc = jsdoc_of(index, Some(node));
    let function = Function {
        name: name.into(),
        is_exported,
        decorators: extract_decorators(index, node),
        iife_local: iife_local(index, node, name),
        local_to: anonymous_holder(index, node, name),
        accessor: accessor_of(node),
        ..standing(index, node)
    };
    let params = extract_js_params(index, node.child(fields().parameters), doc);
    read_whole(index, function, node, node.child(fields().body), params, doc, None)
}

/// A function without a name of its own, by the name that holds it. What `skip` names is a function of its own, and nothing of it
/// counts here.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.parseJsArrowOrExpr@4ce7f3278d82
pub fn parse_js_arrow_or_expr<'t>(index: &Index<'t>, name: Text<'t>, node: Node<'t>, is_exported: bool, skip: Skip<'_, 't>) -> Function<'t> {
    let (k, f) = (kinds(), fields());
    let is_cast = node.is_one_of(&[k.as_expression, k.satisfies_expression, k.type_assertion]);
    let node = node.child_at(0).filter(|inner| is_cast && is_function_expression(*inner)).unwrap_or(node);
    let holder = node.parent();
    let declaration = holder.and_then(Node::parent);
    let declarator = holder.filter(|holder| holder.is(k.variable_declarator));
    let doc = jsdoc_of(index, if declarator.is_some() { declaration } else { holder.filter(|holder| holder.is(k.pair)) });
    let named = declarator.filter(|declarator| declarator.text_of(f.name) == Some(&*name));
    let function = Function {
        is_exported,
        decorators: declaration.map(|declaration| extract_decorators(index, declaration)).unwrap_or_default(),
        iife_local: named.is_some_and(|declarator| iife_local(index, declarator, &name)),
        local_to: named.and_then(|declarator| anonymous_holder(index, declarator, &name)),
        name,
        ..standing(index, node)
    };
    // `club => …` has one name, and no list.
    let params = extract_js_params(index, node.child(f.parameters).or_else(|| node.child(f.parameter)), doc);
    read_whole(index, function, node, node.child(f.body).or(Some(node)), params, doc, skip)
}

/// Puts into a function what its parameters and its body say.
fn read_whole<'t>(
    index: &Index<'t>,
    mut function: Function<'t>,
    node: Node<'t>,
    body: Option<Node<'t>>,
    params: Vec<Param<'t>>,
    doc: Option<&'t str>,
    skip: Skip<'_, 't>,
) -> Function<'t> {
    function.return_type = return_type_of(node, doc);
    function.is_async = node.text().starts_with("async ");
    function.type_parameter_names = function_type_names(index, node);

    let names = param_name_set(&params);
    let mut found = UrlTemplateFound::default();
    let templates = extract_url_templates(index, body, &names, Some(&mut found));
    let record = url_template_record(templates, found);
    function.url_template = record.url_template;
    function.url_template_alternatives = record.url_template_alternatives;
    function.url_template_base = record.url_template_base;
    function.request_descriptor = record.request_descriptor;
    function.returns_entry_of = record.returns_entry_of;
    function.request_access = request_access_of(&params, body);
    function.responses = responses_of(index, &params, body);

    let read = finish_body(index, extract_calls(index, body, skip), body, &names, &params, skip);
    function.derived_locals = composable_locals(index, node, read.returned_members.as_deref());
    function.reactive_getter = if skip.is_none() { composable_getter_of(index, body) } else { None };
    let effects = member_effects_of(index, body, &params, &typed_local_names(&read.local_types), false, skip);
    put_effects(&mut function, effects, doc);
    function.calls = read.calls;
    function.local_types = read.local_types;
    function.value_flow = read.value_flow;
    function.returned_spreads = read.returned_spreads;
    function.returned_members = read.returned_members;
    function.returned_listed = read.returned_listed;
    if function.return_type.as_deref().is_none_or(str::is_empty) {
        function.returned_from = read.returned_from;
    }
    function.params = params;
    function
}

/// Puts into a function what it does to fields and what it throws, with what the comment above it says that it throws.
pub fn put_effects<'t>(function: &mut Function<'t>, effects: Option<Effects<'t>>, doc: Option<&'t str>) {
    let throws = effects.as_ref().is_some_and(|effects| !effects.throws.is_empty());
    let Some(effects) = with_js_doc_throws(effects, doc, function.line) else { return };
    if !throws && !effects.throws.is_empty() {
        function.order.push(("throws", "fieldReads"));
    }
    (function.field_writes, function.throws, function.field_reads) = (effects.field_writes, effects.throws, effects.field_reads);
}

/// The functions of an object, each by its key behind `prefix` (`Clubs.get`), and those of the objects in it (`api.clubs.get`).
/// Without a prefix the key is the name. What only names something from elsewhere adds nothing.
///
/// With `this_is_object` a function hands the object back, so `this.kick()` in one of its methods is the method beside it.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.extractObjectMembers@9f4073510d81
pub fn extract_object_members<'t>(
    index: &Index<'t>,
    prefix: Option<&str>,
    object: Node<'t>,
    functions: &mut Vec<Function<'t>>,
    is_exported: bool,
    depth: u32,
    this_is_object: bool,
) {
    let (k, f) = (kinds(), fields());
    let written = prefix.filter(|prefix| !prefix.is_empty());
    let named = |key: &str| written.map_or_else(|| key.to_string(), |prefix| [prefix, ".", key].concat());
    let key_of = |member: Node<'t>| member.child(if member.is(k.pair) { f.key } else { f.name });
    let siblings: Option<LookupSet<Text>> = written.filter(|_| this_is_object).map(|_| {
        let keys = object.named_children().filter_map(|member| object_key_name(key_of(member)));
        keys.filter(|key| !key.is_empty()).collect()
    });
    let own_this = |function: &mut Function<'t>| {
        let Some(siblings) = &siblings else { return };
        for call in function.calls.all_mut() {
            let member = js_regex!(r"^this\.([A-Za-z_$][\w$]*)$").first_group(&*call.name);
            if let Some(name) = member.filter(|member| siblings.contains(*member)).map(named) {
                call.name = name.into();
            }
        }
    };
    let is_actions = prefix.is_some_and(|prefix| js_regex!(r"(?:^|\.)(?:actions|mutations)$").test(prefix));
    let key_name = |key: Option<Node<'t>>| {
        let name = if is_actions { action_key_name(key) } else { object_key_name(key) };
        name.filter(|name| !name.is_empty())
    };
    for member in object.named_children().filter(|member| member.is_one_of(&[k.pair, k.method_definition])) {
        let Some(key) = key_name(key_of(member)) else { continue };
        let name = named(&key);
        if member.is(k.method_definition) {
            let mut function = parse_js_function(index, member, is_exported);
            function.name = name.into();
            own_this(&mut function);
            functions.push(function);
            continue;
        }
        let Some(value) = unwrap_value(member.child(f.value)) else { continue };
        if is_function_expression(value) {
            let mut function = parse_js_arrow_or_expr(index, name.into(), value, is_exported, None);
            if value.is(k.function_expression) {
                own_this(&mut function);
            }
            functions.push(function);
        } else if value.is(k.object) && depth < MAX_NAMESPACE_DEPTH {
            extract_object_members(index, Some(&name), value, functions, is_exported, depth + 1, false);
        } else if key == "actions" && depth < MAX_NAMESPACE_DEPTH {
            // `actions: Object.assign({}, baseActions, { save() { … } })`
            for object in object_assign_args(index, Some(value)).into_iter().filter(|argument| argument.is(k.object)) {
                extract_object_members(index, Some(&name), object, functions, is_exported, depth + 1, false);
            }
        }
    }
}

/// The parameters of a function with their types: as they are written, or as the comment above the function says them (`doc`).
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.extractJsParams@3d8815f5b2c0
pub fn extract_js_params<'t>(index: &Index<'t>, params: Option<Node<'t>>, doc: Option<&'t str>) -> Vec<Param<'t>> {
    let k = kinds();
    let Some(params) = params else { return Vec::new() };
    let stated = doc.filter(|doc| !doc.is_empty()).map(js_doc_param_types).unwrap_or_default();
    if params.is(k.identifier) {
        return vec![Param { name: params.text().into(), of: stated.get(params.text()).cloned(), ..Param::default() }];
    }
    let written = params.children().filter(|child| {
        child.is_one_of(&[k.required_parameter, k.optional_parameter, k.identifier, k.rest_pattern, k.assignment_pattern, k.object_pattern, k.array_pattern])
    });
    written.map(|child| one_param(index, child, |name| stated.get(name).cloned())).collect()
}

fn one_param<'t>(index: &Index<'t>, node: Node<'t>, stated: impl Fn(&str) -> Option<Text<'t>>) -> Param<'t> {
    let (k, f) = (kinds(), fields());
    let is_assignment = node.is(k.assignment_pattern);
    let left = node.text_of(f.left).filter(|_| is_assignment);
    let name = left.or_else(|| node.text_of(f.pattern)).or_else(|| node.text_of(f.name)).unwrap_or(node.text());
    let value = node.child(if is_assignment { f.right } else { f.value });
    let mut of = match node.child(f.type_name) {
        Some(annotation) => type_parameter_bound(index, node, type_behind(Some(annotation))),
        None => stated(name),
    };
    let is_decorated = node.is_one_of(&[k.required_parameter, k.optional_parameter]) && node.child_at(0).is_some_and(|first| first.is(k.decorator));
    let injection = if is_decorated { injection_of(index, node, of.as_deref()) } else { Injection::default() };
    if of.as_deref().is_none_or(str::is_empty) {
        of = injection.of.filter(|of| !of.is_empty()).or(of);
    }
    Param {
        name: name.into(),
        of,
        default_value: value.map(|value| value.text().into()),
        variadic: node.is(k.rest_pattern) || name.starts_with("..."),
        optional: node.is(k.optional_parameter) && value.is_none(),
        default_callback: value.map(callback_target).filter(|target| !target.is_empty()),
        qualifier: injection.qualifier.filter(|qualifier| !qualifier.is_empty()),
    }
}

/// The classes that stand below a node, and those of its exports.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.extractJsClasses@47629965b4af
pub fn extract_js_classes<'t>(index: &Index<'t>, node: Node<'t>, classes: &mut Vec<Class<'t>>) {
    for child in node.children() {
        if child.is(kinds().export_statement) {
            child.children().for_each(|inner| collect_js_class_like(index, inner, classes, true));
        } else {
            collect_js_class_like(index, child, classes, false);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    /// The names of the functions of a text, with a `+` behind those that it exports.
    fn names(text: &str) -> String {
        with_tree(text, |index| {
            let of = |function: &Function| format!("{}{}", function.name, if function.is_exported { "+" } else { "" });
            extract_functions(index).iter().map(of).collect::<Vec<_>>().join(" ")
        })
    }

    #[test]
    fn functions_are_found_by_the_names_that_hold_them() {
        assert_eq!(names("function kick() { const pass = () => 1; function save() {} } export async function* shoot() {}"), "kick pass save shoot+");
        assert_eq!(names("export const kick = () => 1, pass = function () {}; let goal = 3; run(() => 1);"), "kick+ pass+");
        assert_eq!(names("export default function () {}"), "default+");
        assert_eq!(names("export default () => 1;"), "default+");
        assert_eq!(names("class Club { sign() { const pay = () => 1; } }"), "");
        assert_eq!(names("if (ready) { const kick = () => 1; }"), "kick");
    }

    #[test]
    fn what_a_module_of_node_exports_is_a_function() {
        assert_eq!(names("exports.listClubs = async () => 1; module.exports.sign = function () {};"), "listClubs+ sign+");
        assert_eq!(names("module.exports = function transfer() { const pay = () => 1; };"), "transfer+ pay");
    }

    #[test]
    fn a_script_in_a_function_is_read_like_a_file() {
        let text = "(function () { League.Club = function () { const pay = () => 1; }; League.Club.prototype = { }; exports.kick = 1; })();";
        assert_eq!(names(text), "Club pay");
        assert_eq!(names("(() => { a.b.pass = () => 1; this.kick = () => 1; exports.save = () => 1; })();"), "pass");
    }

    #[test]
    fn classes_are_found_where_they_stand() {
        with_tree("export class Club {} abstract class Team {} export default class Cup {} function f() { class Inner {} }", |index| {
            let classes = extract_classes(index);
            let found: Vec<_> = classes.iter().map(|class| (&*class.name, class.is_exported)).collect();
            assert_eq!(found, [("Club", true), ("Team", false), ("Cup", true), ("Inner", false)]);
        });
    }

    #[test]
    fn a_text_of_many_blocks_in_one_another_is_read() {
        let deep = 4000;
        let text = ["{ ".repeat(deep), "const kick = () => 1;".into(), " }".repeat(deep)].concat();
        assert_eq!(names(&text), "kick");
    }

    #[test]
    fn members_of_an_object_of_the_module_are_functions() {
        assert_eq!(names("export const Clubs = { get: () => 1, sign() {}, 'old-one': function () {}, size: 3, all };"), "Clubs.get+ Clubs.sign+");
        assert_eq!(names("const api = { a: { b: { c: { get: () => 1, d: { get: () => 1 } } } } };"), "api.a.b.c.get");
        assert_eq!(names("export default { kick() {}, pass: () => 1 };"), "kick+ pass+");
        assert_eq!(names("const actions = defineActions({ load() {} });"), "actions.load");
        assert_eq!(names("function useClub() { const own = { save() {} }; use(own); }"), "useClub");
    }

    #[test]
    fn parameters_have_the_types_that_are_written_or_said() {
        let text = "/** @param {Club} home the first\n * @returns {Goal}\n * @throws {OffsideError}\n */
            function play(home, away: Club, at = 3, referee?: Person, ...others: Player[]) {}";
        with_tree(text, |index| {
            let functions = extract_functions(index);
            let play = &functions[0];
            let params: Vec<_> = play.params.iter().map(|param| (&*param.name, param.of.as_deref(), param.variadic, param.optional)).collect();
            assert_eq!(
                params,
                [
                    ("home", Some("Club"), false, false),
                    ("away", Some("Club"), false, false),
                    ("at", None, false, false),
                    ("referee", Some("Person"), false, true),
                    ("...others", Some("Player[]"), true, false),
                ]
            );
            assert_eq!(play.params[2].default_value.as_deref(), Some("3"));
            assert_eq!(play.return_type.as_deref(), Some("Goal"));
            assert_eq!(play.throws.len(), 1);
            // It is said by the comment alone, so its key comes behind the one of the fields.
            assert_eq!(play.order, [("throws", "fieldReads")]);
        });
        with_tree("const kick = club => club;", |index| assert_eq!(extract_functions(index)[0].params[0].name, "club"));
    }
}
