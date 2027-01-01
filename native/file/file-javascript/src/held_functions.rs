//! Functions that a name or a member holds.
//!
//! A function that is written where it is handed on runs later, and what runs it is joined to the function itself and not to
//! the one around it. So it has a name of its own, made of what holds it and of its line:
//!
//! - `<ClubDialog@saved@12>`: the callback of what a dialog gives, `dialog.saved.subscribe(() => …)`;
//! - `<ConfirmBox:onConfirm@14>`: an option of a component that the script opens, `open(ConfirmBox, { onConfirm: () => … })`;
//! - `<toast.action@17>`: a member that a function assigns, or a block that runs while the script loads;
//! - `<items[].run@3>`: a member of an object in a list that is declared, `const items = [{ run: () => … }]`;
//! - `<Closer:handleClose@9>`: an arrow function under a property of a component whose name says no event;
//! - `<useFixtures:arg0@34>`: one that a hook is handed and that only calls a property of the component.

use std::cell::OnceCell;

use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupSet;
use model::is_space;

use crate::angularjs::angular_member_name;
use crate::arg_origins::{first_argument, parts_of};
use crate::component_subscriptions::subscription_of;
use crate::iife_locals::invoked_in_place;
use crate::index::Index;
use crate::library_callbacks::library_callback_name;
use crate::node_utils::{is_name, key_text};
use crate::reactive_cells::reactive_callback_name;
use crate::records::Text;
use crate::shared::node_helpers::unquoted;
use crate::syntax::{fields, kinds, Steps};
use crate::value_flow::import_clauses;
use crate::wrapped_functions::is_function_expression;

mod more {
    file_tree::kinds! {
        crate::family();
        kinds: do_statement, else_clause, finally_clause, jsx_attribute, jsx_element, jsx_self_closing_element, switch_statement, try_statement, while_statement;
        fields: ;
    }
}

pub struct HeldFunction<'t> {
    pub name: Text<'t>,
    pub node: Node<'t>,
}

/// The name of a function that is held, or nothing where it is none.
///
// port: src/extractors/plugins/javascript/held-functions.ts#heldFunction@33b969bd90c5
// port: src/extractors/plugins/javascript/held-functions.ts#FUNCTION_VALUES@6b16a5960e96
pub fn held_function<'t>(index: &Index<'t>, node: Node<'t>) -> Option<Text<'t>> {
    if !is_function_expression(node) {
        return None;
    }
    let held = index.held_functions();
    let place = held.binary_search_by_key(&node.index(), |function| function.node.index()).ok()?;
    Some(held[place].name.clone())
}

/// Whether a held function is assigned in a block that runs while the script loads. The block may not run, so that a call of the
/// member may be one of what it held before.
///
// port: src/extractors/plugins/javascript/held-functions.ts#mayBeAssigned@186857332bfa
pub fn may_be_assigned<'t>(index: &Index<'t>, function: Node<'t>) -> bool {
    function.parent().is_some_and(|around| around.is(kinds().assignment_expression) && in_load_time_block(index, around))
}

/// The held functions of a file, in the order of the text. Two on one line under one key are told apart by a number.
///
// port: src/extractors/plugins/javascript/held-functions.ts#heldFunctionNodes@568887d862b6
// port: src/extractors/plugins/javascript/held-functions.ts#heldFunctionsOf@40defd92cf1d
pub fn held_function_nodes<'t>(index: &Index<'t>) -> Vec<HeldFunction<'t>> {
    let mut held = Vec::new();
    let mut taken: LookupSet<Text> = LookupSet::new();
    let imported = OnceCell::new();
    for node in index.of_kinds(&[kinds().arrow_function, kinds().function_expression]) {
        let Some(mut name) = held_name(index, node, &|name| imported.get_or_init(|| imported_names(index)).contains(name)) else { continue };
        if taken.contains(&name) {
            // `/(?:#\d+)?>$/`
            let Some(stem) = name.strip_suffix('>') else { continue };
            let stem = stem
                .rsplit_once('#')
                .filter(|(_, number)| !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit()))
                .map_or(stem, |(stem, _)| stem);
            let free = (2..).map(|number| Text::from(format!("{stem}#{number}>"))).find(|name| !taken.contains(name));
            name = free.expect("there is always one more number");
        }
        taken.insert(name.clone());
        held.push(HeldFunction { name, node });
    }
    held
}

// port: src/extractors/plugins/javascript/held-functions.ts#heldName@25740d794bdf
fn held_name<'t>(index: &Index<'t>, function: Node<'t>, is_imported: &dyn Fn(&str) -> bool) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let around = function.parent()?;
    let line = index.line(function);
    if around.is_one_of(&[k.assignment_expression, k.pair]) {
        if let Some(member) = angular_member_name(index, function).filter(|name| !name.is_empty()) {
            return Some(member);
        }
    }
    let is_argument = around.is(k.arguments);
    if is_argument {
        if let Some(reactive) = reactive_callback_name(index, function).filter(|name| !name.is_empty()) {
            return Some(reactive);
        }
    }
    // `dialog.saved.subscribe(() => …)`, and `subscribe({ next: () => … })`.
    let handed = if is_argument { Some(function) } else { around.parent().filter(|_| around.is(k.pair) && around.text_of(f.key) == Some("next")) };
    let call = handed.and_then(Node::parent).and_then(Node::parent).filter(|call| call.is(k.call_expression) && first_argument(*call) == handed);
    if let Some(subscribed) = call.and_then(|call| subscription_of(index, call)) {
        let component = subscribed.component.strip_prefix("this.").unwrap_or(&subscribed.component);
        return Some(format!("<{component}@{}@{line}>", subscribed.event).into());
    }
    if is_argument {
        return hook_prop_callback(function, around, line);
    }
    if around.is(k.jsx_expression) {
        return jsx_prop_function(index, function, around, line);
    }
    if around.is(k.pair) {
        return library_callback_name(index, function).or_else(|| pair_name(index, around, line, is_imported));
    }
    if around.is(k.assignment_expression) && around.child(f.right) == Some(function) {
        return assigned_name(index, around, line);
    }
    None
}

/// The name of a function that is assigned to a member: `toast.action = () => …`. At the level of the file it is a function of
/// that name already, unless a block stands around it.
fn assigned_name<'t>(index: &Index<'t>, assignment: Node<'t>, line: u32) -> Option<Text<'t>> {
    let path: String = assignment.child_of(fields().left, kinds().member_expression)?.text().split(is_space).collect();
    let starts = |heads: &[&str]| heads.iter().any(|head| path.starts_with(head));
    if !path.contains('.') || !path.split('.').all(is_name) || starts(&["this.", "module.", "exports."]) {
        return None;
    }
    let is_held =
        in_load_time_block(index, assignment) || (!starts(&["window.", "globalThis."]) && !path.contains(".prototype.") && inside_function(assignment));
    is_held.then(|| format!("<{path}@{line}>").into())
}

/// The name of an arrow function that a hook is handed and that only calls what a property of the component holds:
/// `useFixtures((round) => props.fetcher(round))`. The hook runs it, and who renders the component gives the property.
///
// port: src/extractors/plugins/javascript/held-functions.ts#hookPropCallback@b8b3f310add8
fn hook_prop_callback<'t>(function: Node<'t>, arguments: Node<'t>, line: u32) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let hook = arguments.parent().filter(|call| call.is(k.call_expression))?.child_of(f.function, k.identifier)?.text();
    if !js_regex!(r"^use[A-Z][\w$]*$").test(hook) {
        return None;
    }
    let mut body = function.child(f.body)?;
    if body.is(k.statement_block) && body.named_child_count() == 1 {
        body = body.named_child(0).filter(|only| only.is_one_of(&[k.expression_statement, k.return_statement]))?.named_child(0)?;
    }
    if body.is(k.await_expression) {
        body = body.named_child(0)?;
    }
    let called = body.child(f.function).filter(|_| body.is(k.call_expression))?.text();
    if !called.strip_prefix("props.").is_some_and(is_name) {
        return None;
    }
    let place = parts_of(arguments).position(|argument| argument == function)?;
    Some(format!("<{hook}:arg{place}@{line}>").into())
}

/// The tag and the name of a property of a component of the project, where the name says no event.
fn plain_prop<'t>(index: &Index<'t>, expression: Node<'t>) -> Option<(&'t str, &'t str)> {
    let attribute = expression.parent().filter(|around| around.is(more::kinds().jsx_attribute))?;
    let name = attribute.named_child(0).filter(|name| name.is(kinds().property_identifier))?.text();
    let tag = attribute.parent()?.text_of(fields().name)?;
    let is_plain = !js_regex!(r"^on[A-Z]").test(name) && js_regex!(r"^[A-Z][\w$]*$").test(tag) && project_component(index, tag);
    is_plain.then_some((tag, name))
}

/// The name of an arrow function under a property of a component of the project: `<Closer handleClose={() => setOpen(false)} />`.
/// One that calls a function of the file hands that one on, and has no name of its own.
///
// port: src/extractors/plugins/javascript/held-functions.ts#jsxPropFunction@fccfbc2c62c4
fn jsx_prop_function<'t>(index: &Index<'t>, function: Node<'t>, expression: Node<'t>, line: u32) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let (tag, name) = plain_prop(index, expression).filter(|_| expression.named_child(0) == Some(function))?;
    let callee = function.child(f.body).and_then(|body| index.below(body, k.call_expression).next()).and_then(|call| call.child(f.function));
    let handed = callee.and_then(|callee| {
        let member = callee.text().strip_prefix("this.").filter(|member| callee.is(k.member_expression) && is_name(member));
        if callee.is(k.identifier) {
            Some(callee.text())
        } else {
            member
        }
    });
    (!handed.is_some_and(|handed| index.callable_names().contains(handed))).then(|| format!("<{tag}:{name}@{line}>").into())
}

/// `Closer:actions` for a list that is written under such a property.
///
// port: src/extractors/plugins/javascript/held-functions.ts#jsxArrayHolder@20844f8df308
fn jsx_array_holder<'t>(index: &Index<'t>, expression: Node<'t>) -> Option<Text<'t>> {
    plain_prop(index, expression).map(|(tag, name)| [tag, ":", name].concat().into())
}

/// Whether the file declares a component, or loads it from a path of the project.
///
// port: src/extractors/plugins/javascript/held-functions.ts#projectComponent@aa0e2bca5820
fn project_component(index: &Index, tag: &str) -> bool {
    let (k, f) = (kinds(), fields());
    for (statement, clause) in import_clauses(index) {
        if index.below(clause, k.identifier).any(|name| name.text() == tag) {
            return js_regex!(r"^(?:\.{1,2}\/|@\/|~\/|#)").test(statement.text_of(f.source).map_or("", unquoted));
        }
    }
    index.callable_names().contains(tag) || index.of(k.class_declaration).any(|class| class.text_of(f.name) == Some(tag))
}

/// The functions and the methods that a file declares by a name, and the variables and the fields that hold one.
///
// port: src/extractors/plugins/javascript/held-functions.ts#declaredFunctionNames@d826b23e6e02
pub fn callable_names<'t>(index: &Index<'t>) -> LookupSet<&'t str> {
    let (k, f) = (kinds(), fields());
    let mut names = LookupSet::new();
    for declared in index.of_kinds(&[k.function_declaration, k.generator_function_declaration, k.method_definition]) {
        if let Some(name) = declared.text_of(f.name) {
            names.insert(name);
        }
    }
    for holder in index.of_kinds(&[k.variable_declarator, k.public_field_definition, k.field_definition]) {
        if let Some(name) = field_name(holder).filter(|_| holder.child(f.value).is_some_and(is_function_expression)) {
            names.insert(name.text());
        }
    }
    names
}

/// The name of a variable or of a field, which the grammars have under two words.
fn field_name(holder: Node<'_>) -> Option<Node<'_>> {
    holder.child(fields().name).or_else(|| holder.child(fields().property))
}

/// Keys of the objects of a list that hold no callback, but a module that is loaded late or a route below another.
///
// port: src/extractors/plugins/javascript/held-functions.ts#NOT_CALLBACK_KEYS@022ae507ad22
// port: src/extractors/plugins/javascript/member-values.ts#NOT_CALLBACK_KEYS@022ae507ad22
pub fn holds_no_callback(key: &str) -> bool {
    let is_module = matches!(key, "component" | "components" | "loader" | "lazy" | "loadChildren" | "loadComponent" | "children");
    is_module || matches!(key, "redirect" | "redirectTo" | "resolve" | "canActivate" | "canDeactivate" | "beforeEnter")
}

/// The name of an option of a component that the script opens, or of a member of an object in a list that is declared.
///
// port: src/extractors/plugins/javascript/held-functions.ts#pairName@1a74713db31c
// port: src/extractors/plugins/javascript/held-functions.ts#PROPS_KEYS@97c18def3d07
fn pair_name<'t>(index: &Index<'t>, pair: Node<'t>, line: u32, is_imported: &dyn Fn(&str) -> bool) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let key = key_text(index, pair.child(f.key)).filter(|key| !key.is_empty())?;
    let object = pair.parent().filter(|around| around.is(k.object))?;
    if js_regex!(r"^on[A-Z]\w*$").test(&*key) {
        let is_props = |outer: &Node<'t>| matches!(key_text(index, outer.child(f.key)).as_deref(), Some("props" | "componentProps" | "propsData" | "attrs"));
        let outer = object.parent().filter(|outer| outer.is(k.pair) && is_props(outer)).and_then(Node::parent).filter(|outer| outer.is(k.object));
        let options = outer.unwrap_or(object);
        let arguments = options.parent().filter(|around| around.is(k.arguments));
        let mut arguments = arguments.into_iter().flat_map(parts_of);
        if let (Some(opened), Some(second)) = (arguments.next(), arguments.next()) {
            let name = opened.text();
            if second == options && opened.is(k.identifier) && name.starts_with(|first: char| first.is_ascii_uppercase()) && is_imported(name) {
                return Some(format!("<{name}:{key}@{line}>").into());
            }
        }
    }
    let list = object.parent().filter(|around| around.is(k.array) && !holds_no_callback(&key))?;
    let holder = array_holder(index, list).filter(|holder| !holder.is_empty())?;
    // What gives markup under a property is no handler.
    let gives_markup =
        |value: Node<'t>| [more::kinds().jsx_element, more::kinds().jsx_self_closing_element].iter().any(|kind| index.below(value, *kind).len() > 0);
    if holder.contains(':') && pair.child(f.value).is_some_and(gives_markup) {
        return None;
    }
    Some(format!("<{holder}[].{key}@{line}>").into())
}

/// The name that holds a list that is declared: `const items = […]`, a field, `items: […]`, `computed(() => […])`, and
/// `items() { return […]; }`.
///
// port: src/extractors/plugins/javascript/held-functions.ts#arrayHolder@cc01e8baf470
// port: src/extractors/plugins/javascript/held-functions.ts#ARRAY_WRAPPERS@42cd0aaf9336
fn array_holder<'t>(index: &Index<'t>, array: Node<'t>) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let mut held = array;
    for hop in 0..6 {
        let around = held.parent()?;
        let is_value = around.child(f.value) == Some(held);
        if is_value && around.is(k.variable_declarator) {
            return around.child(f.name).and_then(identifier_text);
        }
        if is_value && around.is_one_of(&[k.public_field_definition, k.field_definition]) {
            return field_name(around).and_then(identifier_text);
        }
        if is_value && around.is(k.pair) {
            return key_text(index, around.child(f.key));
        }
        if around.is(k.jsx_expression) && hop == 0 {
            return jsx_array_holder(index, around);
        }
        if around.is_one_of(&[k.parenthesized_expression, k.as_expression, k.satisfies_expression]) {
            held = around;
        } else if around.is(k.arguments) {
            held = around.parent().filter(|call| call.is(k.call_expression))?;
            let wrapper = held.child_of(f.function, k.identifier)?;
            if !js_regex!(r"^(?:ref|shallowRef|reactive|shallowReactive|readonly|computed|signal|useState|useMemo|useRef)$").test(wrapper.text()) {
                return None;
            }
        } else if around.is(k.arrow_function) && around.child(f.body) == Some(held) {
            held = around;
        } else if around.is(k.return_statement) {
            let function = around.parent().filter(|block| block.is(k.statement_block))?.parent()?;
            if function.is(k.method_definition) {
                return key_text(index, function.child(f.name));
            }
            held = Some(function).filter(|function| is_function_expression(*function))?;
        } else {
            return None;
        }
    }
    None
}

// port: src/extractors/plugins/javascript/held-functions.ts#identifierText@f80fd6032b63
fn identifier_text(node: Node<'_>) -> Option<Text<'_>> {
    node.is_one_of(&[kinds().identifier, kinds().property_identifier]).then(|| node.text().into())
}

/// Whether a node stands in the body of a function, and not at the level of the script or in a function that is called where it
/// stands around it.
///
// port: src/extractors/plugins/javascript/held-functions.ts#insideFunction@cd3dd15235ab
fn inside_function(node: Node) -> bool {
    let k = kinds();
    let is_declared = |around: &Node| around.is_one_of(&[k.method_definition, k.function_declaration, k.generator_function_declaration]);
    let Some(function) = node.around().find(|around| is_declared(around) || is_function_expression(*around)) else { return false };
    if is_declared(&function) {
        return true;
    }
    let mut callee = function;
    while let Some(around) = callee.parent().filter(|around| around.is(k.parenthesized_expression)) {
        callee = around;
    }
    !callee.parent().is_some_and(|call| call.is(k.call_expression) && call.child(fields().function) == Some(callee))
}

/// A statement whose blocks run where they are written.
///
// port: src/extractors/plugins/javascript/held-functions.ts#LOAD_TIME_BLOCKS@05c900ba1dac
fn runs_in_place(node: Node) -> bool {
    let (k, m) = (kinds(), more::kinds());
    let is_choice = node.is_one_of(&[k.if_statement, m.else_clause, m.switch_statement, k.switch_body, k.switch_case, k.switch_default]);
    let is_loop = node.is_one_of(&[k.for_statement, k.for_in_statement, m.while_statement, m.do_statement, k.labeled_statement]);
    is_choice || is_loop || node.is_one_of(&[k.statement_block, m.try_statement, k.catch_clause, m.finally_clause])
}

/// Whether an assignment is a statement in a block that runs while the script loads: an `if`, a `try`, a `switch` or a loop at the
/// top of the file, or of the function that wraps it and is called where it stands.
///
// port: src/extractors/plugins/javascript/held-functions.ts#inLoadTimeBlock@b5ce1d884f1f
// port: src/extractors/plugins/javascript/held-functions.ts#IIFE_WRAPPERS@39c2273998ce
fn in_load_time_block(index: &Index, assignment: Node) -> bool {
    let k = kinds();
    let is_program = |node: Option<Node>| node.is_some_and(|node| node.is(k.program));
    let Some(statement) = assignment.parent().filter(|around| around.is(k.expression_statement)) else { return false };
    let mut in_block = false;
    let mut at = statement.parent();
    while let Some(block) = at.filter(|node| runs_in_place(*node)) {
        if let Some(function) = block.parent().filter(|around| block.is(k.statement_block) && is_function_expression(*around)) {
            let wraps =
                |node: &Node| node.is_one_of(&[k.parenthesized_expression, k.call_expression, k.member_expression, k.unary_expression, k.expression_statement]);
            return in_block && invoked_in_place(index, function) && is_program(function.around().find(|node| !wraps(node)));
        }
        in_block = true;
        at = block.parent();
    }
    in_block && is_program(at)
}

/// The names that the top of the file loads.
///
// port: src/extractors/plugins/javascript/held-functions.ts#importedNames@b79eed4ee945
fn imported_names<'t>(index: &Index<'t>) -> LookupSet<&'t str> {
    import_clauses(index).flat_map(|(_, clause)| index.below(clause, kinds().identifier)).map(Node::text).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    /// The names of the held functions of a text.
    fn names(text: &str) -> Vec<String> {
        with_tree(text, |index| {
            assert!(index.held_functions().iter().all(|held| held_function(index, held.node).as_ref() == Some(&held.name)));
            index.held_functions().iter().map(|held| held.name.to_string()).collect()
        })
    }

    #[test]
    fn a_member_holds_what_it_is_assigned() {
        assert_eq!(names("function open() {\n toast.action = () => reload(); a . b\n.c = function () {} }"), ["<toast.action@2>", "<a.b.c@3>"]);
        assert_eq!(names("if (worker) { self.onmessage = (e) => run(e) } else window.kick = () => 1"), ["<self.onmessage@1>", "<window.kick@1>"]);
        assert_eq!(names("(function () { try { League.kick = () => 1 } finally {} }).call(this)"), ["<League.kick@1>"]);
        for text in [
            "toast.action = () => 1",
            "function a() { this.b = () => 1; module.c = () => 1; window.d = () => 1; a.prototype.e = () => 1; a().f = () => 1 }",
            "(() => { League.kick = () => 1 })()",
            "function a() { b = () => 1 }",
            "class Club { static { if (a) { b[c] = () => 1 } } }",
        ] {
            assert_eq!(names(text), [""; 0], "{text}");
        }
    }

    #[test]
    fn a_list_holds_the_members_of_its_objects() {
        let text = "const items = [{ run: () => sell(), 'stop': () => 1, component: () => load(), 'a b': () => 1 }, { run: () => buy() }, { run: () => c() }];
            const menu = computed(() => [{ kick: function () {} }] as Item[]);
            const kit = { shirts: ref([{ wear: () => 1 }]) };
            class Page { tabs = [{ open: () => 1 }]; get rows() { return [{ pick: () => 1 }] } }
            load([{ run: () => 1 }]); const { a } = [{ run: () => 1 }];";
        let found = ["<items[].run@1>", "<items[].stop@1>", "<items[].run#2@1>", "<items[].run#3@1>", "<menu[].kick@2>", "<shirts[].wear@3>"];
        let found = found.map(|name| name.replace("#2@1>", "@1#2>").replace("#3@1>", "@1#3>"));
        assert_eq!(names(text), [&found[..], &["<tabs[].open@4>".to_string(), "<rows[].pick@4>".to_string()]].concat());
    }

    #[test]
    fn a_component_that_is_opened_holds_its_options() {
        let text = "import { ConfirmBox } from './box';
            open(ConfirmBox, { onConfirm: () => 1, title: () => 2 });
            open(ConfirmBox, /* with */ { props: { onClose: () => 1 } });
            open(Other, { onConfirm: () => 1 }); open({ onConfirm: () => 1 }, ConfirmBox); open(ConfirmBox, 1, { onConfirm: () => 1 })";
        assert_eq!(names(text), ["<ConfirmBox:onConfirm@2>", "<ConfirmBox:onClose@3>"]);
    }

    #[test]
    fn a_property_holds_a_function_that_says_no_event() {
        let text = "import { Closer } from './closer'; import { Select } from 'kit'; function order() {} class Bar {}
            const page = <>
            <Closer handleClose={() => api.post('/a')} onOpen={() => 1} /><Closer order={(s) => order(s)} own={() => this.order()} />
            <Select getLabel={() => 1} /><Bar rows={[{ run: () => 1, cell: () => <b /> }]} /><div pick={() => 1} />
            </>";
        assert_eq!(names(text), ["<Closer:handleClose@3>", "<Bar:rows[].run@4>"]);
    }

    #[test]
    fn a_hook_is_handed_what_calls_a_property() {
        let text = "useList(1, /* by */ (a) => props.fetcher(a)); useList(async () => { return await props.load() }); useList(() => { props.a() });
            useList(() => props.a.b()); list(() => props.a()); useList(() => load()); useList(() => { props.a(); b() })";
        assert_eq!(names(text), ["<useList:arg1@1>", "<useList:arg0@1>", "<useList:arg0@1#2>"]);
    }

    #[test]
    fn a_block_may_not_run() {
        with_tree("if (debug) { League.kick = () => 1 } function a() { League.goal = () => 2 }", |index| {
            let may_be: Vec<_> = index.held_functions().iter().map(|held| may_be_assigned(index, held.node)).collect();
            assert_eq!(may_be, [true, false]);
        });
    }
}
