//! The function that a binding runs when a call was handed it: a wrapper of the language's libraries, or one of the project.

use file_tree::Node;
use js_regex::js_regex;

use crate::commonjs_exports::common_js_export;
use crate::index::Index;
use crate::mentions::mentions;
use crate::records::Text;
use crate::syntax::{fields, kinds, Steps};

/// Whether a node is a function that stands where a value does. One without a name runs on behalf of the function around it.
///
// port: src/extractors/plugins/javascript/wrapped-functions.ts#FUNCTION_EXPRESSIONS@abc52f5e76ab
pub fn is_function_expression(node: Node) -> bool {
    node.is_one_of(&[kinds().arrow_function, kinds().function_expression])
}

/// Wrappers that give back the function they are given, remembered, delayed, watched or with a reference: `memo(Crest)`. One
/// that is a member counts by its last name (`React.memo`).
///
// port: src/extractors/plugins/javascript/wrapped-functions.ts#IDENTITY_WRAPPERS@4c87f373c52e
fn gives_it_back(wrapper: &str) -> bool {
    runs_unchanged(wrapper) || matches!(wrapper, "memo" | "forwardRef" | "observer")
}

/// Those of them that run a function unchanged, later or less often, and none of a component.
///
// port: src/extractors/plugins/javascript/wrapped-functions.ts#CALLBACK_WRAPPERS@cc8b4315dc15
fn runs_unchanged(wrapper: &str) -> bool {
    matches!(wrapper, "useCallback" | "useEvent" | "useEffectEvent" | "useMemoizedFn" | "debounce" | "throttle" | "useDebounceFn" | "useThrottleFn")
}

/// Wrappers whose binding runs the function they are given last: `createAsyncThunk("clubs/load", async () => …)`.
///
// port: src/extractors/plugins/javascript/wrapped-functions.ts#BODY_LAST_WRAPPERS@e15c5d083442
const BODY_LAST: &str = "createAsyncThunk";

/// The first named child of the arguments of a call.
fn first_argument(call: Node<'_>) -> Option<Node<'_>> {
    call.child(fields().arguments)?.named_child(0)
}

/// The function that a wrapper is given by its name (`useDebounceFn(applySearch, 300)`): the binding is a function whose one
/// call is that name.
///
// port: src/extractors/plugins/javascript/wrapped-functions.ts#wrappedCalleeName@b534687e2b4f
pub fn wrapped_callee_name<'t>(_: &Index<'t>, value: Node<'t>) -> Option<Text<'t>> {
    let k = kinds();
    if !value.is(k.call_expression) || !wrapper_name(value).is_some_and(runs_unchanged) {
        return None;
    }
    let first = first_argument(value)?;
    let is_path = || js_regex!(r"^[\w$]+(?:\.[\w$]+)+$").test(first.text());
    (first.is(k.identifier) || (first.is(k.member_expression) && is_path())).then(|| first.text().into())
}

/// The wrapper that a call is: the name of what it calls, or the last one of a member.
///
// port: src/extractors/plugins/javascript/wrapped-functions.ts#wrapperName@653ce85a5ce2
fn wrapper_name(call: Node<'_>) -> Option<&str> {
    let callee = call.child(fields().function)?;
    if callee.is(kinds().identifier) {
        Some(callee.text())
    } else if callee.is(kinds().member_expression) {
        callee.text_of(fields().property)
    } else {
        None
    }
}

/// The function that a wrapper is given, through others in it too (`memo(forwardRef((props, ref) => …))`), or one that is only
/// in parentheses or typed (`(async () => …) satisfies PageLoad`).
///
// port: src/extractors/plugins/javascript/wrapped-functions.ts#wrappedFunction@4f2054210a51
pub fn wrapped_function<'t>(index: &Index<'t>, value: Node<'t>) -> Option<Node<'t>> {
    /// So many wrappers stand in one another at most.
    const DEEPEST: usize = 3;
    let mut value = value;
    for depth in 0..=DEEPEST {
        let inner = peel_types(index, value, None);
        if inner != value && is_function_expression(inner) {
            return Some(inner);
        }
        if !value.is(kinds().call_expression) {
            return None;
        }
        let name = wrapper_name(value)?;
        let arguments = value.child(fields().arguments);
        if name == BODY_LAST {
            return arguments?.named_children().filter(|argument| is_function_expression(*argument)).last();
        }
        let first = arguments.filter(|_| gives_it_back(name))?.named_child(0)?;
        if is_function_expression(first) {
            return Some(first);
        }
        if !first.is(kinds().call_expression) || depth == DEEPEST {
            return None;
        }
        value = first;
    }
    None
}

/// `withRouter(Garage)`, `withStyles(styles)`: a call that wraps a component where the capital letter tells it from a style.
///
// port: src/extractors/plugins/javascript/wrapped-functions.ts#WITH_WRAPPER@59091995abd5
fn is_with(wrapper: &str) -> bool {
    js_regex!(r"^with[A-Z]\w*$").test(wrapper)
}

/// The component that a wrapper is handed. `connect`, `compose` and `inject` make wrappers (`connect(map)(Garage)`), so they
/// count only as what a call calls.
///
// port: src/extractors/plugins/javascript/wrapped-functions.ts#wrapperOperand@f4402ec84820
// port: src/extractors/plugins/javascript/wrapped-functions.ts#COMPONENT_WRAPPER@1ae4e9ccab67
fn wrapper_operand(call: Node<'_>) -> Option<Node<'_>> {
    let maker = call.child_of(fields().function, kinds().call_expression);
    let name = wrapper_name(maker.unwrap_or(call))?;
    let is_known = gives_it_back(name) || is_with(name) || (maker.is_some() && matches!(name, "connect" | "compose" | "inject"));
    first_argument(call).filter(|_| is_known)
}

/// What a value holds that is only in parentheses or typed: `(S)`, `S as T`, `S satisfies T`, `S!`, `<T>S`. `wrappers` are the
/// kinds that are looked through where not all of them are.
///
// port: src/extractors/plugins/javascript/wrapped-functions.ts#peelTypes@c5f96874b498
// port: src/extractors/plugins/javascript/wrapped-functions.ts#TYPE_WRAPPERS@6b702743a6e8
pub fn peel_types<'t>(_: &Index<'t>, value: Node<'t>, wrappers: Option<&[u16]>) -> Node<'t> {
    let k = kinds();
    let all = [k.parenthesized_expression, k.satisfies_expression, k.as_expression, k.type_assertion, k.non_null_expression];
    let wrappers = wrappers.unwrap_or(&all);
    let mut inner = value;
    while inner.is_one_of(wrappers) {
        // `<Crest>Club` holds its type first.
        let held = if inner.is(kinds().type_assertion) { inner.named_children().last() } else { inner.named_child(0) };
        let Some(held) = held else { break };
        inner = held;
    }
    inner
}

/// The name of what a component's wrapper wraps, for a default export of it: `memo(function Crest() {…})`, `observer(Garage)`,
/// `connect(map)(Garage)`. `alias_of` reads the value of a name that is never given another one, so a name of such a wrapper
/// leads on. A wrapper that nobody knows makes something else.
///
// port: src/extractors/plugins/javascript/wrapped-functions.ts#wrappedDefaultName@50636f086faf
pub fn wrapped_default_name<'t>(index: &Index<'t>, value: Node<'t>, alias_of: &dyn Fn(&str) -> Option<Node<'t>>) -> Option<&'t str> {
    name_of_wrapped(index, value, alias_of, 0)
}

fn name_of_wrapped<'t>(index: &Index<'t>, value: Node<'t>, alias_of: &dyn Fn(&str) -> Option<Node<'t>>, depth: usize) -> Option<&'t str> {
    let k = kinds();
    let call = Some(peel_types(index, value, None)).filter(|call| call.is(k.call_expression))?;
    let operand = peel_types(index, wrapper_operand(call)?, None);
    if operand.is(k.identifier) {
        let held = if depth < 3 { alias_of(operand.text()) } else { None };
        let through = held.and_then(|held| name_of_wrapped(index, held, alias_of, depth + 1));
        // A name in small letters is a map, a style or an action, unless it led to a component.
        return through.or_else(|| Some(operand.text()).filter(|name| name.starts_with(|c: char| c.is_ascii_uppercase())));
    }
    if operand.is(k.function_expression) {
        return operand.text_of(fields().name);
    }
    if operand.is(k.call_expression) && depth < 3 {
        name_of_wrapped(index, operand, alias_of, depth + 1)
    } else {
        None
    }
}

/// The call whose arguments a node is among.
fn call_around(node: Node<'_>) -> Option<Node<'_>> {
    node.parent().filter(|arguments| arguments.is(kinds().arguments))?.parent()
}

/// Whether a function is the one that a binding of the module names through a wrapper (`const Tyre = observer(() => …)`): it is
/// a function of its own then, and its calls are not the module's.
///
// port: src/extractors/plugins/javascript/wrapped-functions.ts#boundThroughWrapper@b628c2e06987
pub fn bound_through_wrapper<'t>(index: &Index<'t>, function: Node<'t>) -> bool {
    let (k, f) = (kinds(), fields());
    let is_call = |node: &Node| node.is(k.call_expression);
    let Some(mut call) = call_around(function).filter(is_call) else { return false };
    while let Some(outer) = call_around(call).filter(is_call) {
        call = outer;
    }
    if wrapped_function(index, call) != Some(function) {
        return false;
    }
    let Some(holder) = call.parent() else { return false };
    if holder.is(k.variable_declarator) {
        return holder.child_of(f.name, k.identifier).is_some();
    }
    holder.is(k.export_statement) && function.is(k.function_expression) && function.child(f.name).is_some()
}

/// The function that a binding of the module runs when it is handed to a wrapper of the project or of a library
/// (`export const listClubs = withAuth(async (request) => {…})`). Only one that has the shape of a handler: it is async, or it is
/// exported and has a block. One that gives an object (`create((set) => ({…}))`) is none.
///
// port: src/extractors/plugins/javascript/wrapped-functions.ts#handlerOf@e9720ce9d052
pub fn handler_of<'t>(_: &Index<'t>, value: Node<'t>, is_exported: bool) -> Option<Node<'t>> {
    let (k, f) = (kinds(), fields());
    let is_named_call = value.is(k.call_expression) && value.child_of(f.function, k.identifier).is_some();
    let first = first_argument(value).filter(|first| is_named_call && is_function_expression(*first))?;
    let is_handler = first.text().starts_with("async") || (is_exported && first.child_of(f.body, k.statement_block).is_some());
    is_handler.then_some(first)
}

/// The function that a CommonJS module runs as the value of an export: one written there, or one handed to a wrapper.
///
// port: src/extractors/plugins/javascript/wrapped-functions.ts#exportedFunction@bb8580c29186
pub fn exported_function<'t>(index: &Index<'t>, value: Node<'t>) -> Option<Node<'t>> {
    if is_function_expression(value) {
        return Some(value);
    }
    if value.is(kinds().call_expression) && wrapped_function(index, value).is_none() {
        handler_of(index, value, true)
    } else {
        None
    }
}

/// Whether a function is the handler that a binding of the module names through a wrapper: it is a function of its own then.
///
// port: src/extractors/plugins/javascript/wrapped-functions.ts#boundHandler@204c53befa69
pub fn bound_handler<'t>(index: &Index<'t>, function: Node<'t>) -> bool {
    let (k, f) = (kinds(), fields());
    let Some(call) = call_around(function).filter(|call| call.is(k.call_expression)) else { return false };
    let Some(holder) = call.parent() else { return false };
    let stands_in_program = |node: Node| node.parent().is_some_and(|parent| parent.is(k.program));
    // `export default withAuth(async (request) => …)`: the module's own function.
    if holder.is(k.export_statement) && stands_in_program(holder) {
        return wrapped_function(index, call).is_none() && handler_of(index, call, true) == Some(function);
    }
    // `module.exports = withAuth(…)`, `exports.listClubs = withAuth(…)`.
    if holder.is(k.assignment_expression) {
        let mut assignment = holder;
        while let Some(outer) = assignment.parent().filter(|outer| outer.is(k.assignment_expression)) {
            assignment = outer;
        }
        if assignment.parent().is_some_and(|statement| statement.is(k.expression_statement) && stands_in_program(statement)) {
            return common_js_export(index, Some(assignment)).is_some_and(|export| exported_function(index, export.value) == Some(function));
        }
    }
    let name = holder.child_of(f.name, k.identifier).filter(|_| holder.is(k.variable_declarator));
    let (Some(name), Some(declaration)) = (name, holder.parent()) else { return false };
    if !declaration.is_one_of(&[k.lexical_declaration, k.variable_declaration]) {
        return false;
    }
    let Some(around) = declaration.parent() else { return false };
    let is_exported = around.is(k.export_statement) && stands_in_program(around);
    if is_exported || around.is(k.program) {
        return handler_of(index, call, is_exported) == Some(function);
    }
    // In a function the binding is a handler where the markup hands its name on.
    around.is(k.statement_block) && nested_handler_of(index, call, Some(name.text())) == Some(function)
}

// port: src/extractors/plugins/javascript/wrapped-functions.ts#FUNCTION_NODES@a9230cb0db17
fn is_function(node: Node) -> bool {
    let k = kinds();
    is_function_expression(node) || node.is_one_of(&[k.function_declaration, k.generator_function, k.method_definition])
}

/// Whether the markup of a function hands a name on whole (`onClick={sellCar}`). A function in it that has a parameter of the
/// name means another binding.
///
// port: src/extractors/plugins/javascript/wrapped-functions.ts#handedToMarkup@c9082fd8a8b3
fn is_handed_to_markup(scope: Node<'_>, name: &str) -> bool {
    let (k, f) = (kinds(), fields());
    let mut nodes = scope.and_below();
    while let Some(node) = nodes.next() {
        if is_function(node) && node != scope {
            let parameters = node.child(f.parameters).or_else(|| node.child(f.parameter));
            if parameters.is_some_and(|parameters| mentions(parameters.text(), name)) {
                nodes.pass(node);
                continue;
            }
        }
        if node.is(k.jsx_expression) && node != scope {
            let mut inside = node.named_children();
            if let (Some(only), None) = (inside.next(), inside.next()) {
                if only.is(k.identifier) && only.text() == name {
                    return true;
                }
            }
        }
    }
    false
}

/// The function that a name declares in the blocks around a place: `function wrap(run) {…}`, `const wrap = (run) => …`.
///
// port: src/extractors/plugins/javascript/wrapped-functions.ts#declaredFunction@67888d7dfddb
// port: src/extractors/plugins/javascript/wrapped-functions.ts#enclosingScopes@a75aab83d027
fn declared_function<'t>(index: &Index<'t>, site: Node<'t>, name: &str) -> Option<Node<'t>> {
    let (k, f) = (kinds(), fields());
    for statement in site.around().filter(|scope| scope.is_one_of(&[k.statement_block, k.program])).flat_map(Node::named_children) {
        let declaration = if statement.is(k.export_statement) { statement.child(f.declaration) } else { Some(statement) };
        let Some(declaration) = declaration else { continue };
        if declaration.is(k.function_declaration) && declaration.text_of(f.name) == Some(name) {
            return Some(declaration);
        }
        if !declaration.is_one_of(&[k.lexical_declaration, k.variable_declaration]) {
            continue;
        }
        let of_name = |part: &Node| part.is(k.variable_declarator) && part.text_of(f.name) == Some(name);
        if let Some(declarator) = declaration.named_children().find(of_name) {
            let value = declarator.child(f.value)?;
            return if is_function_expression(value) { Some(value) } else { wrapped_function(index, value) };
        }
    }
    None
}

/// Whether a function hands back a function: one written there, or one of its own parameters.
///
// port: src/extractors/plugins/javascript/wrapped-functions.ts#returnsFunction@aefaa68bd338
fn returns_function(function: Node<'_>) -> bool {
    let (k, f) = (kinds(), fields());
    let Some(body) = function.child(f.body) else { return false };
    if is_function_expression(body) {
        return true;
    }
    if !body.is(k.statement_block) {
        return false;
    }
    let parameters = function.text_of(f.parameters).or_else(|| function.text_of(f.parameter)).unwrap_or_default();
    let mut nodes = body.and_below();
    while let Some(node) = nodes.next() {
        if is_function(node) {
            nodes.pass(node);
        } else if node.is(k.return_statement) {
            let is_one = |value: Node| is_function_expression(value) || (value.is(k.identifier) && mentions(parameters, value.text()));
            if node.named_child(0).is_some_and(is_one) {
                return true;
            }
            nodes.pass(node);
        }
    }
    false
}

/// The function that a binding inside a function names when it is handed to a wrapper of the project and the markup hands the
/// binding on whole (`const sellCar = wrap(async () => {…})`, `onClick={sellCar}`). Only a wrapper that is known to give back a
/// function counts: one of this file that does, or one of another file whose name says so. Others give values.
///
// port: src/extractors/plugins/javascript/wrapped-functions.ts#nestedHandlerOf@0639ffb4d563
// port: src/extractors/plugins/javascript/wrapped-functions.ts#IMPORTED_WRAPPER@dbb7c57ef5f4
pub fn nested_handler_of<'t>(index: &Index<'t>, value: Node<'t>, name: Option<&str>) -> Option<Node<'t>> {
    let (k, f) = (kinds(), fields());
    let name = name.filter(|name| !name.is_empty() && value.is(k.call_expression))?;
    let callee = value.child_of(f.function, k.identifier)?.text();
    let first = first_argument(value).filter(|first| is_function_expression(*first))?;
    let gives_function = match declared_function(index, value, callee) {
        Some(declared) => returns_function(declared),
        None => js_regex!(r"^(?:use)?(?:[Ww]rap|[Ww]ith|[Gg]uard)(?:[A-Z]\w*)?$").test(callee),
    };
    if !gives_function {
        return None;
    }
    let scope = value.around().find(|node| is_function_expression(*node) || node.is_one_of(&[k.function_declaration, k.program]))?;
    (!scope.is(k.program) && is_handed_to_markup(scope, name)).then_some(first)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{at, first, with_tree};

    /// The functions of a text that a binding names, as they begin.
    fn named(text: &str, asks: for<'t> fn(&Index<'t>, Node<'t>) -> bool) -> Vec<String> {
        with_tree(text, |index| {
            index.tree.nodes().filter(|node| is_function_expression(*node) && asks(index, *node)).map(|node| node.text().chars().take(14).collect()).collect()
        })
    }

    #[test]
    fn a_wrapper_gives_back_what_it_is_given() {
        let wrapped = |text: &str| with_tree(text, |index| wrapped_function(index, at(index, text)).map(|function| function.text().to_owned()));
        assert_eq!(wrapped("memo(React.forwardRef(() => 1))").as_deref(), Some("() => 1"));
        assert_eq!(wrapped("(() => 2) as Goal").as_deref(), Some("() => 2"));
        assert_eq!(wrapped("createAsyncThunk('clubs', () => 1, () => 2, {})").as_deref(), Some("() => 2"));
        assert_eq!(wrapped("memo(memo(memo(memo(() => 1))))").as_deref(), Some("() => 1"));
        assert_eq!((wrapped("memo(memo(memo(memo(memo(() => 1)))))"), wrapped("train(() => 1)"), wrapped("memo(Club)")), (None, None, None));
        let called = |text: &str| with_tree(text, |index| wrapped_callee_name(index, at(index, text)).map(Text::into_owned));
        assert_eq!((called("debounce(club.save, 3)").as_deref(), called("useCallback(save)").as_deref()), (Some("club.save"), Some("save")));
        assert_eq!((called("memo(save)"), called("debounce(club().save)")), (None, None));
    }

    #[test]
    fn a_default_export_is_named_like_the_component_in_it() {
        let name = |text: &str| {
            with_tree(text, |index| {
                let value = first(index, kinds().export_statement).child(fields().value).unwrap();
                let held = |name: &str| (name == "held").then(|| first(index, kinds().call_expression));
                wrapped_default_name(index, value, &held).map(str::to_owned)
            })
        };
        for (text, answer) in [
            ("export default memo(function Crest() {})", Some("Crest")),
            ("export default connect(map)(Garage)", Some("Garage")),
            ("export default connect(Garage)", None),
            ("export default withRouter(memo(Garage)) as Route", Some("Garage")),
            ("export default withStyles(styles)", None),
            ("export default forge(Garage)", None),
            ("const held = observer(Club); export default memo(held)", Some("Club")),
        ] {
            assert_eq!(name(text).as_deref(), answer, "{text}");
        }
    }

    #[test]
    fn a_binding_names_the_function_it_hands_over() {
        let text = "const A = memo(() => 1); const { B } = memo(() => 2); export default memo(function C() {}); run(memo(() => 4));";
        assert_eq!(named(text, bound_through_wrapper), ["() => 1", "function C() {"]);
        let text = "export const a = guard((b) => {}); const c = guard((d) => {}); const e = guard(async () => 5); module.exports = guard((f) => {});
            exports.g = exports.h = guard((i) => {}); export default guard((j) => {});";
        assert_eq!(named(text, bound_handler), ["(b) => {}", "async () => 5", "(f) => {}", "(j) => {}"]);
    }

    #[test]
    fn a_handler_in_a_component_is_handed_to_the_markup() {
        let handler = |wrapper: &str, markup: &str| {
            let text = format!("{wrapper} function Garage() {{ const sell = wrap(async () => 1); const own = (sell) => <a b={{sell}} />; return {markup}; }}");
            named(&text, bound_handler).len()
        };
        let markup = "<a onClick={sell} />";
        assert_eq!((handler("", markup), handler("", "<a onClick={sell()} />"), handler("", "null")), (1, 0, 0));
        assert_eq!((handler("const wrap = (run) => () => run();", markup), handler("const wrap = (run) => run();", markup)), (1, 0));
        assert_eq!((handler("function wrap(run) { return run; }", markup), handler("function wrap(run) { () => { return run; } }", markup)), (1, 0));
    }

    #[test]
    fn deep_wrappers_are_read() {
        let deep = format!("const club = {}Club{};", "(".repeat(20_000), ")".repeat(20_000));
        assert_eq!(with_tree(&deep, |index| peel_types(index, first(index, kinds().parenthesized_expression), None).text().to_owned()), "Club");
    }
}
