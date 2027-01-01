//! The modules of a store, and what is dispatched to them.
//!
//! `store.dispatch('clubs/load')` runs the action `load` of the module that is registered as `clubs`. Here stand the modules
//! that a store names (`modules: { clubs }`), and the names that a dispatch can have where it is put together of words.

use std::cell::RefCell;

use file_tree::Node;
use js_regex::{js_regex, units};
use lookup::LookupMap;

use crate::index::Index;
use crate::node_utils::is_dotted;
use crate::records::{StoreModule, Text};
use crate::shared::node_helpers::unquoted;
use crate::syntax::{fields, kinds, Steps};

// port: src/extractors/plugins/javascript/vuex.ts#extractStoreModules@fc208dbea466
pub fn extract_store_modules<'t>(index: &Index<'t>) -> Vec<StoreModule<'t>> {
    let (k, f) = (kinds(), fields());
    if !index.text.contains("modules") {
        return Vec::new();
    }
    let holders = index.of(k.pair).filter(|pair| key_of(*pair) == Some("modules"));
    let tables = holders.filter_map(|pair| pair.child_of(f.value, k.object).filter(|_| pair.parent().is_some_and(is_store)));
    let module = |entry: Node<'t>| {
        let (name, reference) = if entry.is(k.shorthand_property_identifier) {
            (entry.text(), entry.text())
        } else {
            let name = key_of(entry).filter(|name| entry.is(k.pair) && !name.is_empty())?;
            (name, entry.child_of(f.value, k.identifier)?.text())
        };
        Some(StoreModule { name: name.into(), reference: reference.into(), line: index.line(entry) })
    };
    tables.flat_map(Node::named_children).filter_map(module).collect()
}

/// What a key begins with that names a mutation, and no action.
///
// port: src/extractors/plugins/javascript/vuex.ts#MUTATION_KEY_PREFIX@e0b5724b111f
pub const MUTATION_KEY_PREFIX: &str = "commit:";

/// Whether a callee with the name `commit` is the one of a store.
///
// port: src/extractors/plugins/javascript/vuex.ts#STORE_COMMIT@d8fa34f7983c
pub fn is_store_commit(callee: &str) -> bool {
    js_regex!(r"^(?:commit|(?:context|ctx)\.commit|(?:[\w$]+\.)*\$?\w*[sS]tore\.commit)$").test(callee)
}

/// Whether an object is that of a store (`createStore({ … })`) or of a module of one (`{ namespaced, state, actions }`).
///
// port: src/extractors/plugins/javascript/vuex.ts#isStoreDefinition@ae6e75910a96
// port: src/extractors/plugins/javascript/vuex.ts#STORE_FACTORY_RE@4f194982518e
fn is_store(object: Node<'_>) -> bool {
    let (k, f) = (kinds(), fields());
    if !object.is(k.object) {
        return false;
    }
    let call = object.parent().filter(|arguments| arguments.is(k.arguments)).and_then(Node::parent);
    if let Some(call) = call.filter(|call| call.is_one_of(&[k.call_expression, k.new_expression])) {
        let callee = call.child(f.function).or_else(|| call.child(f.constructor)).map(Node::text).unwrap_or_default();
        if js_regex!(r"\b(?:createStore|Vuex\.Store|Store)\s*\(").test(&*[callee, "("].concat()) {
            return true;
        }
    }
    let has = |name: &str| {
        object.named_children().any(|entry| {
            let key = if entry.is(k.pair) { key_of(entry) } else { entry.is(k.shorthand_property_identifier).then(|| entry.text()) };
            key == Some(name)
        })
    };
    has("namespaced") || (has("state") && ["actions", "mutations", "getters"].into_iter().any(has))
}

/// The key of a pair, without a quote before and behind it.
///
// port: src/extractors/plugins/javascript/vuex.ts#keyText@9bcd893d38f0
fn key_of<'t>(pair: Node<'t>) -> Option<&'t str> {
    let key = pair.text_of(fields().key)?;
    let key = key.strip_prefix(['\'', '"']).unwrap_or(key);
    Some(key.strip_suffix(['\'', '"']).unwrap_or(key))
}

/// The most names that a dispatch may stand for.
///
// port: src/extractors/plugins/javascript/vuex.ts#MAX_NAMES@a6ffe0a3e187
const MAX_NAMES: usize = 6;

/// What `dispatch(name, payload, options)` runs: the name, or each one that a name of words can be, with `|` between them. One
/// that is dispatched with `{ root: true }` has a `/` in front. Nothing where the name is not known.
///
// port: src/extractors/plugins/javascript/vuex.ts#dispatchKeyOfArgs@f8342df8b4ad
// port: src/extractors/plugins/javascript/vuex.ts#DISPATCH_KEY_SEPARATOR@369a093af42a
// port: src/extractors/plugins/javascript/vuex.ts#ROOT_KEY_PREFIX@e7c5b3bcbd30
pub fn dispatch_key_of_args<'t>(index: &Index<'t>, arguments: &[Node<'t>]) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let names = action_names(index, arguments.first().copied(), 0).filter(|names| (1..=MAX_NAMES).contains(&names.len()))?;
    let is_root = |pair: Node| pair.is(k.pair) && key_of(pair) == Some("root") && pair.child_of(f.value, k.true_word).is_some();
    let root = if arguments.get(2).is_some_and(|options| options.is(k.object) && options.named_children().any(is_root)) { "/" } else { "" };
    let mut once: Vec<String> = Vec::new();
    for name in names {
        if !once.contains(&name) {
            once.push(name);
        }
    }
    Some(once.iter().map(|name| [root, name].concat()).collect::<Vec<_>>().join("|").into())
}

/// What the expressions of a file can be that a dispatch names, by the node and how deep in the name it stands. An entry of one
/// list may be one of another list in turn.
#[derive(Default)]
pub struct ActionNames(RefCell<LookupMap<(usize, u32), Names>>);

/// The names that an expression can be, or nothing where one of them is not known.
type Names = Option<Vec<String>>;

/// The names of an expression. One more than a dispatch may have says as much as all of them.
fn action_names<'t>(index: &Index<'t>, node: Option<Node<'t>>, depth: u32) -> Names {
    let (node, known) = (node?, &index.action_names().0);
    if let Some(known) = known.borrow().get(&(node.index(), depth)) {
        return known.clone();
    }
    let mut names = read_action_names(index, node, depth);
    names.iter_mut().for_each(|names| names.truncate(MAX_NAMES + 1));
    known.borrow_mut().insert((node.index(), depth), names.clone());
    names
}

/// The names that an expression can be.
///
// port: src/extractors/plugins/javascript/vuex.ts#actionNames@a8b6b1be7eb2
fn read_action_names<'t>(index: &Index<'t>, node: Node<'t>, depth: u32) -> Names {
    let (k, f) = (kinds(), fields());
    let mut node = node;
    while node.is(k.parenthesized_expression) {
        node = node.named_child(0)?;
    }
    if depth > 4 {
        return None;
    }
    let hole = || if depth > 0 { hole_of(index, node) } else { None };
    if node.is(k.string) {
        return (units(node.text()) > 2).then(|| vec![unquoted(node.text()).to_string()]);
    }
    if node.is(k.template_string) {
        let mut names = vec![String::new()];
        for part in node.named_children() {
            if !part.is(k.template_substitution) {
                names.iter_mut().for_each(|name| name.push_str(part.text()));
                continue;
            }
            names = joined(&names, &action_names(index, part.named_child(0), depth + 1)?)?;
        }
        return names.iter().all(|name| !name.is_empty()).then_some(names);
    }
    if node.is(k.ternary_expression) {
        let mut names = action_names(index, node.child(f.consequence), depth + 1)?;
        names.extend(action_names(index, node.child(f.alternative), depth + 1)?);
        return Some(names);
    }
    if node.is(k.binary_expression) {
        return match node.text_of(f.operator)? {
            "+" => {
                let before = action_names(index, node.child(f.left), depth + 1)?;
                joined(&before, &action_names(index, node.child(f.right), depth + 1)?)
            }
            // What stands for a missing name is one that it takes, whatever stands before it.
            "??" | "||" => {
                let fallback = action_names(index, node.child(f.right), depth + 1)?;
                let mut names = action_names(index, node.child(f.left), depth + 1).unwrap_or_default();
                names.extend(fallback);
                Some(names)
            }
            _ => None,
        };
    }
    if node.is(k.identifier) {
        return values_of_name(index, node, depth).or_else(hole);
    }
    let table = || node.child_of(f.object, k.identifier).and_then(|table| declared_value(index, table)).filter(|table| table.is(k.object));
    if node.is(k.member_expression) {
        let key = node.text_of(f.property).filter(|key| !key.is_empty());
        let Some((key, table)) = key.zip(table()) else { return hole() };
        let pair = table.named_children().find(|pair| pair.is(k.pair) && key_of(*pair) == Some(key))?;
        return action_names(index, pair.child(f.value), depth + 1);
    }
    if node.is(k.subscript_expression) {
        let mut names = Vec::new();
        for pair in table()?.named_children() {
            let value = Some(pair).filter(|pair| pair.is(k.pair))?.child(f.value);
            names.extend(action_names(index, value, depth + 1)?);
        }
        return Some(names).filter(|names| !names.is_empty());
    }
    None
}

/// The names that a name can hold: what it is declared with and what it is given, or what a parameter is without an argument.
///
// port: src/extractors/plugins/javascript/vuex.ts#valuesOfName@4e0ed7c20316
fn values_of_name<'t>(index: &Index<'t>, name: Node<'t>, depth: u32) -> Names {
    let (k, f) = (kinds(), fields());
    let is_it = |node: Node, field: u16| node.text_of(field) == Some(name.text());
    if let Some(value) = declared_value(index, name) {
        let mut names = action_names(index, Some(value), depth + 1)?;
        let given = scopes_of(name).next().into_iter().flat_map(|scope| index.below(scope, k.assignment_expression));
        for assignment in given.filter(|assignment| is_it(*assignment, f.left)) {
            names.extend(action_names(index, assignment.child(f.right), depth + 1)?);
        }
        return Some(names);
    }
    let parameters = scopes_of(name).filter_map(|scope| scope.child(f.parameters)).flat_map(Node::named_children);
    let mut patterns = parameters.map(|parameter| parameter.child(f.pattern).unwrap_or(parameter));
    let with_default = patterns.find(|pattern| pattern.is(k.assignment_pattern) && is_it(*pattern, f.left))?;
    action_names(index, with_default.child(f.right), depth + 1)
}

/// The longest text that is put together of others. Parts that have parts in turn can make any length.
///
// port: src/extractors/plugins/javascript/vuex.ts#LONGEST_NAME@2f2c9481a3b4
const LONGEST: usize = 1 << 24;

/// Each name of the first with each of the second behind it. Nothing for too many of them.
///
// port: src/extractors/plugins/javascript/vuex.ts#joinedNames@93b756fce6e6
fn joined(before: &[String], behind: &[String]) -> Option<Vec<String>> {
    let longest = |names: &[String]| names.iter().map(String::len).max().unwrap_or_default();
    let fits = before.len() * behind.len() <= MAX_NAMES && longest(before) + longest(behind) <= LONGEST;
    fits.then(|| before.iter().flat_map(|start| behind.iter().map(move |end| [start.as_str(), end].concat())).collect())
}

/// A part of a name that the file does not declare, as `${types.LOAD}`: who joins the project may know it. Nothing for a name
/// of a function around, and for `this` and `props`.
///
/// `/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/` is asked of the text.
///
// port: src/extractors/plugins/javascript/vuex.ts#holeOf@817b2312fb58
fn hole_of<'t>(index: &Index<'t>, node: Node<'t>) -> Option<Vec<String>> {
    let text = node.text();
    let head = text.split('.').next().unwrap_or(text);
    if !is_dotted(text) || matches!(head, "this" | "props" | "undefined") {
        return None;
    }
    let is_bound = |scope: Node<'t>| index.scoped_declarations().contains_key(&(scope.index(), head)) || takes(scope, head);
    (!scopes_of(node).any(is_bound)).then(|| vec![["${", text, "}"].concat()])
}

/// What a name is declared with, in the innermost scope that does. Nothing where the scope declares it twice.
///
// port: src/extractors/plugins/javascript/vuex.ts#declaredValue@c2fa4d3edea9
fn declared_value<'t>(index: &Index<'t>, name: Node<'t>) -> Option<Node<'t>> {
    for scope in scopes_of(name) {
        if let Some(declared) = index.scoped_declarations().get(&(scope.index(), name.text())) {
            return declared.and_then(|declaration| declaration.child(fields().value));
        }
        if takes(scope, name.text()) {
            return None;
        }
    }
    None
}

/// The declaration of each name in the scope that it stands in, by the node of the scope. Nothing for one of several.
pub type ScopedDeclarations<'t> = LookupMap<(usize, &'t str), Option<Node<'t>>>;

pub fn scoped_declarations<'t>(index: &Index<'t>) -> ScopedDeclarations<'t> {
    let mut declarations = ScopedDeclarations::new();
    for declaration in index.of(kinds().variable_declarator) {
        if let Some((name, scope)) = declaration.text_of(fields().name).zip(scopes_of(declaration).next()) {
            declarations.entry((scope.index(), name)).and_modify(|one| *one = None).or_insert(Some(declaration));
        }
    }
    declarations
}

/// Whether a function has a word among its parameters.
fn takes(scope: Node<'_>, word: &str) -> bool {
    let (k, f) = (kinds(), fields());
    let parameters = scope.text_of(f.parameters).or_else(|| scope.text_of(f.parameter)).filter(|_| !scope.is(k.program));
    parameters.is_some_and(|parameters| js_regex!(r"[\w$]+", "g").match_all(parameters).into_iter().any(|found| found.as_str() == word))
}

/// The functions around a node and the file, the innermost first.
///
// port: src/extractors/plugins/javascript/vuex.ts#scopeOf@2589a552b2a3
// port: src/extractors/plugins/javascript/vuex.ts#SCOPE_NODES@479ecaae4810
fn scopes_of(node: Node<'_>) -> impl Iterator<Item = Node<'_>> {
    let k = kinds();
    let scopes = [
        k.function_declaration,
        k.generator_function_declaration,
        k.function_expression,
        k.generator_function,
        k.arrow_function,
        k.method_definition,
        k.program,
    ];
    node.around().filter(move |around| around.is_one_of(&scopes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn modules(text: &str) -> Vec<String> {
        let told = |of: StoreModule| format!("{} {} {}", of.name, of.reference, of.line);
        with_tree(text, |index| extract_store_modules(index).into_iter().map(told).collect())
    }

    fn key(text: &str) -> Option<String> {
        with_tree(text, |index| {
            let is_dispatch = |call: &Node| call.text_of(fields().function) == Some("dispatch");
            let call = index.of(kinds().call_expression).find(is_dispatch).expect("a dispatch");
            let given: Vec<Node> = call.child(fields().arguments).into_iter().flat_map(Node::named_children).collect();
            dispatch_key_of_args(index, &given).map(Text::into_owned)
        })
    }

    #[test]
    fn a_store_names_its_modules() {
        assert_eq!(modules("export default createStore({\n modules: { clubs, 'cars': carStore, a: { b }, '': c } })"), ["clubs clubs 2", "cars carStore 2"]);
        assert_eq!(modules("new Vuex.Store ({ 'modules': { clubs } })"), ["clubs clubs 1"]);
        assert_eq!(modules("export default { namespaced, modules: { clubs } }"), ["clubs clubs 1"]);
        assert_eq!(modules("export default { state: {}, getters, modules: { clubs } }"), ["clubs clubs 1"]);
        assert_eq!(modules("build({ state, modules: { clubs } }); new Garage({ modules: { clubs }, actions }); createStore({ modules: clubs })"), [""; 0]);
    }

    #[test]
    fn a_dispatch_names_its_action() {
        assert_eq!(key("dispatch('clubs/load', 1)").as_deref(), Some("clubs/load"));
        assert_eq!(key("dispatch(('load'), 1, { root: true })").as_deref(), Some("/load"));
        assert_eq!(key("dispatch('load', 1, { root: false })").as_deref(), Some("load"));
        assert_eq!(key("dispatch('')"), None);
        assert_eq!(key("dispatch(load)"), None);
        assert_eq!(key("dispatch()"), None);
    }

    #[test]
    fn a_name_of_words_is_each_that_it_can_be() {
        assert_eq!(key("const a = b ? 'save' : 'add'; dispatch(`clubs/${a}`)").as_deref(), Some("clubs/save|clubs/add"));
        assert_eq!(key("let a = 'add'; if (b) a = 'save'; dispatch('clubs/' + a)").as_deref(), Some("clubs/add|clubs/save"));
        assert_eq!(key("dispatch(`clubs/${draft ?? 'save'}`)").as_deref(), Some("clubs/${draft}|clubs/save"));
        assert_eq!(key("function go(b, a = 'save') { dispatch(a || 'save') }").as_deref(), Some("save"));
        assert_eq!(key("const A = { add: 'clubs/add', 'save': 'clubs/save' }; dispatch(A.save)").as_deref(), Some("clubs/save"));
        assert_eq!(key("const A = { add: 'clubs/add', 'save': 'clubs/save' }; dispatch(A[b])").as_deref(), Some("clubs/add|clubs/save"));
        assert_eq!(key("const A = { add: 'clubs/add', ...B }; dispatch(A[b])"), None);
        assert_eq!(key("const a = b ? 'c' : 'd'; dispatch(`${a}${a}${a}`)"), None);
        assert_eq!(key("dispatch('a' - 'b')"), None);
    }

    /// Each list names the next one 200 times, and each text holds the next one 2,000 times.
    #[test]
    fn a_name_of_very_many_words_says_nothing() {
        let list = |name: &str, entry: &str| format!("const {name} = {{ {} }}; ", format!("a: {entry}, ").repeat(200));
        let lists = ["A B[x]", "B C[x]", "C D[x]", "D 'save'"].map(|of| of.split_once(' ').map(|(name, entry)| list(name, entry)).unwrap_or_default());
        assert_eq!(key(&[&*lists.concat(), "dispatch(A[x])"].concat()), None);
        assert_eq!(key(&[&*lists.concat(), "dispatch(B[x] ?? 'save')"].concat()), None);
        assert_eq!(key("const A = { a: B[x], b: B[y] }; const B = { a: 'save', b: 'add' }; dispatch(A[x])").as_deref(), Some("save|add"));
        let text = |name: &str, part: &str| format!("const {name} = `{}`; ", part.repeat(2_000));
        assert_eq!(key(&[&*text("a", "${b}"), &*text("b", "a long name"), "dispatch(`${a}`)"].concat()), None);
    }

    /// Each of 1,000 dispatches names a variable that is given as many values.
    #[test]
    fn a_name_that_many_dispatches_share_is_read_once() {
        let gives: String = (0..1_000).map(|n| format!("a = 'y' + b{n}; dispatch('club/' + a); const b{n} = 'q';\n")).collect();
        with_tree(&format!("function go() {{ let a = 'x'; {gives} }}"), |index| {
            for call in index.of(kinds().call_expression) {
                let given = call.child(fields().arguments).and_then(|given| given.named_child(0)).expect("a name");
                assert_eq!(dispatch_key_of_args(index, &[given]), None);
            }
        });
    }

    #[test]
    fn a_part_that_the_file_does_not_declare_is_a_hole() {
        assert_eq!(key("dispatch('clubs/' + types.LOAD)").as_deref(), Some("clubs/${types.LOAD}"));
        assert_eq!(key("dispatch('clubs/' + this.name)"), None);
        assert_eq!(key("dispatch('clubs/' + types?.LOAD)"), None);
        assert_eq!(key("const go = (kind) => dispatch('clubs/' + kind.name)"), None);
        assert_eq!(key("const go = kind => dispatch('clubs/' + kind)"), None);
        assert_eq!(key("var a = 'b', a = 'c'; dispatch('clubs/' + a)"), None);
        assert_eq!(key("const a = 'b'; function go(a) { dispatch('clubs/' + a) }"), None);
    }

    #[test]
    fn only_a_store_commits() {
        assert!(["commit", "context.commit", "ctx.commit", "this.$store.commit", "clubStore.commit"].into_iter().all(is_store_commit));
        assert!(!["repo.commit", "garage.context.commit", "commitKit"].into_iter().any(is_store_commit));
    }
}
