//! Stores that a function builds.
//!
//! `export default createStore({ name: 'Club', API: ClubApi })`, where the function gives `{ actions: { ...crud(API) } }`: no
//! action is written anywhere. The values that a call builds and the functions that give an object or a call are kept as they
//! are written, and the project works out what they come to.

use std::rc::Rc;

use file_tree::Node;
use js_regex::{js_regex, units};
use model::Writer;

use crate::functions_classes::members::object_assign_args;
use crate::index::Index;
use crate::reactive_cells::parts::arguments_of;
use crate::records::{Column, Keyed, Shape, ShapeEntry, ShapeFunction, StoreShapes, Text};
use crate::shared::node_helpers::unquoted;
use crate::syntax::{fields, kinds, Steps};

/// The deepest expression that is kept.
///
// port: src/extractors/plugins/javascript/vuex-factories.ts#MAX_DEPTH@c36cbb324936
const MAX_DEPTH: u32 = 6;

/// The most entries of an object that are kept.
///
// port: src/extractors/plugins/javascript/vuex-factories.ts#MAX_ENTRIES@3076cc72ba2e
const MAX_ENTRIES: usize = 40;

/// How long what is kept of a file may be, as it is written. A function that builds stores is small.
///
// port: src/extractors/plugins/javascript/vuex-factories.ts#MAX_SHAPES_SIZE@f1949b86a0c5
const MAX_SHAPES_SIZE: usize = 24_000;

// port: src/extractors/plugins/javascript/vuex-factories.ts#extractStoreShapes@c1f74127e442
pub fn extract_store_shapes<'t>(index: &Index<'t>) -> Option<StoreShapes<'t>> {
    let is_component = js_regex!(r"\.(?:vue|svelte|jsx|tsx)$").test(index.file.path);
    if is_component || !js_regex!(r"\bexport\b|module\.exports").test(index.text) {
        return None;
    }
    let mut reader = Reader { index, builds_stores: js_regex!(r"actions|mutations", "i").test(index.text), shapes: StoreShapes::default() };
    for statement in index.tree.root().named_children() {
        reader.statement(statement);
    }
    let is_put_together = index.text.contains("...") || index.text.contains("Object.assign");
    if is_put_together && js_regex!(r"actions|mutations").test(index.text) {
        reader.sections();
    }
    let mut shapes = reader.shapes;
    shapes.root = builds_root_store(index);
    if shapes == StoreShapes::default() || !fits(&shapes) || units(&Writer::text_of(|out| shapes.write(out))) > MAX_SHAPES_SIZE {
        return None;
    }
    Some(shapes)
}

/// Whether the names that functions declare leave room for what is kept, by the parts and the words of their expressions alone.
/// One that many names are taken out of is written for each of them.
fn fits(shapes: &StoreShapes) -> bool {
    let functions = shapes.functions.rows();
    let locals = functions.iter().flat_map(|(_, function)| function.locals.rows());
    locals.fold(MAX_SHAPES_SIZE, |room, (_, local)| room_behind(room, local.as_ref())) > 0
}

/// What is left of a room behind an expression.
fn room_behind(room: usize, shape: Option<&Shape>) -> usize {
    let room = room.saturating_sub(1);
    let Some(shape) = shape.filter(|_| room > 0) else { return room };
    let behind_all = |room: usize, shapes: &[Option<Shape>]| shapes.iter().fold(room, |room, shape| room_behind(room, shape.as_ref()));
    match shape {
        Shape::Name(name) => room.saturating_sub(units(name)),
        Shape::Member(of, key) => room_behind(room.saturating_sub(units(key)), of.as_deref()),
        Shape::Call(callee, given) => behind_all(room_behind(room, callee.as_deref()), given),
        Shape::Object(entries) => entries.iter().fold(room, |room, entry| match entry {
            ShapeEntry::Key(key, value) => room_behind(room.saturating_sub(units(key)), value.as_ref()),
            ShapeEntry::Spread(value) => room_behind(room, value.as_ref()),
        }),
        Shape::Function { returns, .. } => behind_all(room, returns.as_deref().unwrap_or_default()),
        Shape::Either(shapes) => behind_all(room, shapes),
    }
}

struct Reader<'i, 't> {
    index: &'i Index<'t>,
    /// Whether the text names actions or mutations at all: only then a function may build a store.
    builds_stores: bool,
    shapes: StoreShapes<'t>,
}

impl<'t> Reader<'_, 't> {
    fn statement(&mut self, statement: Node<'t>) {
        let (k, f) = (kinds(), fields());
        if statement.is_one_of(&[k.lexical_declaration, k.variable_declaration]) {
            statement.named_children().filter(|child| child.is(k.variable_declarator)).for_each(|declaration| self.declaration(declaration));
        } else if statement.is(k.function_declaration) && self.builds_stores {
            if let Some(name) = statement.text_of(f.name) {
                self.function(name, statement);
            }
        } else if statement.is(k.export_statement) {
            if let Some(declaration) = statement.child(f.declaration) {
                return self.statement(declaration);
            }
            let Some(value) = statement.child(f.value).and_then(unwrapped) else { return };
            if value.is(k.object) && is_namespaced(value) {
                self.shapes.namespaced.push("default".into());
            }
            if value.is(k.identifier) || is_built(value) {
                self.value("default", value);
            }
        }
    }

    fn declaration(&mut self, declaration: Node<'t>) {
        let (k, f) = (kinds(), fields());
        let Some(name) = declaration.child_of(f.name, k.identifier).map(Node::text) else { return };
        let Some(value) = declaration.child(f.value).and_then(unwrapped) else { return };
        let is_table = is_section(name) || is_table_name(name);
        if is_function(value) {
            if self.builds_stores {
                self.function(name, value);
            }
        } else if value.is(k.object) {
            if is_namespaced(value) {
                self.shapes.namespaced.push(name.into());
            }
            let spread = if is_table { spread_names(value) } else { Vec::new() };
            if !spread.is_empty() {
                self.shapes.spreads.set(name, spread);
            }
        } else if value.is(k.call_expression) && is_table && !object_assign_args(self.index, Some(value)).is_empty() {
            self.spread(name, merged_action_names(self.index, value));
        } else if is_built(value) {
            self.value(name, value);
        }
    }

    fn value(&mut self, name: &'t str, value: Node<'t>) {
        if let Some(shape) = shape(self.index, Some(value), 0) {
            self.shapes.values.set(name, shape);
        }
    }

    /// Adds the names that are spread in a table to those it has.
    fn spread(&mut self, table: &'t str, names: Vec<Text<'t>>) {
        if names.is_empty() {
            return;
        }
        let mut once: Vec<Text<'t>> = Vec::new();
        for name in self.shapes.spreads.get(table).cloned().unwrap_or_default().into_iter().chain(names) {
            if !once.contains(&name) {
                once.push(name);
            }
        }
        self.shapes.spreads.set(table, once);
    }

    /// The tables that stand in the objects of modules: `{ namespaced: true, actions: { ...clubActions } }`.
    fn sections(&mut self) {
        let (k, f) = (kinds(), fields());
        for pair in self.index.of(k.pair) {
            let Some(section) = key_name(pair.child(f.key)).filter(|key| is_section(key)) else { continue };
            let (Some(module), Some(value)) = (pair.parent().filter(|around| around.is(k.object)), pair.child(f.value)) else { continue };
            if (value.is(k.object) || !object_assign_args(self.index, Some(value)).is_empty()) && is_module(module) {
                self.spread(section, if value.is(k.object) { spread_names(value) } else { merged_action_names(self.index, value) });
            }
        }
    }

    /// Keeps a function that has a parameter and gives an object or what a call gives.
    ///
    // port: src/extractors/plugins/javascript/vuex-factories.ts#addFunction@38b168b2c5a9
    fn function(&mut self, name: &'t str, function: Node<'t>) {
        let (k, f) = (kinds(), fields());
        let mut kept = ShapeFunction::default();
        kept.params.extend(function.child_of(f.parameter, k.identifier).map(|only| Some(only.text().into())));
        let parameters = function.child(f.parameters).into_iter().flat_map(Node::named_children).filter(|parameter| !parameter.is(k.comment));
        for (place, parameter) in parameters.enumerate() {
            let pattern = parameter.child(f.pattern).unwrap_or(parameter);
            let target = if pattern.is(k.assignment_pattern) { pattern.child(f.left) } else { Some(pattern) };
            let name = target.and_then(|target| match target {
                _ if target.is(k.identifier) => Some(target.text().into()),
                _ if target.is(k.object_pattern) => {
                    let name: Text<'t> = ["$", &place.to_string()].concat().into();
                    bind_pattern(target, Shape::Name(name.clone()), &mut kept.locals);
                    Some(name)
                }
                _ => None,
            });
            kept.params.push(name);
        }
        if kept.params.is_empty() {
            return;
        }
        match function.child(f.body) {
            Some(body) if body.is(k.statement_block) => self.body(body, &mut kept),
            Some(body) => kept.returns.push(shape(self.index, Some(body), 0)),
            None => {}
        }
        if kept.returns.iter().any(|given| matches!(given, Some(Shape::Object(_) | Shape::Call(..)))) {
            self.shapes.functions.set(name, kept);
        }
    }

    /// What a body gives and what it declares, without the functions and classes in it.
    fn body(&self, body: Node<'t>, kept: &mut ShapeFunction<'t>) {
        let (k, f) = (kinds(), fields());
        let mut walk = body.and_below();
        while let Some(node) = walk.next() {
            if is_function(node) || node.is_one_of(&[k.class_declaration, k.class]) {
                walk.pass(node);
            } else if node.is(k.return_statement) {
                kept.returns.push(shape(self.index, node.named_children().find(|given| !given.is(k.comment)), 0));
            } else if node.is(k.variable_declarator) {
                let value = shape(self.index, node.child(f.value), 0);
                match (node.child(f.name), value) {
                    (Some(name), value) if name.is(k.identifier) => kept.locals.set(name.text(), value),
                    (Some(name), Some(value)) if name.is(k.object_pattern) => bind_pattern(name, value, &mut kept.locals),
                    _ => {}
                }
                walk.pass(node);
            }
        }
    }
}

/// Whether the file builds the store itself: `createStore({ … })` or `new Vuex.Store({ … })`, with the library loaded. The
/// source of an import is asked for by `/^['"]vuex['"]$/`, the name of a call by `/^(?:createStore|Vuex\.Store|Store)$/`.
///
// port: src/extractors/plugins/javascript/vuex-factories.ts#buildsRootStore@e08c5c538219
fn builds_root_store(index: &Index<'_>) -> bool {
    let (k, f) = (kinds(), fields());
    if !index.text.contains("vuex") || !js_regex!(r"\b(?:createStore|Vuex\.Store|Store)\b").test(index.text) {
        return false;
    }
    let is_import = |statement: Node| {
        let source = statement.text_of(f.source).filter(|_| statement.is(k.import_statement));
        source.and_then(|source| source.strip_prefix(['\'', '"'])?.strip_suffix(['\'', '"'])) == Some("vuex")
    };
    if !index.tree.root().named_children().any(is_import) && !js_regex!(r#"require\(\s*['"]vuex['"]\s*\)"#).test(index.text) {
        return false;
    }
    let builds = |call: Node| {
        let callee = call.text_of(f.function).or_else(|| call.text_of(f.constructor));
        matches!(callee, Some("createStore" | "Vuex.Store" | "Store")) && has_object(call)
    };
    index.of(k.call_expression).chain(index.of(k.new_expression)).any(builds)
}

/// Whether a table is named for what it holds: `baseMutations`, `crudActions`.
///
// port: src/extractors/plugins/javascript/vuex-factories.ts#isTableName@01b36a51a82e
fn is_table_name(name: &str) -> bool {
    js_regex!(r"(?:^|[a-z])(?:[mM]utations|[aA]ctions)$").test(name)
}

// port: src/extractors/plugins/javascript/vuex-factories.ts#isSection@28224c57d1bb
// port: src/extractors/plugins/javascript/vuex-factories.ts#SECTIONS@0bee4f2dd0cd
fn is_section(name: &str) -> bool {
    matches!(name, "actions" | "mutations")
}

/// The names that are spread in an object.
fn spread_names<'t>(object: Node<'t>) -> Vec<Text<'t>> {
    let k = kinds();
    let spread = object.named_children().filter(|entry| entry.is(k.spread_element)).filter_map(|entry| entry.named_child(0).and_then(unwrapped));
    spread.filter(|name| name.is(k.identifier)).map(|name| name.text().into()).collect()
}

/// The names that `Object.assign({}, a, { ...b }, …)` puts together.
///
// port: src/extractors/plugins/javascript/vuex-factories.ts#mergedActionNames@5cceaa7522ca
fn merged_action_names<'t>(index: &Index<'t>, call: Node<'t>) -> Vec<Text<'t>> {
    let k = kinds();
    let mut names = Vec::new();
    for value in object_assign_args(index, Some(call)).into_iter().filter_map(unwrapped) {
        if value.is(k.identifier) {
            names.push(value.text().into());
        } else if value.is(k.object) {
            names.extend(spread_names(value));
        }
    }
    names
}

/// What stands under parentheses, casts and `await`, past the comments there.
///
// port: src/extractors/plugins/javascript/vuex-factories.ts#unwrap@7990f78b0518
// port: src/extractors/plugins/javascript/vuex-factories.ts#WRAPPERS@113b17d5d824
fn unwrapped(node: Node<'_>) -> Option<Node<'_>> {
    let k = kinds();
    let mut node = node;
    while node.is_one_of(&[k.parenthesized_expression, k.as_expression, k.satisfies_expression, k.await_expression, k.non_null_expression]) {
        node = node.named_children().find(|child| !child.is(k.comment))?;
    }
    Some(node)
}

// port: src/extractors/plugins/javascript/vuex-factories.ts#FUNCTION_TYPES@9780072c94b7
fn is_function(node: Node<'_>) -> bool {
    let k = kinds();
    node.is_one_of(&[
        k.arrow_function,
        k.function_expression,
        k.function_declaration,
        k.generator_function,
        k.generator_function_declaration,
        k.method_definition,
    ])
}

/// Whether an object says `namespaced: true`.
///
// port: src/extractors/plugins/javascript/vuex-factories.ts#declaresNamespaced@b7cb0103a920
fn is_namespaced(object: Node<'_>) -> bool {
    let (k, f) = (kinds(), fields());
    let says_so = |pair: Node| pair.is(k.pair) && key_name(pair.child(f.key)) == Some("namespaced") && pair.child_of(f.value, k.true_word).is_some();
    object.named_children().any(says_so)
}

/// Whether an object is a module of a store: it has what one has, or is what a file exports.
///
// port: src/extractors/plugins/javascript/vuex-factories.ts#isModuleObject@1d5677d8c8c0
fn is_module(object: Node<'_>) -> bool {
    let (k, f) = (kinds(), fields());
    let is_part = |entry: Node| {
        let key = if entry.is(k.pair) { key_name(entry.child(f.key)) } else { entry.is(k.shorthand_property_identifier).then(|| entry.text()) };
        matches!(key, Some("namespaced" | "mutations" | "getters" | "state"))
    };
    object.named_children().any(is_part) || object.parent().is_some_and(|around| around.is(k.export_statement))
}

/// Whether a value is what a call gives that is handed an object.
fn is_built(value: Node<'_>) -> bool {
    value.is(kinds().call_expression) && has_object(value)
}

// port: src/extractors/plugins/javascript/vuex-factories.ts#hasObjectArg@d5e69a98f59d
fn has_object(call: Node<'_>) -> bool {
    call.child(fields().arguments).is_some_and(|arguments| arguments.named_children().any(|argument| argument.is(kinds().object)))
}

/// The names that a pattern takes out of an expression: `{ API, actions: own, type = 'club' } = options`.
///
// port: src/extractors/plugins/javascript/vuex-factories.ts#bindPattern@3823cf179974
fn bind_pattern<'t>(pattern: Node<'t>, of: Shape<'t>, locals: &mut Keyed<'t, Option<Shape<'t>>>) {
    let (k, f, of) = (kinds(), fields(), Rc::new(of));
    for part in pattern.named_children() {
        let bound = if part.is(k.shorthand_property_identifier_pattern) {
            Some((part.text(), part.text()))
        } else if part.is(k.object_assignment_pattern) {
            part.child_of(f.left, k.shorthand_property_identifier_pattern).map(|name| (name.text(), name.text()))
        } else if part.is(k.pair_pattern) {
            let value = part.child(f.value).and_then(|value| if value.is(k.assignment_pattern) { value.child(f.left) } else { Some(value) });
            let name = value.filter(|name| name.is(k.identifier)).map(Node::text);
            name.zip(key_name(part.child(f.key)).filter(|key| !key.is_empty()))
        } else {
            None
        };
        if let Some((name, key)) = bound {
            locals.set(name, Some(Shape::Member(Some(Rc::clone(&of)), key.into())));
        }
    }
}

// port: src/extractors/plugins/javascript/vuex-factories.ts#keyName@cf5393679ba3
fn key_name(key: Option<Node<'_>>) -> Option<&str> {
    let (k, key) = (kinds(), key?);
    if key.is(k.string) {
        return Some(unquoted(key.text()));
    }
    key.is_one_of(&[k.property_identifier, k.identifier]).then(|| key.text())
}

/// An expression as it is kept.
///
// port: src/extractors/plugins/javascript/vuex-factories.ts#shape@5b39ff5eeb31
fn shape<'t>(index: &Index<'t>, node: Option<Node<'t>>, depth: u32) -> Option<Shape<'t>> {
    let (k, f) = (kinds(), fields());
    let node = unwrapped(node?).filter(|_| depth <= MAX_DEPTH)?;
    let of = |node: Option<Node<'t>>| shape(index, node, depth + 1);
    if node.is(k.identifier) {
        return Some(Shape::Name(node.text().into()));
    }
    if node.is(k.member_expression) {
        let key = node.child_of(f.property, k.property_identifier)?;
        return Some(Shape::Member(of(node.child(f.object)).map(Rc::new), key.text().into()));
    }
    if node.is(k.call_expression) {
        let callee = node.child(f.function).and_then(unwrapped).filter(|callee| callee.is_one_of(&[k.identifier, k.member_expression]))?;
        let given = arguments_of(node).map(|argument| of(Some(argument).filter(|argument| !argument.is(k.spread_element)))).collect();
        return Some(Shape::Call(of(Some(callee)).map(Box::new), given));
    }
    if node.is(k.object) {
        let entry = |entry: Node<'t>| {
            if entry.is(k.shorthand_property_identifier) {
                return Some(ShapeEntry::Key(entry.text().into(), Some(Shape::Name(entry.text().into()))));
            }
            if entry.is(k.spread_element) {
                return Some(ShapeEntry::Spread(of(entry.named_child(0))));
            }
            let is_method = entry.is(k.method_definition);
            let key = key_name(entry.child(if is_method { f.name } else { f.key })).filter(|key| !key.is_empty() && (is_method || entry.is(k.pair)))?;
            let value = if is_method { Some(function_at(index, entry, None)) } else { of(entry.child(f.value)) };
            Some(ShapeEntry::Key(key.into(), value))
        };
        return Some(Shape::Object(node.named_children().filter_map(entry).take(MAX_ENTRIES).collect()));
    }
    if node.is_one_of(&[k.arrow_function, k.function_expression]) {
        let given = node.child(f.body).filter(|body| !body.is(k.statement_block)).map(|body| vec![of(Some(body))]);
        return Some(function_at(index, node, given));
    }
    if node.is(k.ternary_expression) {
        return Some(Shape::Either(vec![of(node.child(f.consequence)), of(node.child(f.alternative))]));
    }
    let operator = node.text_of(f.operator).filter(|_| node.is(k.binary_expression))?;
    match operator {
        "??" | "||" => Some(Shape::Either(vec![of(node.child(f.left)), of(node.child(f.right))])),
        "&&" => Some(Shape::Either(vec![of(node.child(f.right))])),
        _ => None,
    }
}

fn function_at<'t>(index: &Index<'t>, node: Node<'t>, returns: Option<Vec<Option<Shape<'t>>>>) -> Shape<'t> {
    Shape::Function { line: index.line(node), end: Some(index.end_line(node)), returns }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn read(text: &str) -> String {
        with_tree(text, |index| extract_store_shapes(index).map(|shapes| Writer::text_of(|out| shapes.write(out))).unwrap_or_default())
    }

    /// A list of 20,000 entries, and 20,000 names that are taken out of it.
    #[test]
    fn many_names_of_a_long_expression_are_too_long() {
        let names: String = (0..20_000).map(|at| format!("a{at}, ")).collect();
        let text = |given: &str| ["export function actions(club) { const { ", &names, " } = kit(", &names, "); return ", given, "; }"].concat();
        assert_eq!(read(&text("{}")), "");
        assert_eq!(
            read(&[&*text("1"), " export const clubs = build({});"].concat()),
            r#"{"values":{"clubs":{"call":{"ref":"build"},"args":[{"object":[]}]}}}"#
        );
    }

    #[test]
    fn a_value_that_a_call_builds_is_kept() {
        assert_eq!(
            read("export default createStore({ name: 'Club', API: apis.Club, 'on': (a) => b(...c), d() {}, ...e, f }, /* no */ g)"),
            r#"{"values":{"default":{"call":{"ref":"createStore"},"args":[{"object":[{"key":"name","value":null},{"key":"API","value":{"member":{"ref":"apis"},"key":"Club"}},{"key":"on","value":{"fn":1,"end":1,"returns":[{"call":{"ref":"b"},"args":[null]}]}},{"key":"d","value":{"fn":1,"end":1}},{"spread":{"ref":"e"}},{"key":"f","value":{"ref":"f"}}]},{"ref":"g"}]}}}"#
        );
        assert_eq!(
            read("export const a = make({ b: c ? d : (e as F), g: h ?? i, j: k && l, m: n + 1 }); export const o = make(1)"),
            r#"{"values":{"a":{"call":{"ref":"make"},"args":[{"object":[{"key":"b","value":{"either":[{"ref":"d"},{"ref":"e"}]}},{"key":"g","value":{"either":[{"ref":"h"},{"ref":"i"}]}},{"key":"j","value":{"either":[{"ref":"l"}]}},{"key":"m","value":null}]}]}}}"#
        );
        assert_eq!(read("const a = make({ b })"), "");
    }

    #[test]
    fn a_function_that_gives_an_object_is_kept() {
        assert_eq!(
            read("export const crud = ({ API, types: t, 'x': y = 1, z = 2 }, b = 1, [c]) => ({ actions: b })"),
            r#"{"functions":{"crud":{"params":["$0","b",null],"locals":{"API":{"member":{"ref":"$0"},"key":"API"},"t":{"member":{"ref":"$0"},"key":"types"},"y":{"member":{"ref":"$0"},"key":"x"},"z":{"member":{"ref":"$0"},"key":"z"}},"returns":[{"object":[{"key":"actions","value":{"ref":"b"}}]}]}}}"#
        );
        assert_eq!(
            read("export function mutations(a) { const { b } = a, c = a.d; if (c) { return /* c */ a(b) } go(() => { return 1 }); return 2 }"),
            r#"{"functions":{"mutations":{"params":["a"],"locals":{"b":{"member":{"ref":"a"},"key":"b"},"c":{"member":{"ref":"a"},"key":"d"}},"returns":[{"call":{"ref":"a"},"args":[{"ref":"b"}]},null]}}}"#
        );
        assert_eq!(read("export const actions = () => ({ a }), b = c => c, d = c => { }"), "");
        assert_eq!(read("export const crud = (b) => ({ b })"), "");
    }

    #[test]
    fn tables_that_are_spread_are_kept() {
        assert_eq!(
            read("const actions = { ...a, ...(b), ...c() }; export const baseMutations = { ...d }, other = { ...e }"),
            r#"{"spreads":{"actions":["a","b"],"baseMutations":["d"]}}"#
        );
        assert_eq!(
            read("export default { namespaced: true, actions: { ...a, ...a }, mutations: b }; const c = { state, 'mutations': { ...d } }, e = { actions: { ...f } }"),
            r#"{"namespaced":["default"],"spreads":{"actions":["a"],"mutations":["d"]}}"#
        );
    }

    #[test]
    fn a_file_that_builds_the_store_says_so() {
        assert_eq!(
            read("import { createStore } from 'vuex'; export default createStore({})"),
            r#"{"values":{"default":{"call":{"ref":"createStore"},"args":[{"object":[]}]}},"root":true}"#
        );
        assert_eq!(read("const Vuex = require( \"vuex\" ); module.exports = new Vuex.Store({})"), r#"{"root":true}"#);
        assert_eq!(read("import { Store } from './vuex'; export const a = new Store({})"), "");
        assert_eq!(read("import { Store } from 'vuex'; export const a = new Store()"), "");
    }

    #[test]
    fn what_is_too_much_is_left_out() {
        let nested = ["export default make({ a: ", "b.c.d.e.f.g.h.i.j })"].concat();
        assert!(read(&nested).contains(r#"{"member":null,"key":"f"}"#), "{}", read(&nested));
        let entries: String = (0..50).map(|at| format!("k{at}, ")).collect();
        assert_eq!(read(&["export default make({ ", &entries, "})"].concat()).matches("\"key\"").count(), 40);
        let many: String = (0..30).map(|at| format!("export const v{at} = make({{ {entries} }});")).collect();
        assert_eq!(read(&many), "");
    }
}
