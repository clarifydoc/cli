//! The cases of a test. Each is a function of its own, whichever runs it, and never what the module does when it is loaded.

use file_core::docs::one_spaced;
use file_tree::Node;
use js_regex::js_regex;

use crate::index::{Index, Skip};
use crate::records::{Function, TestCase, Text};
use crate::shared::node_helpers::{given, unquoted};
use crate::syntax::{fields, kinds, Steps};

/// Makes the function of a case: its name, its node, and what is none of its own.
pub type BuildCase<'b, 't> = &'b dyn Fn(Text<'t>, Node<'t>, Skip<'_, 't>) -> Function<'t>;

/// The functions by which a test states its groups and its cases.
///
// port: src/extractors/plugins/javascript/test-cases.ts#TEST_REGISTRATION@84197c639c89
#[rustfmt::skip]
pub fn registers_test(name: &str) -> bool {
    matches!(
        name,
        "describe" | "it" | "test" | "suite" | "context" | "beforeEach" | "afterEach" | "beforeAll" | "afterAll" | "before" | "after"
            | "fdescribe" | "xdescribe" | "fit" | "xit"
    )
}

/// A call that states a group, a case or what runs around them.
struct Registration<'t> {
    call: Node<'t>,
    /// The function that it is given.
    callback: Node<'t>,
    kind: &'static str,
    title: Text<'t>,
}

/// The functions that a file gives to a runner of tests, each named by the titles around it and its own: `league › builds`.
/// A group has the calls of its own body, without those of the cases in it.
///
// port: src/extractors/plugins/javascript/test-cases.ts#testCaseFunctions@b544070ea203
pub fn test_case_functions<'t>(index: &Index<'t>, build: BuildCase<'_, 't>) -> Vec<Function<'t>> {
    let mut functions = Vec::new();
    // port: src/extractors/plugins/javascript/test-cases.ts#GATE@cdbd81569481
    if !js_regex!(r"(?<![\w$.])(?:describe|it|test|suite|context|fdescribe|xdescribe|fit|xit)(?:\.\w+)*\s*\(").test(index.text) {
        return functions;
    }
    // The body of a callback is read once: what is registered in it has a function of its own.
    let is_own_function = |node: Node<'t>| {
        let call = node.parent().filter(|parent| is_function(node) && parent.is(kinds().arguments)).and_then(Node::parent);
        call.and_then(registered).is_some_and(|registration| registration.callback == node)
    };
    // The calls around the one that is looked at, the outermost first.
    let mut around: Vec<Registration> = Vec::new();
    for call in index.of(kinds().call_expression) {
        while around.pop_if(|outer| outer.call.end_index() <= call.index()).is_some() {}
        // What such a call has besides its function, a title or a table of cases, registers nothing.
        let is_in_callback = |outer: &Registration| outer.callback.index() < call.index() && call.index() < outer.callback.end_index();
        if !around.last().is_none_or(is_in_callback) {
            continue;
        }
        let Some(registration) = registered(call) else { continue };
        let path: Vec<Text> = around.iter().map(|outer| outer.title.clone()).collect();
        // `::` stands between a file and a name.
        let name = [&path[..], std::slice::from_ref(&registration.title)].concat().join(" \u{203a} ").replace("::", ":");
        let mut function = build(name.into(), registration.callback, Some(&is_own_function));
        function.test_case = Some(TestCase { title: registration.title.clone(), path, kind: registration.kind });
        function.calls.retain(|call| !registers_test(call.name.split('.').next().unwrap_or_default()));
        function.calls.forget_held();
        functions.push(function);
        around.push(registration);
    }
    functions
}

/// What a call registers, if it does.
fn registered(call: Node<'_>) -> Option<Registration<'_>> {
    let f = fields();
    let name = registration_name(call.child(f.function)?)?;
    let arguments = || given(call).filter(|node| !node.is(kinds().comment));
    let callback = arguments().find(|node| is_function(*node))?;
    let kind = match name {
        // port: src/extractors/plugins/javascript/test-cases.ts#SUITES@afc043fe7f0a
        "describe" | "suite" | "context" | "fdescribe" | "xdescribe" => "suite",
        // port: src/extractors/plugins/javascript/test-cases.ts#HOOKS@7b2226a9a60d
        "beforeEach" | "afterEach" | "beforeAll" | "afterAll" | "before" | "after" => "hook",
        _ => "case",
    };
    let title = if kind == "hook" { name.into() } else { title_of(arguments().next().filter(|first| *first != callback)?)? };
    Some(Registration { call, callback, kind, title })
}

/// `it` of `it`, of `it.only` and of `it.skip.each(table)`.
///
// port: src/extractors/plugins/javascript/test-cases.ts#registrationName@7bd4c927b04d
fn registration_name(callee: Node<'_>) -> Option<&str> {
    let (k, f) = (kinds(), fields());
    let mut at = if callee.is(k.call_expression) { callee.child_of(f.function, k.member_expression)? } else { callee };
    while at.is(k.member_expression) {
        // port: src/extractors/plugins/javascript/test-cases.ts#MODIFIERS@a42436183e0e
        let is_kept =
            matches!(at.text_of(f.property)?, "only" | "skip" | "todo" | "concurrent" | "sequential" | "fails" | "each" | "failing" | "runIf" | "skipIf");
        at = at.child(f.object).filter(|_| is_kept)?;
    }
    (at.is(k.identifier) && registers_test(at.text())).then(|| at.text())
}

/// The title as it is written: the text of a string, or the name of what holds it.
///
// port: src/extractors/plugins/javascript/test-cases.ts#titleOf@b3f8558b6761
fn title_of(argument: Node<'_>) -> Option<Text<'_>> {
    let k = kinds();
    if argument.is_one_of(&[k.string, k.template_string]) {
        return Some(one_spaced(unquoted(argument.text()))).filter(|title| !title.is_empty());
    }
    argument.is_one_of(&[k.identifier, k.member_expression]).then(|| argument.text().into())
}

// port: src/extractors/plugins/javascript/test-cases.ts#isFunction@791ac3538f96
fn is_function(node: Node) -> bool {
    node.is_one_of(&[kinds().arrow_function, kinds().function_expression])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::functions_classes::reader::parse_js_arrow_or_expr;
    use crate::testkit::with_tree;

    /// Each function of a test as `kind name: its calls`.
    fn read(text: &str) -> Vec<String> {
        with_tree(text, |index| {
            let functions = test_case_functions(index, &|name, node, skip| parse_js_arrow_or_expr(index, name, node, false, skip));
            let calls = |function: &Function| function.calls.iter().map(|call| call.name.to_string()).collect::<Vec<_>>().join(" ");
            functions.iter().map(|function| format!("{} {}: {}", function.test_case.as_ref().unwrap().kind, function.name, calls(function))).collect()
        })
    }

    #[test]
    fn a_case_is_a_function_named_by_the_titles_around_it() {
        let text = "describe('the  league', () => {
            const clubs = load();
            beforeEach(function () { reset(); });
            describe(Club.name, () => { it(`ranks ${club}`, async () => { rank(); expect(clubs); }); });
            it.only('a::b', () => draw());
        });
        test('kicks', () => { kick(); });";
        assert_eq!(
            read(text),
            [
                "suite the league: load",
                "hook the league \u{203a} beforeEach: reset",
                "suite the league \u{203a} Club.name: ",
                "case the league \u{203a} Club.name \u{203a} ranks ${club}: rank expect clubs",
                "case the league \u{203a} a:b: draw",
                "case kicks: kick",
            ]
        );
        with_tree("describe('a', () => { it('b::c', () => {}) })", |index| {
            let functions = test_case_functions(index, &|name, node, skip| parse_js_arrow_or_expr(index, name, node, false, skip));
            let case = functions[1].test_case.as_ref().unwrap();
            assert_eq!((&*case.title, &case.path[..]), ("b::c", &[Text::from("a")][..]));
        });
    }

    #[test]
    fn a_table_of_cases_belongs_to_what_stands_around_it() {
        let text = "suite('league', () => { it.each([clubs(), it('x', () => {})])('adds %i', () => { add(); }); test.each`a ${b()}`('c', () => {}); });";
        assert_eq!(read(text), ["suite league: clubs b", "case league \u{203a} adds %i: add", "case league \u{203a} c: "]);
    }

    #[test]
    fn a_case_has_no_call_that_only_a_type_would_bring_back() {
        with_tree("it('kicks', () => { const club = load(); club.json(); club.kick(); })", |index| {
            let mut functions = test_case_functions(index, &|name, node, skip| parse_js_arrow_or_expr(index, name, node, false, skip));
            functions[0].calls.restore(|_| true);
            assert_eq!(functions[0].calls.iter().map(|call| &*call.name).collect::<Vec<_>>(), ["load", "club.kick"]);
        });
    }

    #[test]
    fn what_registers_no_function_is_none() {
        for text in [
            "it('kicks', kick)",
            "it(() => {})",
            "it('', () => {})",
            "it(title(), () => {})",
            "it.of('kicks', () => {})",
            "club.it('kicks', () => {}); it(1)",
            "it.each(table)(rows)('kicks', () => {})",
            "/it/.test('kicks', () => {})",
            "beforeEach(() => {})",
        ] {
            assert_eq!(read(text), [""; 0], "{text}");
        }
        assert_eq!(read("wrap(() => { it(/* c */ 'kicks', { timeout: 1 }, () => {}); })"), ["case kicks: "]);
    }
}
