//! What the binding nearest to a call states of the receiver, where the function binds its name more than once.
//!
//! `clubs.forEach((club) => club.save())` inside `run(club: Garage)` is a call on the parameter of the callback. The scopes are
//! read from the call upward, so only those around it count.

use file_tree::Node;
use model::collection_element::collection_element_text;

use crate::block_scope::{
    declaration_at, declarators_in, declarators_of, declared_in, head_binds, is_boundary, is_symbol_boundary, parameter_list, parameters_of, vars_of,
};
use crate::di::{bare_type_name, expression_type, stated_name};
use crate::element_types::{hands_element, keeps_elements};
use crate::functions_classes::bodies::member_chain_text;
use crate::index::Index;
use crate::node_utils::is_name;
use crate::records::Text;
use crate::shared::call_graph::call_chain_text;
use crate::syntax::{fields, kinds, Steps};

/// What a binding states of the name it binds: a type, or where its value comes from. Often nothing.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct NearerReceiver<'t> {
    /// The source as the linker reads it: a name, a chain of members or a call.
    pub from: Option<Text<'t>>,
    pub of: Option<Text<'t>>,
    /// It is an element of that source.
    pub element: bool,
    pub awaited: bool,
    pub member: bool,
}

impl<'t> NearerReceiver<'t> {
    fn typed(of: Option<Text<'t>>) -> Self {
        NearerReceiver { of, ..NearerReceiver::default() }
    }
}

/// How the linker spells a chain of members or a call: `club.squad`, `club.squad()`. Nothing for one that it does not read.
type Spelled<'s, 't> = &'s dyn Fn(Node<'t>) -> Option<Text<'t>>;

/// The scope that binds a name.
#[derive(Clone, Copy)]
enum Binder<'t> {
    /// A function, by a parameter.
    Parameter(Node<'t>),
    /// A block, by a declaration.
    Block(Node<'t>),
    /// A function, by a `var`.
    Var(Node<'t>),
    /// The head of a loop.
    Loop(Node<'t>),
    Catch,
}

/// The binding of a name nearest to a place, where another one stands further out: of the same function, or of one around it
/// up to the function that the file lists.
///
// port: src/extractors/plugins/javascript/nearer-binding.ts#nearerBinder@b4334bc8d4aa
fn nearer_binder<'t>(index: &Index<'t>, site: Node<'t>, name: &str) -> Option<Binder<'t>> {
    let k = kinds();
    let mut nearest = None;
    for scope in site.around().take_while(|scope| !scope.is(k.program)) {
        let (mut binder, mut is_last) = (None, false);
        if scope.is_one_of(&[k.statement_block, k.switch_body]) {
            binder = declared_in(index, scope).contains(name).then_some(Binder::Block(scope));
        } else if scope.is_one_of(&[k.for_statement, k.for_in_statement, k.catch_clause]) {
            let of_head = if scope.is(k.catch_clause) { Binder::Catch } else { Binder::Loop(scope) };
            binder = head_binds(index, scope, name).then_some(of_head);
        } else if is_boundary(scope) {
            is_last = is_symbol_boundary(scope) || scope.parent().is_some_and(|around| around.is(k.variable_declarator));
            if parameters_of(index, scope).contains(name) {
                binder = Some(Binder::Parameter(scope));
            } else if vars_of(index, scope, false).contains(name) {
                // A `var` that the block of the function declares was met on the way up.
                let is_met = matches!(nearest, Some(Binder::Block(block)) if block.parent() == Some(scope));
                binder = (!is_met).then_some(Binder::Var(scope));
            }
        }
        if binder.is_some() {
            if nearest.is_some() {
                return nearest;
            }
            nearest = binder;
        }
        if is_last {
            return None;
        }
    }
    None
}

/// A type without the `null` and the `undefined` of its union. Nothing where several are left.
///
// port: src/extractors/plugins/javascript/nearer-binding.ts#presentType@d34cf4412bba
fn present_type(written: Option<Node<'_>>) -> Option<Node<'_>> {
    let k = kinds();
    let mut written = written?;
    while written.is(k.union_type) {
        written = model::only(written.named_children().filter(|member| !member.is(k.comment) && !matches!(member.text(), "null" | "undefined")))?;
    }
    Some(written)
}

/// The type that an annotation writes, where the call of a member can land on it.
///
// port: src/extractors/plugins/javascript/nearer-binding.ts#statedType@133aa5cda6ea
fn stated_type(annotation: Node<'_>) -> NearerReceiver<'_> {
    NearerReceiver::typed(present_type(annotation.named_child(0)).and_then(|written| stated_name(written)).map(Text::Borrowed))
}

/// The element of a collection that the declaration of a name states itself: `const signed = new Set<Club>()`.
///
// port: src/extractors/plugins/javascript/nearer-binding.ts#declaredElement@4852f1576b75
fn declared_element<'t>(index: &Index<'t>, name: Node<'t>) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let declarator = declaration_at(index, name, name.text()).filter(|declaration| declaration.is(k.variable_declarator))?;
    if let Some(written) = present_type(declarator.child(f.type_name).and_then(|annotation| annotation.named_child(0))) {
        return collection_element_text(written.text());
    }
    let value = declarator.child_of(f.value, k.new_expression)?;
    let written = [value.child(f.constructor)?.text(), value.child(f.type_arguments)?.text()].concat();
    collection_element_text(&written).map(|element| Text::Owned(element.into_owned()))
}

/// The collection that an expression reads, as a source that the linker types. The steps that keep the elements are left out.
///
// port: src/extractors/plugins/javascript/nearer-binding.ts#collectionSource@dcdcdcce5687
fn collection_source<'t>(index: &Index<'t>, collection: Option<Node<'t>>, spelled: Spelled<'_, 't>) -> NearerReceiver<'t> {
    let (k, f) = (kinds(), fields());
    let mut next = collection;
    for _ in 0..6 {
        let Some(node) = next else { break };
        if node.is_one_of(&[k.parenthesized_expression, k.non_null_expression]) {
            next = node.named_child(0);
            continue;
        }
        let is_awaited = node.is(k.await_expression);
        let Some(source) = (if is_awaited { node.named_child(0) } else { Some(node) }) else { break };
        if !is_awaited && source.is(k.call_expression) {
            let callee = source.child_of(f.function, k.member_expression);
            if let Some(callee) = callee.filter(|callee| callee.text_of(f.property).is_some_and(keeps_elements)) {
                next = callee.child(f.object);
                continue;
            }
        }
        if source.is(k.identifier) && !is_awaited {
            if let Some(element) = declared_element(index, source) {
                return NearerReceiver::typed(Some(element));
            }
        }
        let from = source_text(index, source, spelled);
        return if from.is_some() {
            NearerReceiver { from, element: true, awaited: is_awaited, ..NearerReceiver::default() }
        } else {
            NearerReceiver::default()
        };
    }
    NearerReceiver::default()
}

/// A node as the linker reads a source. Nothing for one whose first name a nearer binding holds: no declaration that the
/// linker finds is the one of it.
///
// port: src/extractors/plugins/javascript/nearer-binding.ts#sourceText@204324cbac98
fn source_text<'t>(index: &Index<'t>, node: Node<'t>, spelled: Spelled<'_, 't>) -> Option<Text<'t>> {
    let k = kinds();
    let text = if node.is(k.identifier) {
        Some(Text::Borrowed(node.text()))
    } else {
        spelled(node).filter(|_| node.is_one_of(&[k.member_expression, k.call_expression]))
    };
    let text = text.filter(|text| !text.is_empty())?;
    let head = text.split(['.', '(']).next().unwrap_or_default();
    let is_held = head != "this" && is_name(head) && nearer_binder(index, node, head).is_some();
    (!is_held).then_some(text)
}

/// What the parameter of a callback is: what its annotation says, or an element of the collection that hands it over.
///
// port: src/extractors/plugins/javascript/nearer-binding.ts#parameterStated@ee87820f918f
fn parameter_stated<'t>(index: &Index<'t>, function: Node<'t>, name: &str, spelled: Spelled<'_, 't>) -> NearerReceiver<'t> {
    let (k, f) = (kinds(), fields());
    let nothing = NearerReceiver::default();
    let is_said = |node: &Node<'t>| !node.is(k.comment);
    let parameters: Vec<Node> = match parameter_list(function) {
        None => return nothing,
        Some(single) if single.is(k.identifier) => vec![single],
        Some(list) => list.named_children().filter(is_said).collect(),
    };
    let binds = |parameter: &Node<'t>| parameter.child(f.pattern).unwrap_or(*parameter).text() == name;
    let Some(at) = parameters.iter().position(binds) else { return nothing };
    if let Some(annotation) = parameters[at].child(f.type_name) {
        return stated_type(annotation);
    }
    let arguments = function.parent().filter(|around| around.is(k.arguments) && around.named_children().find(is_said) == Some(function));
    let call = arguments.and_then(Node::parent).filter(|call| call.is(k.call_expression));
    let Some(callee) = call.and_then(|call| call.child_of(f.function, k.member_expression)) else { return nothing };
    let last = |method: &str| usize::from(matches!(method, "sort" | "toSorted"));
    if callee.text_of(f.property).is_some_and(|method| hands_element(method) && at <= last(method)) {
        return collection_source(index, callee.child(f.object), spelled);
    }
    nothing
}

/// What the declaration of a name states: its annotation, the class that it constructs, a cast, or the call that gives its value.
///
// port: src/extractors/plugins/javascript/nearer-binding.ts#declarationStated@0df24ce6f326
fn declaration_stated<'t>(index: &Index<'t>, declarators: impl IntoIterator<Item = Node<'t>>, name: &str, spelled: Spelled<'_, 't>) -> NearerReceiver<'t> {
    let (k, f) = (kinds(), fields());
    let nothing = NearerReceiver::default();
    let Some(own) = model::only(declarators.into_iter().filter(|declarator| declarator.text_of(f.name) == Some(name))) else { return nothing };
    if let Some(annotation) = own.child(f.type_name) {
        return stated_type(annotation);
    }
    let Some(value) = own.child(f.value) else { return nothing };
    if value.is(k.new_expression) {
        return NearerReceiver::typed(value.text_of(f.constructor).map(bare_type_name).filter(|class| is_class_path(class)).map(Text::Borrowed));
    }
    if let Some(cast) = expression_type(index, value).filter(|cast| !cast.of.is_empty()) {
        return NearerReceiver::typed(cast.qualifier.is_none().then_some(cast.of));
    }
    let is_awaited = value.is(k.await_expression);
    let call = if is_awaited { value.named_child(0) } else { Some(value) };
    let from = call.filter(|call| call.is(k.call_expression)).and_then(|call| source_text(index, call, spelled));
    NearerReceiver { awaited: is_awaited && from.is_some(), from, ..NearerReceiver::default() }
}

/// Names with dots between them, of which the last begins with a capital: `League.Club`.
fn is_class_path(text: &str) -> bool {
    text.split('.').all(is_name) && text.rsplit('.').next().is_some_and(|last| last.starts_with(|first: char| first.is_ascii_uppercase()))
}

/// What the head of a loop states of a variable that it binds.
///
// port: src/extractors/plugins/javascript/nearer-binding.ts#loopStated@fc1e7b12e7b9
fn loop_stated<'t>(index: &Index<'t>, head: Node<'t>, name: &str, spelled: Spelled<'_, 't>) -> NearerReceiver<'t> {
    let (k, f) = (kinds(), fields());
    if head.is(k.for_statement) {
        let declarators = head.child(f.initializer).into_iter().flat_map(Node::named_children).filter(|declarator| declarator.is(k.variable_declarator));
        return declaration_stated(index, declarators, name, spelled);
    }
    if head.text_of(f.left) != Some(name) || head.text_of(f.operator) != Some("of") {
        return NearerReceiver::default();
    }
    collection_source(index, head.child(f.right), spelled)
}

/// The name that the receiver of a call begins with: `club` of `club?.coach.rest`. Nothing where it is no plain name.
///
// port: src/extractors/shared/nearer-binder.ts#receiverHead@0640f2214e46
pub fn receiver_head(call: &str) -> Option<&str> {
    // Without a dot the last unit is left out, as it is where the name ends there.
    let head = call.find('.').map_or_else(|| model::first_units(call, js_regex::units(call).saturating_sub(1)), |dot| call[..dot].trim_end_matches(['?', '!']));
    Some(head).filter(|head| is_name(head) && !matches!(*head, "this" | "super"))
}

/// What the nearest binding of the first name of a call states, where the function binds that name more than once.
///
// port: src/extractors/plugins/javascript/nearer-binding.ts#nearerReceiver@00f1ed5deb3b
pub fn nearer_receiver<'t>(index: &Index<'t>, site: Node<'t>, name: &str) -> Option<NearerReceiver<'t>> {
    stated_nearest(index, site, name, &|node| {
        if node.is(kinds().member_expression) {
            member_chain_text(node)
        } else {
            call_chain_text(index, Some(node))
        }
    })
}

fn stated_nearest<'t>(index: &Index<'t>, site: Node<'t>, name: &str, spelled: Spelled<'_, 't>) -> Option<NearerReceiver<'t>> {
    let head = receiver_head(name)?;
    Some(match nearer_binder(index, site, head)? {
        Binder::Parameter(function) => parameter_stated(index, function, head, spelled),
        Binder::Loop(around) => loop_stated(index, around, head, spelled),
        Binder::Catch => NearerReceiver::default(),
        Binder::Var(function) => declaration_stated(index, declarators_of(function, true), head, spelled),
        Binder::Block(block) => declaration_stated(index, declarators_in(block), head, spelled),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    /// What is said of the receiver of `club.save()`: its type, or its source with `[]` for an element and `await`.
    fn stated(text: &str) -> Option<String> {
        with_tree(text, |index| {
            let call = index.tree.nodes().find(|node| node.is(kinds().call_expression) && node.text() == "club.save()").unwrap();
            let spelled: Spelled = &|node| Some(node.text().into());
            stated_nearest(index, call, "club.save", spelled).map(|said| {
                let from = said.from.map(|from| format!("{}{from}{}", if said.awaited { "await " } else { "" }, if said.element { "[]" } else { "" }));
                said.of.map(Text::into_owned).or(from).unwrap_or_default()
            })
        })
    }

    /// The same inside a function that has a parameter of the name.
    fn within(body: &str) -> Option<String> {
        stated(&format!("function run(club: Garage) {{ {body} }}"))
    }

    #[test]
    fn only_the_nearer_of_two_bindings_is_said() {
        assert_eq!(within("club.save()"), None);
        assert_eq!(within("each((club: Club | null) => club.save())").as_deref(), Some("Club"));
        assert_eq!(within("try {} catch (club) { club.save() }").as_deref(), Some(""));
        assert_eq!(stated("function run() { const a = () => { let club = 1; club.save() } }"), None);
        assert_eq!(within("{ var club = new Club(); } club.save()"), None);
    }

    #[test]
    fn a_parameter_is_an_element_of_the_collection() {
        assert_eq!(within("clubs.forEach((club) => club.save())").as_deref(), Some("clubs[]"));
        assert_eq!(within("(await load()).filter(Boolean).map(club => club.save())").as_deref(), Some("await load()[]"));
        assert_eq!(within("const clubs = new Set<Club>(); clubs.forEach((club) => club.save())").as_deref(), Some("Club"));
        assert_eq!(within("clubs.map((at, club) => club.save())").as_deref(), Some(""));
        assert_eq!(within("clubs.sort((at, club) => club.save())").as_deref(), Some("clubs[]"));
        assert_eq!(within("club.squads.map((club) => club.save())").as_deref(), Some("club.squads[]"));
    }

    #[test]
    fn a_declaration_says_its_type_or_its_call() {
        assert_eq!(within("{ const club: Club = load(); club.save() }").as_deref(), Some("Club"));
        assert_eq!(within("{ const club = new league.Club<Player>(); club.save() }").as_deref(), Some("league.Club"));
        assert_eq!(within("{ const club = value as Club; club.save() }").as_deref(), Some("Club"));
        assert_eq!(within("{ const club = await load(); club.save() }").as_deref(), Some("await load()"));
        assert_eq!(within("{ const club = inject(CLUB); club.save() }").as_deref(), Some("inject(CLUB)"));
        assert_eq!(within("for (const club of clubs) club.save()").as_deref(), Some("clubs[]"));
        assert_eq!(within("for (const club in clubs) club.save()").as_deref(), Some(""));
        assert_eq!(within("for (let club = first(); ; ) club.save()").as_deref(), Some("first()"));
    }

    #[test]
    fn a_receiver_begins_with_a_name() {
        assert_eq!(
            [receiver_head("club?.coach.rest"), receiver_head("club!.rest"), receiver_head("this.club.rest"), receiver_head("clubs"), receiver_head("()")],
            [Some("club"), Some("club"), None, Some("club"), None]
        );
    }
}
