//! What an expression, a decorator or a lookup in a container states of a type.
//!
//! Each function reads one node and says what the source has there: a token as written, a type in the arguments of a type, a
//! cast, or the class that is constructed. Nothing is looked up elsewhere.

use file_tree::Node;
use lookup::LookupMap;
use model::destructuring::is_identifier;
use model::{is_space, trim};

use crate::index::Index;
use crate::narrowing::narrowed_type;
use crate::per_node::PerNode;
use crate::records::Text;
use crate::shared::node_helpers::strip_quotes;
use crate::syntax::{fields, kinds, Steps};

/// A type with the token that a lookup or a decorator names. The type is empty where only a token is known.
#[derive(Debug, Clone, PartialEq)]
pub struct InjectedType<'t> {
    pub of: Text<'t>,
    pub qualifier: Option<Text<'t>>,
}

impl<'t> InjectedType<'t> {
    fn named(of: impl Into<Text<'t>>) -> Self {
        InjectedType { of: of.into(), qualifier: None }
    }
}

/// The declarations of a block: the first one of each name, with its line and the type it states.
type BlockTypes<'t> = LookupMap<&'t str, (usize, Option<InjectedType<'t>>)>;

/// The types that the blocks of a file state for their names, by the block.
#[derive(Default)]
pub struct BlockLocals<'t>(PerNode<BlockTypes<'t>>);

/// Whether a name is that of a class, and none of a constant or a value: it begins with a capital and has a small letter.
///
// port: src/extractors/plugins/javascript/di.ts#isClassLikeName@cac92f0dc39b
pub fn is_class_like(name: &str) -> bool {
    name.starts_with(|first: char| first.is_ascii_uppercase()) && is_identifier(name) && name.bytes().any(|byte| byte.is_ascii_lowercase())
}

/// What an argument for a token is.
#[derive(Debug, Clone, PartialEq)]
pub enum TokenRef<'t> {
    /// A class, which is the type itself.
    Class(Text<'t>),
    /// Any other, which only chooses a registration.
    Token(Text<'t>),
}

// port: src/extractors/plugins/javascript/di.ts#tokenTextOf@06ed19f1538a
pub fn token_text_of<'t>(reference: &TokenRef<'t>) -> Text<'t> {
    let (TokenRef::Class(text) | TokenRef::Token(text)) = reference;
    text.clone()
}

/// The token that an argument is: a class, a constant (`TYPES.Club`), a string, or the class of `forwardRef(() => Club)`.
/// Nothing for what is computed.
///
// port: src/extractors/plugins/javascript/di.ts#tokenRef@812b198b63d6
pub fn token_ref<'t>(_: &Index<'t>, node: Option<Node<'t>>) -> Option<TokenRef<'t>> {
    let k = kinds();
    let node = node?;
    if node.is(k.call_expression) {
        return forwarded(node).and_then(plain_token);
    }
    if node.is(k.string) {
        return Some(strip_quotes(node.text())).filter(|text| !text.is_empty() && !text.contains(is_space)).map(|text| TokenRef::Token(text.into()));
    }
    plain_token(node)
}

/// The token of a name, or of names with dots between them.
fn plain_token(node: Node<'_>) -> Option<TokenRef<'_>> {
    let text = node.text();
    if node.is(kinds().identifier) {
        return Some(if is_class_like(text) { TokenRef::Class(text.into()) } else { TokenRef::Token(text.into()) });
    }
    (node.is(kinds().member_expression) && text.contains('.') && text.split('.').all(is_identifier)).then(|| TokenRef::Token(text.into()))
}

/// What the function of `forwardRef(() => Club)` gives.
///
// port: src/extractors/plugins/javascript/di.ts#forwardRefTarget@1b35649a1aa5
fn forwarded(call: Node<'_>) -> Option<Node<'_>> {
    let (k, f) = (kinds(), fields());
    call.child_of(f.function, k.identifier).filter(|callee| callee.text() == "forwardRef")?;
    call.child(f.arguments)?.named_child(0).filter(|argument| argument.is(k.arrow_function))?.child(f.body)
}

/// The last name of several with dots between them.
///
// port: src/extractors/plugins/javascript/di.ts#lastSegment@6eb8bdfc28f5
fn last_segment(text: &str) -> &str {
    text.rsplit('.').next().unwrap_or(text)
}

/// The class that `new Club(…)` constructs, by its simple name and without the arguments of its type. Parentheses, `await`, a
/// cast and what hands its argument back are looked through: the object is still one of that class. What a loader of the file
/// promises to construct is a promise of it: `loadSquad().then((squad) => new squad.Index())`.
///
// port: src/extractors/plugins/javascript/di.ts#constructedClass@ac36df68be51
pub fn constructed_class<'t>(index: &Index<'t>, node: Option<Node<'t>>) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let (mut node, mut promises) = (node?, 0);
    loop {
        let value = unwrapped(node, true)?;
        if value.is(k.call_expression) {
            node = constructed_later(index, value)?;
            promises += 1;
            continue;
        }
        let class = value.child(f.constructor).filter(|_| value.is(k.new_expression))?;
        let name = if class.is(k.identifier) { class.text() } else { class.text_of(f.property).filter(|_| class.is(k.member_expression))? };
        return match promises {
            0 => Some(name.into()),
            _ => (!name.is_empty()).then(|| ["Promise<".repeat(promises).as_str(), name, &">".repeat(promises)].concat().into()),
        };
    }
}

/// The expression that the callback of `loadSquad().then((squad) => new squad.Index())` gives.
///
// port: src/extractors/plugins/javascript/di.ts#loadedThenConstruction@15aac9a4c3fe
fn constructed_later<'t>(index: &Index<'t>, call: Node<'t>) -> Option<Node<'t>> {
    let (k, f) = (kinds(), fields());
    let callee = call.child_of(f.function, k.member_expression).filter(|callee| callee.text_of(f.property) == Some("then"))?;
    let loader = callee.child_of(f.object, k.call_expression)?.child_of(f.function, k.identifier)?;
    if !index.module_loaders().contains_key(loader.text()) {
        return None;
    }
    let callback = call.child(f.arguments)?.named_children().find(|argument| argument.is_one_of(&[k.arrow_function, k.function_expression]))?;
    callback.child(f.body).filter(|body| !body.is(k.statement_block))
}

/// Whether a call of this name gives its argument back as it was.
///
// port: src/extractors/plugins/javascript/di.ts#SAME_TYPE_WRAPPERS@aa562cd636e9
fn gives_back(callee: &str) -> bool {
    matches!(callee, "reactive" | "shallowReactive" | "readonly" | "shallowReadonly" | "markRaw" | "Object.freeze")
}

/// What stands under parentheses, `await` and `!`, and with `casts` under casts and what gives its argument back too. After
/// six of them it looks no further.
///
// port: src/extractors/plugins/javascript/di.ts#unwrapExpression@e7b635d8d4f7
fn unwrapped(node: Node<'_>, casts: bool) -> Option<Node<'_>> {
    let (k, f) = (kinds(), fields());
    let mut node = node;
    for _ in 0..6 {
        node = if node.is(k.await_expression) {
            node.named_children().last()?
        } else if node.is_one_of(&[k.parenthesized_expression, k.non_null_expression]) || (casts && node.is_one_of(&[k.as_expression, k.satisfies_expression]))
        {
            node.named_child(0)?
        } else if casts && node.is(k.call_expression) && node.text_of(f.function).is_some_and(gives_back) {
            node.child(f.arguments)?.named_child(0)?
        } else {
            break;
        };
    }
    Some(node)
}

/// Methods that ask a container for one instance. Those that give several are not among them.
///
// port: src/extractors/plugins/javascript/di.ts#LOOKUP_METHODS@8545e1c14900
fn is_lookup_method(name: &str) -> bool {
    matches!(name, "get" | "getAsync" | "resolve" | "inject" | "getNamed" | "getNamedAsync" | "getTagged" | "getTaggedAsync")
}

/// Whether a name is that of a container by its end, in capitals or not. A map with classes for its keys has a `get` too.
///
// port: src/extractors/plugins/javascript/di.ts#CONTAINER_RECEIVER_RE@51f459d62784
fn is_container(name: &str) -> bool {
    let name = name.as_bytes();
    let ends = |end: &str| name.len() >= end.len() && name[name.len() - end.len()..].eq_ignore_ascii_case(end.as_bytes());
    ["container", "injector", "moduleref", "kernel"].into_iter().any(ends)
}

/// Whether a name is that of an application or of a module for a test. A `get` of theirs may be another one, so it has to name
/// a class or a type.
///
// port: src/extractors/plugins/javascript/di.ts#APP_RECEIVERS@e64ec98be664
fn is_application(name: &str) -> bool {
    matches!(name, "app" | "application" | "nestApp" | "module" | "testingModule" | "moduleFixture" | "TestBed")
}

/// The last name of a receiver.
///
// port: src/extractors/plugins/javascript/di.ts#receiverName@7e40dd498251
fn receiver_name(node: Node<'_>) -> Option<&str> {
    let k = kinds();
    if node.is(k.identifier) {
        return Some(node.text());
    }
    node.text_of(fields().property).filter(|_| node.is(k.member_expression))
}

/// The type that a call asks a container for, and the token it names: `inject(ClubService)`, `container.get<Clubs>(TYPES.Clubs)`,
/// `container.getNamed<Clock>(TYPES.Clock, "match")`. Nothing where the call is no lookup.
///
// port: src/extractors/plugins/javascript/di.ts#containerLookup@fdd1d5e07171
// port: src/extractors/plugins/javascript/di.ts#FREE_LOOKUPS@3492bb155ba8
pub fn container_lookup<'t>(index: &Index<'t>, call: Node<'t>) -> Option<InjectedType<'t>> {
    let (k, f) = (kinds(), fields());
    let callee = call.child(f.function).filter(|_| call.is(k.call_expression))?;
    let is_method = callee.is(k.member_expression);
    let (method, is_sure) = if callee.is(k.identifier) {
        (Some(callee.text()).filter(|name| matches!(*name, "inject" | "useInjection"))?, true)
    } else {
        let method = callee.text_of(f.property).filter(|name| is_method && is_lookup_method(name))?;
        let receiver = callee.child(f.object).and_then(receiver_name).filter(|name| !name.is_empty())?;
        let is_sure = is_container(receiver);
        if !is_sure && !is_application(receiver) {
            return None;
        }
        (method, is_sure)
    };
    let arguments = |at| call.child(f.arguments).and_then(|arguments| arguments.named_child(at));
    let token = token_ref(index, arguments(0))?;
    let (is_named, is_tagged) = (method.starts_with("getNamed"), method.starts_with("getTagged"));
    // Options may follow the token, or what is given where there is no instance. With anything else it is no lookup.
    if !is_named && !is_tagged && is_method {
        if let Some(second) = arguments(1) {
            if arguments(2).is_some() || !second.is_one_of(&[k.object, k.null, k.undefined, k.member_expression]) {
                return None;
            }
        }
    }
    let argument = first_type_argument(call);
    let stated = argument.filter(|stated| !stated.is_empty());
    if !is_sure && stated.is_none() && !matches!(token, TokenRef::Class(_)) {
        return None;
    }
    let is_plain = matches!(token, TokenRef::Token(_));
    let qualifier: Option<Text> = if is_named {
        literal_text(arguments(1)).map(Text::Borrowed).or_else(|| is_plain.then(|| token_text_of(&token)))
    } else if is_tagged {
        literal_text(arguments(1)).zip(tag_value(arguments(2))).map(|(key, value)| [key, "=", value].concat().into())
    } else if stated.is_none_or(|stated| !restates_type(&token_text_of(&token), stated)) && (stated.is_some() || is_plain) {
        Some(token_text_of(&token))
    } else {
        None
    };
    let qualifier = qualifier.filter(|qualifier| !qualifier.is_empty());
    let of = argument.map(Text::Borrowed).unwrap_or(if let TokenRef::Class(class) = token { class } else { Text::default() });
    (!of.is_empty() || qualifier.is_some()).then_some(InjectedType { of, qualifier })
}

/// The text of a string, and a name, a number or a truth value as written.
///
// port: src/extractors/plugins/javascript/di.ts#literalText@e1acb390dbff
fn literal_text(node: Option<Node<'_>>) -> Option<&str> {
    let k = kinds();
    let node = node?;
    if node.is(k.string) {
        return Some(strip_quotes(node.text()));
    }
    node.is_one_of(&[k.identifier, k.number, k.true_word, k.false_word]).then(|| node.text())
}

/// The value of a tag, which may be any expression.
fn tag_value(node: Option<Node<'_>>) -> Option<&str> {
    literal_text(node).or(node.map(Node::text))
}

/// The first type that a call is given in `<…>`, where it is the name of one.
///
// port: src/extractors/plugins/javascript/di.ts#firstTypeArgument@723c19645fd4
fn first_type_argument<'t>(call: Node<'t>) -> Option<&'t str> {
    reference_type_text(call.child(fields().type_arguments)?.named_child(0)?)
}

/// Whether a type is one of the language itself, of its libraries or of the browser.
///
// port: src/extractors/plugins/javascript/meta.ts#TS_BUILTINS@df4e5a1033f5
// port: src/extractors/shared/builtin-types.ts#COMMON_PRIMITIVES@ac5eb5ae1f12
pub fn is_builtin_type(name: &str) -> bool {
    matches!(
        name,
        "string"
            | "String"
            | "str"
            | "number"
            | "Number"
            | "int"
            | "long"
            | "short"
            | "byte"
            | "float"
            | "double"
            | "decimal"
            | "real"
            | "single"
            | "bool"
            | "Bool"
            | "boolean"
            | "Boolean"
            | "void"
            | "Void"
            | "Unit"
            | "Nothing"
            | "any"
            | "Any"
            | "unknown"
            | "object"
            | "Object"
            | "null"
            | "undefined"
            | "None"
            | "nil"
            | "nullptr"
            | "this"
            | "Self"
            | "self"
            | "Array"
            | "ReadonlyArray"
            | "Map"
            | "Set"
            | "WeakMap"
            | "WeakSet"
            | "Promise"
            | "PromiseLike"
            | "Awaited"
            | "Record"
            | "Partial"
            | "Required"
            | "Readonly"
            | "Pick"
            | "Omit"
            | "Exclude"
            | "Extract"
            | "NonNullable"
            | "ReturnType"
            | "InstanceType"
            | "Parameters"
            | "Date"
            | "RegExp"
            | "Error"
            | "Function"
            | "Symbol"
            | "BigInt"
            | "Iterable"
            | "Iterator"
            | "AsyncIterable"
            | "AsyncIterator"
            | "Generator"
            | "AsyncGenerator"
            | "Buffer"
            | "ArrayBuffer"
            | "Uint8Array"
            | "Int32Array"
            | "Float64Array"
            | "ReactNode"
            | "ReactElement"
            | "JSX"
            | "FC"
            | "FunctionComponent"
            | "Element"
            | "Component"
            | "PropsWithChildren"
            | "HTMLElement"
            | "HTMLInputElement"
            | "HTMLButtonElement"
            | "Node"
            | "Event"
            | "MouseEvent"
            | "KeyboardEvent"
    )
}

/// The text of a type that names one and is none of the language itself: `Club`, `Repo<Club>`, `league.Club`.
///
// port: src/extractors/plugins/javascript/di.ts#referenceTypeText@220f0ed232c3
// port: src/extractors/plugins/javascript/di.ts#REFERENCE_TYPE_NODES@efe3a75d663d
pub fn reference_type_text(node: Node<'_>) -> Option<&str> {
    let k = kinds();
    let is_reference = node.is_one_of(&[k.type_identifier, k.generic_type, k.nested_type_identifier]);
    (is_reference && !is_builtin_type(last_segment(bare_type_name(node.text())))).then(|| node.text())
}

/// That text where there is one: a type that is missing has none.
pub fn stated_name(node: Node<'_>) -> Option<&str> {
    reference_type_text(node).filter(|name| !name.is_empty())
}

/// Whether a text can be the type that the call of a member lands on: the name of one type, beside `null` and `undefined`. No
/// array, no function, no object and none of the language itself.
///
// port: src/extractors/plugins/javascript/di.ts#namesReceiverType@3f789393910a
pub fn names_receiver_type(text: &str) -> bool {
    let members = text.split('|').map(trim).filter(|member| !matches!(*member, "" | "null" | "undefined"));
    model::only(members).is_some_and(|member| {
        let bare = bare_type_name(member);
        bare.split('.').all(is_identifier) && !member.ends_with(']') && !is_builtin_type(last_segment(bare))
    })
}

/// A type without its arguments: `Repo` of `Repo<Club>`.
///
// port: src/extractors/plugins/javascript/di.ts#bareTypeName@f2f690c6f86d
pub fn bare_type_name(text: &str) -> &str {
    trim(text.find('<').map_or(text, |open| &text[..open]))
}

/// The type of an expression where it states one: a lookup in a container or a cast, under parentheses, `await` and `!`. The
/// token of a lookup stays with the cast of it.
///
// port: src/extractors/plugins/javascript/di.ts#expressionType@6e3c78b9740a
pub fn expression_type<'t>(index: &Index<'t>, node: Node<'t>) -> Option<InjectedType<'t>> {
    let k = kinds();
    let mut value = unwrapped(node, false);
    // The outermost cast says the type.
    let mut cast = None;
    let found = loop {
        let Some(node) = value else { break None };
        if !node.is(k.as_expression) {
            break stated_type(index, node);
        }
        let Some(name) = node.named_children().last().and_then(|name| stated_name(name)) else { break None };
        cast.get_or_insert(name);
        value = node.named_child(0).and_then(|inner| unwrapped(inner, false));
    };
    match cast {
        Some(name) => Some(InjectedType { qualifier: found.and_then(|found| found.qualifier), of: name.into() }),
        None => found,
    }
}

/// The type of a lookup, and of a cast in front: `<Club>value`.
fn stated_type<'t>(index: &Index<'t>, node: Node<'t>) -> Option<InjectedType<'t>> {
    if node.is(kinds().type_assertion) {
        return stated_name(node.named_child(0)?.named_child(0)?).map(InjectedType::named);
    }
    container_lookup(index, node)
}

/// The type of the receiver of `<value>.save()`, where the value is a lookup, a cast, a name that a block around the call
/// declares with a type, or one that a test around it narrows.
///
// port: src/extractors/plugins/javascript/di.ts#receiverTypeOfCall@ca26bd069f7c
// port: src/extractors/plugins/javascript/di.ts#TYPED_RECEIVER_NODES@201cb4aeee46
pub fn receiver_type_of_call<'t>(index: &Index<'t>, call: Node<'t>) -> Option<InjectedType<'t>> {
    let (k, f) = (kinds(), fields());
    let receiver = call.child_of(f.function, k.member_expression).filter(|_| call.is(k.call_expression))?.child(f.object)?;
    if receiver.is(k.identifier) {
        let name = receiver.text();
        return block_local_type(index, call, name).or_else(|| narrowed_type(index, call, name).map(InjectedType::named));
    }
    let may_state = receiver.is_one_of(&[k.call_expression, k.parenthesized_expression, k.non_null_expression]);
    may_state.then(|| expression_type(index, receiver)).flatten()
}

/// Whether the scope of a function ends here.
///
// port: src/extractors/plugins/javascript/di.ts#FUNCTION_BOUNDARIES@9c5355ebcf29
pub use crate::block_scope::is_boundary;

/// The type that a `let` or a `const` of an inner block states for a name, where it stands before the call. It hides the
/// parameter or the variable of the function that has the name too.
///
// port: src/extractors/plugins/javascript/di.ts#blockLocalType@7bb1361601cb
fn block_local_type<'t>(index: &Index<'t>, call: Node<'t>, name: &str) -> Option<InjectedType<'t>> {
    for scope in call.around() {
        if is_boundary(scope) {
            return None;
        }
        if !scope.is(kinds().statement_block) || scope.parent().is_none_or(is_boundary) {
            continue;
        }
        let declared = index.block_locals().0.of(scope, || declared_types(index, scope));
        if let Some((_, stated)) = declared.get(name).filter(|(line, _)| *line <= call.row()) {
            return stated.clone();
        }
    }
    None
}

/// What the `let` and `const` of a block state of their names.
///
// port: src/extractors/plugins/javascript/di.ts#declarationsOf@fe9b4b4be856
fn declared_types<'t>(index: &Index<'t>, block: Node<'t>) -> BlockTypes<'t> {
    let (k, f) = (kinds(), fields());
    let mut types = BlockTypes::new();
    let statements = block.named_children().filter(|statement| statement.is(k.lexical_declaration));
    for declarator in statements.flat_map(Node::named_children).filter(|declarator| declarator.is(k.variable_declarator)) {
        let Some(name) = declarator.child_of(f.name, k.identifier).map(Node::text).filter(|name| !types.contains_key(name)) else { continue };
        let value = declarator.child(f.value);
        let written = declarator.child(f.type_name).and_then(|annotation| annotation.named_child(0)).and_then(|written| stated_name(written));
        let constructed = || value.filter(|value| value.is(k.new_expression))?.child(f.constructor).and_then(receiver_name);
        let stated = written.or_else(|| constructed().filter(|name| name.starts_with(|first: char| first.is_ascii_uppercase())));
        types.insert(name, (declarator.row(), stated.map(InjectedType::named).or_else(|| expression_type(index, value?))));
    }
    types
}

/// The name and the arguments of `@name(…)`. Nothing for a decorator that is not called.
///
// port: src/extractors/plugins/javascript/di.ts#decoratorCall@1ca5b6d470bd
fn decorator_call(decorator: Node<'_>) -> Option<(&str, Vec<Node<'_>>)> {
    let f = fields();
    let call = decorator.named_child(0).filter(|call| call.is(kinds().call_expression))?;
    let name = receiver_name(call.child(f.function)?).unwrap_or_default();
    Some((name, call.child(f.arguments).into_iter().flat_map(Node::named_children).collect()))
}

/// What the decorators of a parameter or a field say of what is injected.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Injection<'t> {
    pub of: Option<Text<'t>>,
    pub qualifier: Option<Text<'t>>,
}

/// The token of `@Inject(CLUBS)`, or the name or the tag beside it (`@named("match")`, `@tagged("kind", "cup")`), which
/// chooses among the registrations of one token.
///
/// A token that is the declared type is no qualifier: it says the type again. Without a declared type a class is the type, and
/// a token of the file has the type it was made with (`token_types`).
///
// port: src/extractors/plugins/javascript/di.ts#injectionOf@2503410faf9d
// port: src/extractors/plugins/javascript/di.ts#INJECT_DECORATORS@a2367e691b8b
// port: src/extractors/plugins/javascript/di.ts#NAMED_DECORATORS@180db95301b8
pub fn injection_of<'t>(index: &Index<'t>, node: Node<'t>, declared: Option<&str>) -> Injection<'t> {
    let (mut token, mut named) = (None, None);
    for (name, arguments) in node.children().filter(|child| child.is(kinds().decorator)).filter_map(decorator_call) {
        let argument = |at: usize| arguments.get(at).copied();
        match name {
            "Inject" | "inject" | "lazyInject" => token = token_ref(index, argument(0)).or(token),
            "named" | "Named" => named = literal_text(argument(0)).map(Text::Borrowed).or(named),
            "tagged" => {
                if let Some((key, value)) = literal_text(argument(0)).zip(tag_value(argument(1))) {
                    named = Some([key, "=", value].concat().into());
                }
            }
            _ => {}
        }
    }
    let mut injection = Injection::default();
    match (token, declared.filter(|declared| !declared.is_empty())) {
        (Some(TokenRef::Class(class)), None) => injection.of = Some(class),
        (Some(TokenRef::Token(text)), None) => {
            injection.of = index.token_types().get(&text).cloned();
            injection.qualifier = Some(text);
        }
        (Some(token), Some(declared)) => injection.qualifier = Some(token_text_of(&token)).filter(|text| !restates_type(text, declared)),
        _ => {}
    }
    injection.qualifier = named.or(injection.qualifier);
    injection
}

/// Whether a token is the declared type again: `Clock` for `Clock`, `Clock | undefined` and `Clock<Match>`.
///
// port: src/extractors/plugins/javascript/di.ts#restatesType@bfe58012ccc6
pub fn restates_type(token: &str, declared: &str) -> bool {
    let rest = trim(declared).strip_prefix(token);
    rest.is_some_and(|rest| !rest.starts_with(|c: char| model::is_word(c) || matches!(c, '$' | '.')))
}

/// The type that the first value of a field or a variable states: the class it constructs, a lookup or a cast.
///
// port: src/extractors/plugins/javascript/di.ts#initializerType@eb3db3907f7e
pub fn initializer_type<'t>(index: &Index<'t>, value: Node<'t>) -> Option<InjectedType<'t>> {
    if let Some(class) = constructed_class(index, Some(value)).filter(|class| !class.is_empty()) {
        return Some(InjectedType::named(class));
    }
    let mut found = expression_type(index, value)?;
    if found.of.is_empty() {
        found.of = found.qualifier.as_ref().and_then(|qualifier| index.token_types().get(qualifier)).cloned().unwrap_or_default();
    }
    Some(found)
}

/// The types of the tokens that a file makes at its top, by the names of the constants: `const CLUBS = new InjectionToken<Clubs>(…)` and
/// `const CLUBS: InjectionToken<Clubs> = …`.
///
// port: src/extractors/plugins/javascript/di.ts#collectInjectionTokenTypes@9d270932b270
pub fn collect_injection_token_types<'t>(index: &Index<'t>) -> LookupMap<Text<'t>, Text<'t>> {
    let (k, f) = (kinds(), fields());
    let mut types = LookupMap::new();
    if !index.text.contains("InjectionToken") {
        return types;
    }
    let declarations = index.tree.root().named_children().filter_map(|statement| {
        let declaration = if statement.is(k.export_statement) { statement.child(f.declaration)? } else { statement };
        declaration.is_one_of(&[k.lexical_declaration, k.variable_declaration]).then_some(declaration)
    });
    for declarator in declarations.flat_map(Node::named_children).filter(|declarator| declarator.is(k.variable_declarator)) {
        let Some(name) = declarator.child_of(f.name, k.identifier) else { continue };
        let is_token = |of: Node<'t>, kind, field| of.is(kind) && of.text_of(field) == Some("InjectionToken");
        let annotated = declarator.child(f.type_name).and_then(|annotation| annotation.named_child(0)).filter(|of| is_token(*of, k.generic_type, f.name));
        let made = annotated.or_else(|| declarator.child(f.value).filter(|of| is_token(*of, k.new_expression, f.constructor)));
        if let Some(stated) = made.and_then(|made| first_type_argument(made)).filter(|stated| !stated.is_empty()) {
            types.insert(name.text().into(), stated.into());
        }
    }
    types
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{first, with_tree};

    /// A type and its token as `Club@token`.
    fn said(stated: Option<InjectedType>) -> String {
        stated
            .map_or_else(|| "nothing".to_string(), |stated| format!("{}{}", stated.of, stated.qualifier.map_or_else(String::new, |token| format!("@{token}"))))
    }

    /// The type of the value that `const club = …` has.
    fn initial(value: &str) -> String {
        with_tree(&format!("const STAND = new InjectionToken<Stand>('stand');\nfunction run() {{ const club = {value}; }}"), |index| {
            let declarator = index.tree.nodes().filter(|node| node.is(kinds().variable_declarator)).last().unwrap();
            said(initializer_type(index, declarator.child(fields().value).unwrap()))
        })
    }

    #[test]
    fn a_container_is_asked_for_a_type() {
        assert_eq!(initial("inject(ClubService)"), "ClubService");
        assert_eq!(initial("this.container.get<Clubs>(TYPES.Clubs)"), "Clubs@TYPES.Clubs");
        assert_eq!(initial("container.get<Clubs>(Clubs)"), "Clubs");
        assert_eq!(initial("await kernel.getAsync(TYPES.Clubs)"), "@TYPES.Clubs");
        assert_eq!(initial("app.get(ClubService, { strict: false })"), "ClubService");
        assert_eq!(initial("injector.get(ClubService, null)"), "ClubService");
        assert_eq!(initial("inject(forwardRef(() => ClubService))"), "ClubService");
        assert_eq!(initial("inject(STAND)"), "Stand@STAND");
        for none in ["app.get(CLUBS)", "container.get(ClubService, 'a')", "clubs.get(ClubService)", "inject(load())", "container.getAll(ClubService)"] {
            assert_eq!(initial(none), "nothing", "{none}");
        }
    }

    #[test]
    fn a_name_or_a_tag_chooses_a_registration() {
        assert_eq!(initial(r#"container.getNamed<Clock>(TYPES.Clock, "match")"#), "Clock@match");
        assert_eq!(initial("container.getNamed<Clock>(TYPES.Clock, MATCH)"), "Clock@MATCH");
        assert_eq!(initial("container.getNamed<Clock>(TYPES.Clock, load())"), "Clock@TYPES.Clock");
        assert_eq!(initial(r#"container.getNamed<Clock>(Clock, "")"#), "Clock");
        assert_eq!(initial("container.getTagged<Clock>(Clock, 'half', 2)"), "Clock@half=2");
        assert_eq!(initial("container.getTagged<Clock>(Clock, 'half', half.last)"), "Clock@half=half.last");
        assert_eq!(initial("container.getTagged<Clock>(Clock, 'half')"), "Clock");
    }

    #[test]
    fn a_value_says_its_class() {
        assert_eq!(initial("new league.Club<Player>()"), "Club");
        assert_eq!(initial("reactive(new Club() as any)"), "Club");
        assert_eq!(initial("(value as Club)!"), "Club");
        assert_eq!(initial("inject(CLUBS) as Club"), "Club@CLUBS");
        assert_eq!(initial("(value as unknown) as Club"), "Club");
        assert_eq!(initial("value as string"), "nothing");
        let promised = "const loadSquad = () => import('./squad.js');\nconst club = loadSquad().then((squad) => new squad.Index());";
        with_tree(promised, |index| {
            let call = index.tree.nodes().find(|node| node.is(kinds().call_expression) && node.text().ends_with("new squad.Index())")).unwrap();
            assert_eq!(constructed_class(index, Some(call)).as_deref(), Some("Promise<Index>"));
        });
    }

    #[test]
    fn a_decorator_says_what_is_injected() {
        let injected = |decorators: &str, declared: Option<&str>| {
            with_tree(&format!("const STAND = new InjectionToken<Stand>('stand');\nclass Club {{ constructor({decorators} stand) {{}} }}"), |index| {
                let injection = injection_of(index, first(index, kinds().required_parameter), declared);
                format!("{}@{}", injection.of.unwrap_or_default(), injection.qualifier.unwrap_or_default())
            })
        };
        assert_eq!(injected("@Inject(STAND)", None), "Stand@STAND");
        assert_eq!(injected("@Inject(STAND)", Some("Stand")), "@STAND");
        assert_eq!(injected("@Inject(Stand)", None), "Stand@");
        assert_eq!(injected("@Inject(Stand)", Some("Stand | undefined")), "@");
        assert_eq!(injected("@Inject(OldStand)", Some("Stand")), "@OldStand");
        assert_eq!(injected(r#"@inject(TYPES.Stand) @named("north")"#, Some("Stand")), "@north");
        assert_eq!(injected(r#"@tagged("side", NORTH)"#, Some("Stand")), "@side=NORTH");
        assert_eq!(injected(r#"@tagged("side", sides[0])"#, None), "@side=sides[0]");
        assert_eq!(injected("@Optional @tagged(side(), 1)", None), "@");
    }

    /// The type of the receiver of `club.save()`.
    fn receiver(text: &str) -> String {
        with_tree(text, |index| {
            let call = index.tree.nodes().find(|node| node.is(kinds().call_expression) && node.text().ends_with(".save()")).unwrap();
            said(receiver_type_of_call(index, call))
        })
    }

    #[test]
    fn a_receiver_has_the_type_of_its_block() {
        assert_eq!(receiver("function run(club) { if (club) { const club: Club = load(); club.save() } }"), "Club");
        assert_eq!(receiver("function run(club) { if (club) { const club = new Club(); club.save() } }"), "Club");
        assert_eq!(receiver("function run(club) { if (club) { club.save();\nconst club = new Club() } }"), "nothing");
        assert_eq!(receiver("function run(club) { const club = new Club(); club.save() }"), "nothing");
        assert_eq!(receiver("function run(club) { if (club instanceof Club) club.save() }"), "Club");
        assert_eq!(receiver("function run() { container.get(ClubService).save() }"), "ClubService");
        assert_eq!(receiver("function run() { (club as Club).save() }"), "Club");
        assert_eq!(receiver("function run() { this.club.save() }"), "nothing");
    }

    #[test]
    fn a_text_names_the_type_of_a_receiver() {
        for (text, is_type) in [
            ("Club | null", true),
            ("league.Repo<Club>", true),
            ("Club[]", false),
            ("string", false),
            ("Club | Team", false),
            ("() => Club", false),
            ("Map<Club>", false),
        ] {
            assert_eq!(names_receiver_type(text), is_type, "{text}");
        }
        assert_eq!(
            ["Clock", "Clock | undefined", "Clock<Match>", "Clocks", "Clock.Match"].map(|declared| restates_type("Clock", declared)),
            [true, true, true, false, false]
        );
    }
}
