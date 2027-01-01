//! Classes that are written as functions with a prototype.

use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupMap;
use model::without_space;

use crate::functions_classes::origins::PrototypeClass;
use crate::functions_classes::reader::parse_js_arrow_or_expr;
use crate::index::Index;
use crate::node_utils::is_name;
use crate::records::{Class, Text};
use crate::server_listens::without_quotes;
use crate::syntax::{fields, kinds, Steps};

/// A member of such a class.
struct Member<'t> {
    name: Text<'t>,
    node: Node<'t>,
    from_prototype: bool,
}

/// A function with the name of a class.
struct Constructor<'t> {
    name: &'t str,
    function: Node<'t>,
    members: Vec<Member<'t>>,
    base: Option<Text<'t>>,
    /// Something of the file makes it a class.
    is_class: bool,
}

struct Reading<'i, 't> {
    index: &'i Index<'t>,
    constructors: Vec<Constructor<'t>>,
    /// Their places by their names.
    places: LookupMap<&'t str, usize>,
    declared: LookupMap<&'t str, Node<'t>>,
    /// Those that are classes, in the order in which that was seen.
    classes: Vec<usize>,
}

/// The classes of a file from before there was a word for them. `Club.prototype.sign = function …`, `Club.prototype = { sign: function … }`,
/// `Object.defineProperty(Club.prototype, "sign", { value: … })` and `this.sign = function …` in the function `Club` give it a method.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.prototypeClasses@5363a6ec6b1b
pub fn prototype_classes<'t>(index: &Index<'t>) -> Vec<PrototypeClass<'t>> {
    let text = index.text;
    if ![".prototype", "['prototype']", "[\"prototype\"]", "defineProperty", "inherits("].iter().any(|word| text.contains(word)) {
        return Vec::new();
    }
    let mut read = Reading { index, constructors: Vec::new(), places: LookupMap::new(), declared: LookupMap::new(), classes: Vec::new() };
    read.constructors();
    if read.constructors.is_empty() {
        return Vec::new();
    }
    index.of(kinds().assignment_expression).for_each(|assignment| read.assignment(assignment));
    index.of(kinds().call_expression).for_each(|call| read.defined_property(call));
    let based: Vec<usize> = index.of(kinds().expression_statement).filter_map(|statement| read.inheritance(statement)).collect();
    based.into_iter().for_each(|at| read.is_class(at));
    for at in 0..read.constructors.len() {
        read.own_members(at);
    }
    read.classes()
}

fn is_member_function(node: Node) -> bool {
    let k = kinds();
    node.is_one_of(&[k.function_expression, k.arrow_function, k.function_declaration, k.method_definition])
}

/// `Club` for `Club` and `Club.prototype`.
fn base_of(node: Option<Node<'_>>) -> Option<Text<'_>> {
    let text = without_space(node?.text());
    let base = text.strip_suffix(".prototype").unwrap_or(&text);
    js_regex!(r"^[A-Za-z_$][\w$.]*$").test(base).then(|| base.to_string().into())
}

/// Whether a function around a call has a parameter `Object`, which then is not the global one.
fn object_is_shadowed(call: Node) -> bool {
    let (k, f) = (kinds(), fields());
    let functions =
        [k.function_declaration, k.function_expression, k.arrow_function, k.method_definition, k.generator_function_declaration, k.generator_function];
    call.around().filter(|around| around.is_one_of(&functions)).any(|function| {
        function.child(f.parameters).into_iter().flat_map(Node::named_children).any(|param| {
            let name = if param.is(k.identifier) { Some(param) } else { param.child(f.pattern).or_else(|| param.child(f.name)) };
            name.is_some_and(|name| name.is(k.identifier) && name.text() == "Object")
        })
    })
}

impl<'t> Reading<'_, 't> {
    fn constructors(&mut self) {
        let (k, f) = (kinds(), fields());
        for declaration in self.index.of_kinds(&[k.function_declaration, k.variable_declarator]) {
            let is_function = declaration.is(k.function_declaration);
            let Some(name) = declaration.child_of(f.name, k.identifier).map(Node::text) else { continue };
            if is_function {
                self.declared.entry(name).or_insert(declaration);
            }
            let function = if is_function { Some(declaration) } else { declaration.child_of(f.value, k.function_expression) };
            let Some(function) = function.filter(|_| name.starts_with(|first: char| first.is_ascii_uppercase())) else { continue };
            if !self.places.contains_key(name) {
                self.places.insert(name, self.constructors.len());
                self.constructors.push(Constructor { name, function, members: Vec::new(), base: None, is_class: false });
            }
        }
    }

    fn is_class(&mut self, at: usize) {
        if !std::mem::replace(&mut self.constructors[at].is_class, true) {
            self.classes.push(at);
        }
    }

    /// The first member of a name counts.
    fn add(&mut self, at: usize, name: impl Into<Text<'t>>, node: Node<'t>, from_prototype: bool) {
        self.is_class(at);
        let name = name.into();
        let members = &mut self.constructors[at].members;
        if !members.iter().any(|member| member.name == name) {
            members.push(Member { name, node, from_prototype });
        }
    }

    /// `Club` for `Club.prototype` and `Club['prototype']`, where the file declares it.
    fn owner(&self, node: Option<Node<'t>>) -> Option<usize> {
        let (k, f) = (kinds(), fields());
        let node = node?;
        let is_prototype = if node.is(k.member_expression) {
            node.text_of(f.property) == Some("prototype")
        } else {
            node.is(k.subscript_expression) && node.text_of(f.index).is_some_and(|key| matches!(&*without_space(key), "'prototype'" | "\"prototype\""))
        };
        self.places.get(node.child_of(f.object, k.identifier).filter(|_| is_prototype)?.text()).copied()
    }

    fn assignment(&mut self, assignment: Node<'t>) {
        let (k, f) = (kinds(), fields());
        if !assignment.parent().is_some_and(|parent| parent.is(k.expression_statement)) {
            return;
        }
        let (Some(left), Some(right)) = (assignment.child(f.left), assignment.child(f.right)) else { return };
        if let Some((owner, name)) = self.single(left).filter(|_| is_member_function(right)) {
            self.add(owner, name, right, true);
        }
        if let Some(owner) = self.owner(Some(left)).filter(|_| right.is(k.object)) {
            for member in right.named_children() {
                if let (Some(key), Some(value)) = (member.child(f.key), member.child(f.value).filter(|value| is_member_function(*value))) {
                    if member.is(k.pair) && key.is_one_of(&[k.property_identifier, k.identifier]) {
                        self.add(owner, key.text(), value, true);
                    }
                } else if let Some(name) = member.text_of(f.name).filter(|_| member.is(k.method_definition)) {
                    self.add(owner, name, member, true);
                }
            }
        }
    }

    /// The class and the name in `Club.prototype.sign` and `Club['prototype'].sign`.
    fn single(&self, left: Node<'t>) -> Option<(usize, Text<'t>)> {
        let (k, f) = (kinds(), fields());
        if !left.is(k.member_expression) {
            return None;
        }
        let path = without_space(left.text());
        // Matched by hand: `^([A-Za-z_$][\w$]*)\.prototype\.([A-Za-z_$][\w$]*)$`.
        if let Some((owner, name)) = path.split_once(".prototype.").filter(|(owner, name)| is_name(owner) && is_name(name)) {
            return Some((*self.places.get(owner)?, name.to_string().into()));
        }
        let name = left.child(f.property).filter(|name| name.is_one_of(&[k.property_identifier, k.identifier]))?;
        let owner = self.owner(left.child_of(f.object, k.subscript_expression))?;
        Some((owner, name.text().into()))
    }

    /// `Object.defineProperty(Club.prototype, "sign", { value: … })`.
    fn defined_property(&mut self, call: Node<'t>) {
        let (k, f) = (kinds(), fields());
        if call.text_of(f.function) != Some("Object.defineProperty") || object_is_shadowed(call) {
            return;
        }
        let mut arguments = call.child(f.arguments).into_iter().flat_map(Node::named_children);
        let (Some(of), Some(name), Some(descriptor)) = (arguments.next(), arguments.next(), arguments.next()) else { return };
        let Some(owner) = self.owner(Some(of)) else { return };
        let Some(name) = Some(name).filter(|name| name.is(k.string)).map(|name| without_quotes(name.text())).filter(|name| is_name(name)) else { return };
        if let Some(method) = self.described_method(descriptor) {
            self.add(owner, name, method, true);
        }
    }

    /// The function that a descriptor has for its value or for reading it. One for writing counts where there is no other.
    fn described_method(&self, descriptor: Node<'t>) -> Option<Node<'t>> {
        let (k, f) = (kinds(), fields());
        let mut setter = None;
        for member in descriptor.named_children().filter(|_| descriptor.is(k.object)) {
            if member.is(k.pair) {
                let key: String = member.text_of(f.key).unwrap_or_default().chars().filter(|sign| !matches!(sign, '\'' | '"')).collect();
                let Some(value) = member.child(f.value).filter(|_| matches!(&*key, "value" | "get")) else { continue };
                if is_member_function(value) {
                    return Some(value);
                }
                if let Some(declared) = self.declared.get(value.text()).filter(|_| value.is(k.identifier)) {
                    return Some(*declared);
                }
            } else if member.is(k.method_definition) {
                match member.text_of(f.name) {
                    Some("get") => return Some(member),
                    Some("set") => setter = setter.or(Some(member)),
                    _ => {}
                }
            }
        }
        setter
    }

    /// `Cup.prototype = Object.create(Match.prototype)`, `= new Match()`, `util.inherits(Cup, Match)` and
    /// `Object.setPrototypeOf(Cup.prototype, Match.prototype)` give a class its base.
    fn inheritance(&mut self, statement: Node<'t>) -> Option<usize> {
        let (k, f) = (kinds(), fields());
        let expression = statement.named_child(0)?;
        let (owner, base) = if expression.is(k.assignment_expression) {
            let right = expression.child(f.right)?;
            let base = if right.is(k.call_expression) && right.text_of(f.function) == Some("Object.create") {
                right.child(f.arguments).and_then(|arguments| arguments.named_child(0))
            } else {
                right.child(f.constructor).filter(|_| right.is(k.new_expression))
            };
            (self.owner(expression.child(f.left)), base)
        } else if expression.is(k.call_expression) && matches!(expression.text_of(f.function), Some("util.inherits" | "inherits" | "Object.setPrototypeOf")) {
            let mut arguments = expression.child(f.arguments).into_iter().flat_map(Node::named_children);
            let owner = arguments.next().map(|owner| {
                let owner = owner.text();
                let owner = owner.strip_suffix(".prototype").unwrap_or(owner);
                js_regex!(r#"\[['\"]prototype['"]\]$"#).exec(owner, 0).map_or(owner, |found| &owner[..found.start()])
            });
            (owner.and_then(|owner| self.places.get(owner)).copied(), arguments.next())
        } else {
            return None;
        };
        let (at, base) = (owner?, base_of(base)?);
        let constructor = &mut self.constructors[at];
        if constructor.base.is_some() || base == constructor.name {
            return None;
        }
        constructor.base = Some(base);
        Some(at)
    }

    /// `this.rename = function …` in the body of the function itself.
    fn own_members(&mut self, at: usize) {
        let (k, f) = (kinds(), fields());
        let function = self.constructors[at].function;
        for statement in function.child(f.body).into_iter().flat_map(Node::named_children).filter(|statement| statement.is(k.expression_statement)) {
            let Some(assignment) = statement.named_child(0).filter(|assignment| assignment.is(k.assignment_expression)) else { continue };
            let (Some(left), Some(right)) = (assignment.child_of(f.left, k.member_expression), assignment.child(f.right)) else { continue };
            let path = without_space(left.text());
            // Matched by hand: `^this\.([A-Za-z_$][\w$]*)$`.
            if let Some(name) = path.strip_prefix("this.").filter(|name| is_name(name) && is_member_function(right)) {
                self.add(at, name.to_string(), right, false);
            }
        }
    }

    fn classes(mut self) -> Vec<PrototypeClass<'t>> {
        let index = self.index;
        let is_export = |node: Option<Node>| node.is_some_and(|node| node.is(kinds().export_statement));
        let mut classes = Vec::new();
        for at in self.classes {
            let Constructor { name, function, members, base, .. } = &mut self.constructors[at];
            let around = function.parent();
            members.sort_by_key(|member| member.node.start());
            let class = Class {
                name: (*name).into(),
                extends: base.take(),
                methods: members.iter().map(|member| parse_js_arrow_or_expr(index, member.name.clone(), member.node, true, None)).collect(),
                is_exported: is_export(around) || is_export(around.and_then(Node::parent).and_then(Node::parent)),
                line: index.line(*function),
                end_line: index.end_line(*function),
                ..Class::default()
            };
            let of_prototype = |from_prototype: bool| members.iter().filter(move |member| member.from_prototype == from_prototype).map(|member| member.node);
            classes.push(PrototypeClass {
                class,
                prototype_lines: of_prototype(true).map(|node| index.line(node)).collect(),
                own_spans: of_prototype(false).map(|node| (index.line(node), index.end_line(node))).collect(),
            });
        }
        classes
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    /// Each class with its base, the lines of what its prototype has, and those of what its function makes.
    fn found(text: &str) -> Vec<String> {
        with_tree(text, |index| {
            let shown = |of: &PrototypeClass| {
                let class = &of.class;
                assert_eq!(class.methods.len(), of.prototype_lines.len() + of.own_spans.len());
                format!(
                    "{}<{}{} {:?} {:?}",
                    if class.is_exported { "export " } else { "" },
                    class.name,
                    class.extends.as_ref().map_or(String::new(), |base| format!(":{base}")),
                    of.prototype_lines,
                    of.own_spans
                )
            };
            prototype_classes(index).iter().map(shown).collect()
        })
    }

    #[test]
    fn a_function_with_a_prototype_is_a_class() {
        let text = "function Club() {\n this.sell = function () {\n };\n this.size = 4;\n}\nClub.prototype.sign = function () {};\nClub['prototype'].buy = () => 1;\nClub.prototype.sign = function () {};\n";
        assert_eq!(found(text), ["<Club [6, 7] [(2, 3)]"]);
        assert_eq!(
            found("export var Club = function () {};\nClub.prototype = {\n sign: function () {},\n sell() {},\n size: 4 };"),
            ["export <Club [3, 4] []"]
        );
        assert_eq!(found("function club() {}\nclub.prototype.sign = function () {};"), [""; 0]);
        assert_eq!(found("Club.prototype.sign = function () {};"), [""; 0]);
        assert_eq!(found("function Club() { this.sign = function () {}; }"), [""; 0]);
    }

    #[test]
    fn a_property_can_be_defined_by_a_call() {
        let club = "function Club() {}\nfunction sell() {}\n";
        let of = |call: &str| found(&[club, call].concat());
        assert_eq!(of("Object.defineProperty(Club.prototype, 'sign', {\n value: function () {} });"), ["<Club [4] []"]);
        assert_eq!(of("Object.defineProperty(Club.prototype, 'sell', { 'value': sell });"), ["<Club [2] []"]);
        assert_eq!(of("Object.defineProperty(Club.prototype, 'fee', {\n set(fee) {},\n get() {} });"), ["<Club [5] []"]);
        assert_eq!(of("Object.defineProperty(Club.prototype, 'fee', {\n set(fee) {} });"), ["<Club [4] []"]);
        // A name that its quote is missing behind is the name all the same.
        assert_eq!(of("Object.defineProperty(Club.prototype, \"sign\n, { value: function () {} });"), ["<Club [4] []"]);
        assert_eq!(of("Object.defineProperty(Club.prototype, 'a-b', { get() {} });"), [""; 0]);
        assert_eq!(of("Object.defineProperty(Club, 'fee', { get() {} });"), [""; 0]);
        assert_eq!(of("function define(Object) { Object.defineProperty(Club.prototype, 'fee', { get() {} }); }"), [""; 0]);
    }

    #[test]
    fn a_class_has_the_base_that_its_prototype_is_made_of() {
        let cup = "function Cup() {}\n";
        let of = |text: &str| found(&[cup, text].concat());
        assert_eq!(of("Cup.prototype = Object.create(league.Match.prototype);"), ["<Cup:league.Match [] []"]);
        assert_eq!(of("Cup.prototype = new Match();"), ["<Cup:Match [] []"]);
        assert_eq!(of("util.inherits(Cup, Match);"), ["<Cup:Match [] []"]);
        assert_eq!(of("Object.setPrototypeOf(Cup['prototype'], Match . prototype);"), ["<Cup:Match [] []"]);
        assert_eq!(of("inherits(Cup, Match); inherits(Cup, Final);"), ["<Cup:Match [] []"]);
        assert_eq!(of("inherits(Cup, Cup); Cup.prototype = Object.create(null, {}); inherits(Cup, make());"), ["<Cup:null [] []"]);
    }
}
