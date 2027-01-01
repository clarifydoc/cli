//! Modules that are loaded where they are used, and the functions of a file that load one.

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::{is_space, last_units, trim_end};

use crate::block_scope::NameSet;
use crate::imports_exports::source_of_require;
use crate::index::Index;
use crate::mentions::places_of;
use crate::records::Text;
use crate::shared::node_helpers::{first_given, parts_of, unquoted};
use crate::syntax::{fields, kinds, Steps};

/// The functions of a file that load a module, by their names, each with the path of the module.
pub type Loaders<'t> = LookupMap<&'t str, &'t str>;

/// Whether a call is `import(…)`.
pub fn is_import_call(node: Node) -> bool {
    node.is(kinds().call_expression) && node.child_of(fields().function, kinds().import).is_some()
}

/// The path of the module that an expression is: `await import("./x")`, `import("./x")`, `require("./x")`, and
/// `await loadClub()` where `loadClub` is one of the file's loaders.
///
// port: src/extractors/plugins/javascript/loaded-members.ts#loadedSource@4dff00631184
fn loaded_source<'t>(index: &Index<'t>, node: Node<'t>) -> Option<&'t str> {
    let (k, f) = (kinds(), fields());
    let mut node = node;
    let mut is_awaited = false;
    while node.is_one_of(&[k.parenthesized_expression, k.await_expression]) {
        is_awaited |= node.is(k.await_expression);
        node = node.named_child(0)?;
    }
    if !node.is(k.call_expression) {
        return None;
    }
    if is_import_call(node) {
        return literal_import(node);
    }
    // What the loader promised is the module. A call that nobody awaits is the promise.
    if let Some(callee) = node.child_of(f.function, k.identifier).filter(|_| is_awaited && has_no_arguments(node)) {
        return index.module_loaders().get(callee.text()).copied();
    }
    source_of_require(node)
}

/// What a call stands in, with its value awaited or not.
pub fn user_of(call: Node<'_>) -> Option<Node<'_>> {
    call.around().find(|node| !node.is_one_of(&[kinds().parenthesized_expression, kinds().await_expression]))
}

/// Whether a call has brackets with nothing in them.
pub fn has_no_arguments(call: Node) -> bool {
    call.child(fields().arguments).is_some_and(|arguments| arguments.named_child(0).is_none())
}

/// The path of `import("./x")`.
///
// port: src/extractors/plugins/javascript/loaded-members.ts#literalImport@149e7fc68bb5
fn literal_import(call: Node<'_>) -> Option<&str> {
    let path = first_given(call)?;
    path.is(kinds().string).then(|| unquoted(path.text()))
}

// port: src/extractors/plugins/javascript/loaded-members.ts#LOADER_FUNCTIONS@75c8c44971d8
fn may_load(node: Node) -> bool {
    node.is_one_of(&[kinds().arrow_function, kinds().function_expression, kinds().function_declaration])
}

// port: src/extractors/plugins/javascript/loaded-members.ts#NESTED_SCOPES@8197a63a566c
fn is_nested_scope(node: Node) -> bool {
    let k = kinds();
    may_load(node) || node.is_one_of(&[k.generator_function, k.generator_function_declaration, k.method_definition, k.class_body])
}

/// The path of the module that a value loads: `import("./x")`, awaited too, or what is filled with it (`cached ??= import("./x")`,
/// `cached || (cached = import("./x"))`).
///
// port: src/extractors/plugins/javascript/loaded-members.ts#loadedModuleOf@03a76c6ed9ab
fn loaded_module(value: Node<'_>) -> Option<&str> {
    let (k, f) = (kinds(), fields());
    let mut node = value;
    loop {
        while node.is_one_of(&[k.parenthesized_expression, k.await_expression]) {
            node = parts_of(node).next()?;
        }
        if node.is(k.call_expression) {
            return literal_import(node).filter(|_| is_import_call(node));
        }
        let sign = node.text_of(f.operator).unwrap_or_default();
        let is_filled = node.is(k.assignment_expression)
            || (node.is(k.augmented_assignment_expression) && matches!(sign, "=" | "??=" | "||="))
            || (node.is(k.binary_expression) && matches!(sign, "??" | "||") && node.child_of(f.left, k.identifier).is_some());
        if !is_filled {
            return None;
        }
        node = node.child(f.right)?;
    }
}

/// The path of the module that every `return` of a function gives. A body that is an expression is its one `return`.
///
// port: src/extractors/plugins/javascript/loaded-members.ts#returnedModule@f0dce8f83111
fn returned_module(function: Node<'_>) -> Option<&str> {
    let k = kinds();
    let body = function.child(fields().body)?;
    if !body.is(k.statement_block) {
        return loaded_module(body);
    }
    let mut found = None;
    let mut nodes = body.and_below();
    while let Some(node) = nodes.next() {
        if is_nested_scope(node) {
            nodes.pass(node);
        } else if node.is(k.return_statement) {
            let source = loaded_module(parts_of(node).next()?)?;
            if *found.get_or_insert(source) != source {
                return None;
            }
            nodes.pass(node);
        }
    }
    found
}

/// The function around a call of `import`, with its name: that of its declaration, or of the `const` that it is the value of.
fn loader_of<'t>(call: Node<'t>) -> Option<(&'t str, Node<'t>)> {
    let function = call.around().find(|node| is_nested_scope(*node)).filter(|scope| may_load(*scope))?;
    let holder =
        if function.is(kinds().function_declaration) { function } else { function.parent().filter(|parent| parent.is(kinds().variable_declarator))? };
    Some((holder.child_of(fields().name, kinds().identifier)?.text(), function))
}

/// The functions whose result is a module that a path in quotes names: `const loadClub = () => import("./club")`,
/// `async function loadClub() { return import("./club"); }`. A name of two different ones is none.
///
// port: src/extractors/plugins/javascript/loaded-members.ts#moduleLoaders@1c00d124e073
pub fn module_loaders<'t>(index: &Index<'t>) -> Loaders<'t> {
    let mut loaders = Loaders::new();
    let mut undecided = LookupSet::new();
    if !index.text.contains("import(") {
        return loaders;
    }
    for call in index.of(kinds().call_expression).filter(|node| is_import_call(*node)) {
        let named = loader_of(call).and_then(|(name, function)| Some((name, returned_module(function)?)));
        let Some((name, source)) = named.filter(|(name, _)| !undecided.contains(name)) else { continue };
        if loaders.get(name).is_some_and(|known| *known != source) {
            loaders.remove(name);
            undecided.insert(name);
        } else {
            loaders.insert(name, source);
        }
    }
    loaders
}

/// A call of a member of a module that is loaded there.
pub struct LoadedMember<'t> {
    pub source: Text<'t>,
    pub name: Text<'t>,
}

/// A call right on a module that is loaded there: `(await import("./rules")).promote()`, `require("./rules").promote()`.
///
// port: src/extractors/plugins/javascript/loaded-members.ts#loadedMemberCall@e7eef5e2ca35
pub fn loaded_member_call<'t>(index: &Index<'t>, call: Node<'t>) -> Option<LoadedMember<'t>> {
    let (k, f) = (kinds(), fields());
    // `new (await import("./club")).Squad(…)` makes an instance of the module's class.
    let called = if call.is(k.new_expression) { f.constructor } else { f.function };
    let callee = call.child_of(called, k.member_expression).filter(|_| call.is_one_of(&[k.call_expression, k.new_expression]))?;
    let object = callee.child(f.object)?;
    let source = loaded_source(index, object).filter(|source| !source.is_empty())?;
    let name = callee.child_of(f.property, k.property_identifier)?.text();
    // `import(…).then(…)` is of the promise.
    (!is_import_call(object) || name != "then").then(|| LoadedMember { source: source.into(), name: name.into() })
}

/// The path of an `import("./x")` whose module is used for its default export: it is what a function gives
/// (`() => import("./ClubPage.vue")`), or it is read there (`(await import("./x")).default`).
///
// port: src/extractors/plugins/javascript/loaded-members.ts#loadedDefaultSource@c8d8e7c3d25c
pub fn loaded_default_source<'t>(call: Node<'t>) -> Option<Text<'t>> {
    let k = kinds();
    let source = literal_import(call)?;
    let user = user_of(call)?;
    let is_read = user.is(k.member_expression) && user.text_of(fields().property) == Some("default");
    (is_read || user.is_one_of(&[k.arrow_function, k.return_statement])).then_some(source.into())
}

/// Whether an `import("./x")` is the body of a loader that the file only awaits for its members
/// (`const rules = () => import("./rules"); (await rules()).promote()`). One that is handed on as it is
/// (`component: loadClub`) loads the module for its default export too.
///
// port: src/extractors/plugins/javascript/loaded-members.ts#isMemberLoaderBody@9a66d85bfe0d
pub fn is_member_loader_body<'t>(index: &Index<'t>, call: Node<'t>) -> bool {
    loader_of(call).is_some_and(|(name, _)| index.member_loaders().contains(name))
}

/// The loaders of a file that it only awaits for the members of their module.
///
// port: src/extractors/plugins/javascript/loaded-members.ts#memberLoaders@9fdb76ce7abb
pub fn member_loaders<'t>(index: &Index<'t>) -> NameSet<'t> {
    let mut known = NameSet::default();
    let calls = index.of(kinds().call_expression).filter(|node| is_import_call(*node));
    let names: Vec<&str> = calls.filter_map(loader_of).map(|(name, _)| name).filter(|name| known.insert(*name)).collect();
    let mentions = places_of(index.text, names.iter().copied());
    names.into_iter().filter(|name| mentions.get(name).is_some_and(|places| is_awaited_for_members(index.text, name, places))).collect()
}

// port: src/extractors/plugins/javascript/loaded-members.ts#isAwaitedForMembers@297e4354222a
fn is_awaited_for_members(text: &str, name: &str, places: &[usize]) -> bool {
    let searched = js_regex::Text::from(text);
    let mentions = || places.iter().filter(|at| !text[..**at].ends_with('.')).map(|at| (&text[..*at], at + name.len()));
    let is_awaited = |before: &str| before.ends_with(is_space) && trim_end(before).ends_with("await");
    let is_called = |end: usize| js_regex!(r"\s*\(\s*\)", "y").exec(searched, end).is_some();
    let is_followed = |end: usize| js_regex!(r"\s*\(\s*\)\s*\.then\b", "y").exec(searched, end).is_some();
    let is_default = |end: usize| js_regex!(r"\s*\(\s*\)\s*\)\s*\.default\b", "y").exec(searched, end).is_some();
    if mentions().any(|(before, end)| is_awaited(before) && is_default(end)) {
        return false;
    }
    if !mentions().any(|(before, end)| is_followed(end) || (is_awaited(before) && is_called(end))) {
        return false;
    }
    // Every other mention but a declaration hands the loader on.
    mentions().all(|(before, end)| {
        let before = last_units(before, 12);
        js_regex!(r"(?:const|let|var|function)\s+$").test(before) || is_followed(end) || (is_called(end) && is_awaited(before))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{at, with_tree};

    fn imports<R>(text: &str, ask: impl for<'t> Fn(&Index<'t>, Node<'t>) -> R) -> Vec<R> {
        with_tree(text, |index| index.tree.nodes().filter(|node| is_import_call(*node)).map(|call| ask(index, call)).collect())
    }

    #[test]
    fn a_function_loads_one_module() {
        for (text, name, source) in [
            ("const a = () => import('./a')", "a", Some("./a")),
            ("async function b() { if (c) return cached ??= import('./b'); return await (cached || (cached = import('./b'))); }", "b", Some("./b")),
            ("function c() { return import('./c'); return import('./d'); }", "c", None),
            ("function c() { import('./c'); }", "c", None),
            ("function c() { const d = () => import('./d'); return import('./c'); }", "d", Some("./d")),
            ("function c() { const d = () => import('./d'); return import('./c'); }", "c", Some("./c")),
            ("function c() { return import('./c'); return; }", "c", None),
            ("const e = () => import('./e'); { const e = () => import('./f'); }", "e", None),
            ("const g = (path) => import(path)", "g", None),
            ("const h = () => cached += import('./h')", "h", None),
        ] {
            with_tree(text, |index| assert_eq!(index.module_loaders().get(name).copied(), source, "{text}"));
        }
    }

    #[test]
    fn a_member_is_called_on_a_module_that_is_loaded_there() {
        let loader = "const load = () => import('./club');";
        for (call, answer) in [
            ("(await import('./rules')).promote()", Some(("./rules", "promote"))),
            ("require('./rules').promote()", Some(("./rules", "promote"))),
            ("(await load()).promote()", Some(("./club", "promote"))),
            ("new (await import('./club')).Squad()", Some(("./club", "Squad"))),
            ("import('./rules').then()", None),
            ("load().promote()", None),
            ("(await load(1)).promote()", None),
            ("club.promote()", None),
        ] {
            with_tree(&format!("{loader} {call}"), |index| {
                let member = loaded_member_call(index, at(index, call));
                assert_eq!(member.as_ref().map(|member| (&*member.source, &*member.name)), answer, "{call}");
            });
        }
    }

    #[test]
    fn a_module_is_loaded_for_its_default() {
        let read = |text| imports(text, |_, call| loaded_default_source(call).map(Text::into_owned));
        assert_eq!(read("const a = () => import('./a'); (await import('./b')).default")[..], [Some("./a".into()), Some("./b".into())]);
        assert_eq!(read("const { a } = await import('./a'); import('./b').then(run); () => import(path)")[..], [None, None, None]);
    }

    #[test]
    fn a_loader_is_awaited_for_its_members_alone() {
        let read = |rest: &str| imports(&format!("const club = () => import('./match'); {rest}"), is_member_loader_body);
        assert_eq!((read("(await club()).kick()"), read("club().then((c) => c.kick())")), (vec![true], vec![true]));
        for rest in ["(await club()).default", "", "run(club); await club()", "(await club()).kick(); club()", "club.club()"] {
            assert_eq!(read(rest), [false], "{rest}");
        }
        // Twelve characters before the name are looked at, and more white space than that hides the word.
        assert_eq!(read("(await          club()).kick()"), [false]);
        assert_eq!(imports("const club = { load() { return import('./match'); } }; await club()", is_member_loader_body), [false]);
    }
}
