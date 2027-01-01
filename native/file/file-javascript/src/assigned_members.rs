//! What the statements of a file give a class beside its declaration.

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};

use crate::arg_origins::parts_of;
use crate::index::Index;
use crate::records::{Class, Text};
use crate::shared::node_helpers::unquoted;
use crate::syntax::{fields, kinds, Steps};

mod own_names {
    file_tree::kinds! {
        crate::family();
        kinds: internal_module, module;
        fields: ;
    }
}
use own_names::kinds as own;

/// Stands for every member: a statement hands the class itself on, or gives it all that another type has.
///
// port: src/extractors/plugins/shared/assigned-members.ts#ANY_MEMBER@864bcb02d72f
const ANY_MEMBER: &str = "*";

/// The members that are given to each class, by its name.
#[derive(Default)]
struct GivenMembers<'t>(LookupMap<Text<'t>, Vec<Text<'t>>>);

impl<'t> GivenMembers<'t> {
    // port: src/extractors/plugins/shared/assigned-members.ts#GivenMembers.add@d48658b78a8e
    fn add(&mut self, class: &str, member: impl Into<Text<'t>>) {
        self.0.entry(class.to_string().into()).or_default().push(member.into());
    }

    /// States them on the classes. A name counts only where another class of the file declares it: nothing else can be taken for the
    /// member that a statement gives.
    ///
    // port: src/extractors/plugins/shared/assigned-members.ts#GivenMembers.state@e3e9d4ad2011
    fn state(self, classes: &mut [Class<'t>]) {
        if self.0.is_empty() {
            return;
        }
        // The class that declares a method, or nothing where there are more.
        let mut declarers: LookupMap<Text, Option<Text>> = LookupMap::new();
        for class in &*classes {
            for method in &class.methods {
                let declarer = declarers.entry(method.name.clone()).or_insert_with(|| Some(class.name.clone()));
                if declarer.as_ref() != Some(&class.name) {
                    *declarer = None;
                }
            }
        }
        for class in classes {
            let Some(given) = self.0.get(&class.name) else { continue };
            if given.iter().any(|member| member == ANY_MEMBER) {
                class.assigned_members = vec![ANY_MEMBER.into()];
                continue;
            }
            let is_of_another = |member: &&Text| declarers.get(*member).is_some_and(|declarer| declarer.as_ref() != Some(&class.name));
            let mut members: Vec<Text> = given.iter().filter(is_of_another).cloned().collect();
            members.sort_by(|a, b| model::compare(a, b));
            members.dedup();
            class.assigned_members = members;
        }
    }
}

/// The value behind `(Kit as any)`, `Kit!` and `<any>Kit`.
///
// port: src/extractors/plugins/javascript/assigned-members.ts#bare@c35099ffbb42
fn bare(node: Option<Node<'_>>) -> Option<Node<'_>> {
    let k = kinds();
    let mut node = node?;
    loop {
        if node.is(k.type_assertion) {
            node = node.named_children().last()?;
        } else if node.is_one_of(&[k.parenthesized_expression, k.as_expression, k.satisfies_expression, k.non_null_expression]) {
            node = node.named_child(0)?;
        } else {
            return Some(node);
        }
    }
}

/// The name that a string or a key writes.
///
// port: src/extractors/plugins/javascript/assigned-members.ts#keyText@02dd186b8deb
fn written_name(node: Option<Node<'_>>) -> Option<&str> {
    let k = kinds();
    let node = node?;
    if node.is(k.string) {
        return Some(unquoted(node.text()));
    }
    node.is_one_of(&[k.property_identifier, k.shorthand_property_identifier]).then(|| node.text())
}

/// The names of the keys of an object. A key that is computed, a spread and any other value stand for all.
///
// port: src/extractors/plugins/javascript/assigned-members.ts#literalKeys@243b309e3e0b
fn literal_keys(node: Option<Node<'_>>) -> Vec<&str> {
    let (k, f) = (kinds(), fields());
    let Some(object) = node.filter(|node| node.is(k.object)) else { return vec![ANY_MEMBER] };
    let keys = parts_of(object).map(|member| {
        let key = if member.is(k.pair) {
            member.child(f.key)
        } else if member.is(k.method_definition) {
            member.child(f.name)
        } else {
            Some(member)
        };
        written_name(key).unwrap_or(ANY_MEMBER)
    });
    keys.collect()
}

struct Reading<'t> {
    classes: LookupSet<Text<'t>>,
    /// The functions at the top of the file.
    functions: LookupSet<&'t str>,
    given: GivenMembers<'t>,
}

/// States what is given to each class by `Kit.wash = Shirt.wash` and `Object.assign(Kit, { wash })` in the statements of the module, the
/// static blocks and the constructor of the class, and by a namespace of its name. It is any member where the class gets another
/// prototype, or is handed to a function of the file, or that function decorates it.
///
// port: src/extractors/plugins/javascript/assigned-members.ts#stateAssignedMembers@74d3c9a24871
pub fn state_assigned_members<'t>(index: &Index<'t>, classes: &mut [Class<'t>]) {
    if classes.len() < 2 {
        return;
    }
    let functions = top_functions(index);
    let mut read = Reading { classes: classes.iter().map(|class| class.name.clone()).collect(), functions, given: GivenMembers::default() };
    read.statements(index.tree.root());
    for class in &*classes {
        let runs = |decorator: &Text| read.functions.contains(js_regex!(r"[\w$]+").exec(&**decorator, 0).map_or("", |name| name.as_str()));
        if class.decorators.iter().any(runs) {
            read.given.add(&class.name, ANY_MEMBER);
        }
    }
    read.given.state(classes);
}

fn top_functions<'t>(index: &Index<'t>) -> LookupSet<&'t str> {
    let (k, f) = (kinds(), fields());
    let mut functions = LookupSet::new();
    let name_of = |node: Node<'t>| node.text_of(f.name).unwrap_or_default();
    for statement in index.tree.root().named_children() {
        let declaration =
            Some(statement).filter(|statement| statement.is(k.export_statement)).and_then(|export| export.child(f.declaration)).unwrap_or(statement);
        if declaration.is_one_of(&[k.function_declaration, k.generator_function_declaration]) {
            functions.insert(name_of(declaration));
        } else if declaration.is_one_of(&[k.lexical_declaration, k.variable_declaration]) {
            let is_function = |value: Node| value.is_one_of(&[k.arrow_function, k.function_expression, k.generator_function]);
            for declarator in declaration.named_children().filter(|declarator| declarator.child(f.value).is_some_and(is_function)) {
                functions.insert(name_of(declarator));
            }
        }
    }
    functions
}

impl<'t> Reading<'t> {
    /// Reads the statements that run with the module. The members are put in order at the end, so that of the nodes does not count.
    fn statements(&mut self, root: Node<'t>) {
        let (k, f) = (kinds(), fields());
        let mut open: Vec<(Node, Option<&str>)> = root.named_children().map(|node| (node, None)).collect();
        while let Some((node, class)) = open.pop() {
            if node.is_one_of(&[
                k.function_declaration,
                k.generator_function_declaration,
                k.function_expression,
                k.generator_function,
                k.arrow_function,
                k.method_definition,
            ]) {
                continue;
            }
            if node.is_one_of(&[k.class_declaration, k.abstract_class_declaration, k.class]) {
                for member in node.child(f.body).into_iter().flat_map(Node::named_children) {
                    let body = if member.is(k.class_static_block) {
                        Some(member)
                    } else {
                        member.child(f.body).filter(|_| member.is(k.method_definition) && member.text_of(f.name) == Some("constructor"))
                    };
                    open.extend(body.into_iter().flat_map(Node::named_children).map(|statement| (statement, node.text_of(f.name))));
                }
                continue;
            }
            if node.is(k.assignment_expression) {
                self.assignment(node, class);
            } else if node.is(k.call_expression) {
                self.call(node, class);
            } else if node.is_one_of(&[own().internal_module, own().module]) {
                self.namespace(node);
            }
            open.extend(node.named_children().map(|child| (child, class)));
        }
    }

    /// The class that a value is: by its name, as `this` in its own code, or by its prototype.
    fn class_of(&self, node: Option<Node<'t>>, class: Option<&'t str>) -> Option<&'t str> {
        let (k, f) = (kinds(), fields());
        let mut node = bare(node)?;
        while node.is(k.member_expression) && node.text_of(f.property) == Some("prototype") {
            node = bare(node.child(f.object))?;
        }
        if node.is(k.this) {
            return class;
        }
        Some(node.text()).filter(|name| node.is(k.identifier) && self.classes.contains(*name))
    }

    fn assignment(&mut self, node: Node<'t>, class: Option<&'t str>) {
        let (k, f) = (kinds(), fields());
        let Some(left) = bare(node.child(f.left)) else { return };
        if left.is(k.identifier) && self.classes.contains(left.text()) {
            self.given.add(left.text(), ANY_MEMBER);
        } else if left.is_one_of(&[k.member_expression, k.subscript_expression]) {
            let Some(class) = self.class_of(left.child(f.object), class) else { return };
            let member = written_name(left.child(f.property).or_else(|| left.child(f.index)));
            self.given.add(class, member.filter(|member| !matches!(*member, "prototype" | "__proto__")).unwrap_or(ANY_MEMBER));
        }
    }

    /// What `namespace Kit { export const size = … }` exports is a member of the class of that name.
    fn namespace(&mut self, node: Node<'t>) {
        let (k, f) = (kinds(), fields());
        let Some(name) = node.text_of(f.name).filter(|name| self.classes.contains(*name)) else { return };
        let exports = node.child(f.body).into_iter().flat_map(Node::named_children).filter(|statement| statement.is(k.export_statement));
        let declarators =
            exports.filter_map(|export| export.child(f.declaration)).flat_map(Node::named_children).filter(|declarator| declarator.is(k.variable_declarator));
        for declarator in declarators {
            self.given.add(name, declarator.child_of(f.name, k.identifier).map_or(ANY_MEMBER, Node::text));
        }
    }

    fn call(&mut self, call: Node<'t>, class: Option<&'t str>) {
        let (k, f) = (kinds(), fields());
        let arguments: Vec<Node> = call.child(f.arguments).into_iter().flat_map(Node::named_children).collect();
        let callee = call.child(f.function);
        let member = callee.filter(|callee| callee.is(k.member_expression));
        if member.and_then(|member| member.text_of(f.object)).is_some_and(|object| matches!(object, "Object" | "Reflect")) {
            let Some(class) = self.class_of(arguments.first().copied(), class) else { return };
            let second = arguments.get(1).copied();
            let members = match member.and_then(|member| member.text_of(f.property)) {
                Some("assign") => arguments[1..].iter().flat_map(|argument| literal_keys(Some(*argument))).collect(),
                Some("defineProperties") => literal_keys(second),
                Some("defineProperty") => vec![written_name(second).unwrap_or(ANY_MEMBER)],
                Some("setPrototypeOf") => vec![ANY_MEMBER],
                _ => return,
            };
            members.into_iter().for_each(|member| self.given.add(class, member));
            return;
        }
        let mut known = LookupSet::new();
        let mut handed: Vec<&str> = Vec::new();
        for argument in arguments {
            let elements = if argument.is(k.array) { argument.named_children().collect() } else { vec![argument] };
            for class in elements.into_iter().filter_map(|element| self.class_of(Some(element), class)) {
                if known.insert(class) {
                    handed.push(class);
                }
            }
        }
        // A library that is handed one class alone (`register(Kit)`) knows no other class of the file.
        if handed.len() > 1 || callee.is_some_and(|callee| callee.is(k.identifier) && self.functions.contains(callee.text())) {
            handed.into_iter().for_each(|class| self.given.add(class, ANY_MEMBER));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::records::Function;
    use crate::testkit::with_grammar;
    use crate::Grammar;

    /// The members that the text gives the classes `Kit` and `Shirt`, which both have the method `wash`.
    fn given(text: &str) -> String {
        with_grammar(Grammar::TypeScript, text, |index| {
            let class = |name: &'static str, methods: &[&'static str]| Class {
                name: name.into(),
                methods: methods.iter().map(|name| Function { name: (*name).into(), ..Function::default() }).collect(),
                decorators: if name == "Kit" && text.contains("@") { vec!["washable(1)".into()] } else { Vec::new() },
                ..Class::default()
            };
            let mut classes = [class("Kit", &["wash", "fold"]), class("Shirt", &["wash", "dry"])];
            state_assigned_members(index, &mut classes);
            classes.map(|class| class.assigned_members.join(",")).join(" ")
        })
    }

    #[test]
    fn a_member_counts_that_another_class_declares() {
        assert_eq!(given("Kit.wash = Shirt.wash; (Kit as any).fold = 1; Kit['dry'] = 2; Kit.iron = 3;"), "dry,wash ");
        assert_eq!(given("Object.assign(Kit.prototype, { wash, dry() {}, 'fold': 1 });"), "dry,wash ");
        assert_eq!(given("class Kit { static { this.dry = 1; } constructor() { this.wash = 2; } iron() { this.fold = 3; } }"), "dry,wash ");
        assert_eq!(given("namespace Kit { export const dry = 1, other = 2; }"), "dry ");
        assert_eq!(given("function late() { Kit.dry = 1; }"), " ");
    }

    #[test]
    fn it_is_any_member_where_the_class_itself_is_handed_on() {
        assert_eq!(given("Object.assign(Kit, base);"), "* ");
        assert_eq!(given("Object.setPrototypeOf(<any>Kit, Shirt);"), "* ");
        assert_eq!(given("Kit = Shirt; Shirt[name] = 1;"), "* *");
        assert_eq!(given("mix([Kit, Shirt]);"), "* *");
        assert_eq!(given("register(Kit);"), " ");
        assert_eq!(given("const register = (kit) => kit; register(Kit);"), "* ");
        assert_eq!(given("function washable() {} @washable(1) class Kit {}"), "* ");
    }
}
