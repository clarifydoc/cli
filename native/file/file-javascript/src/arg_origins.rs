//! Where the arguments of a call come from.
//!
//! A value that ends in the address of a request is followed back to the screen: to a literal, to a parameter of a function
//! around it, to a prop, or to what the router reads of the address of the page. One wrapper around it is named
//! (`Number(id)`, `` `${id}` ``, `() => props.clubId`). A value that is made of a known one says how: read off a collection by it
//! (`clubStore.clubs[props.clubId].id`), answered by a function for it (`getSeasonId(props.clubId)`), or a member of what a
//! composable answers for it (`const { club } = useClub(() => props.clubId)`).

use std::cell::{Cell, OnceCell};

use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupMap;
use model::without_space;

use crate::index::{Index, Names};
use crate::per_node::PerNode;
use crate::records::{ArgumentOrigin, DerivedLocal, Origin, Step, Text};
use crate::shared::node_helpers::{is_function, unquoted};
use crate::string_constants::{is_key, without_quote_marks};
use crate::syntax::{fields, kinds, Steps};

mod own_kinds {
    file_tree::kinds! {
        crate::family();
        kinds: string_fragment;
        fields: ;
    }
}

const PARAMETER: &str = "param";
const PROP: &str = "prop";
const LITERAL: &str = "literal";
const INVOKED: &str = "invoked";
const FROM_ROUTE: &str = "route-param";
const FROM_QUERY: &str = "query-param";
const LOOKUP: &str = "lookup";
const HELPER: &str = "helper";
const RETURNED: &str = "returned";

pub struct FoundOrigin<'t> {
    pub origin: Origin<'t>,
    pub transform: Option<Text<'t>>,
    pub derivation: Vec<Step<'t>>,
}
pub struct FilterOrigin<'t> {
    pub field: Text<'t>,
    pub origin: Origin<'t>,
    pub transform: Option<Text<'t>>,
}

/// What is asked of a file again and again.
#[derive(Default)]
pub struct OriginFacts<'t> {
    reads_address: OnceCell<bool>,
    watches_values: OnceCell<bool>,
    /// The first binding of each name that the declarations directly in a scope make.
    bindings: PerNode<LookupMap<&'t str, Binding<'t>>>,
}

/// What a name is declared as: a value, or a member of one.
#[derive(Clone, Copy)]
struct Binding<'t> {
    value: Node<'t>,
    key: Option<&'t str>,
}

impl<'t> Binding<'t> {
    fn whole(self) -> Option<Node<'t>> {
        self.key.is_none().then_some(self.value)
    }
}

/// An origin, and the steps by which the value at hand was made of it.
#[derive(Clone)]
struct Found<'t> {
    origin: Origin<'t>,
    steps: Vec<Step<'t>>,
}

impl<'t> Found<'t> {
    fn named(kind: &'static str, name: impl Into<Text<'t>>) -> Self {
        Origin { kind, name: Some(name.into()), ..Origin::default() }.into()
    }

    fn literal(value: impl Into<Text<'t>>) -> Self {
        Origin { kind: LITERAL, value: Some(value.into()), ..Origin::default() }.into()
    }

    fn is_literal(&self) -> bool {
        self.origin.kind == LITERAL
    }

    fn then(mut self, step: Step<'t>) -> Self {
        self.steps.push(step);
        self
    }

    /// Property `prop` of a record that was looked up (`club.value.id`), or of a member of what a composable answers.
    ///
    // port: src/extractors/plugins/javascript/arg-origins.ts#readOffLookup@ca2c77368ba6
    fn read_off(mut self, prop: &str) -> Option<Self> {
        let last = self.steps.last_mut().filter(|last| [LOOKUP, RETURNED].contains(&last.kind))?;
        last.field = Some(match last.field.take().filter(|field| !field.is_empty()) {
            Some(field) => format!("{field}.{prop}").into(),
            None => prop.to_string().into(),
        });
        Some(self)
    }

    /// Whether it ends in a whole record: one that was looked up and no property read of it, or a member of what a composable
    /// answers, with its `.value` or without.
    ///
    // port: src/extractors/plugins/javascript/arg-origins.ts#wholeRecord@23cd76df8277
    fn is_whole_record(&self) -> bool {
        self.steps.last().is_some_and(|last| match last.kind {
            LOOKUP => last.field.is_none(),
            RETURNED => last.field.as_ref().is_none_or(|field| field == "value"),
            _ => false,
        })
    }

    // port: src/extractors/plugins/javascript/arg-origins.ts#split@055c0a83e71f
    fn argument(self, index: u32, field: Option<Text<'t>>, transform: Option<Text<'t>>) -> ArgumentOrigin<'t> {
        ArgumentOrigin { index, origin: self.origin, derivation: self.steps, field, transform }
    }

    fn found(self, transform: Option<Text<'t>>) -> FoundOrigin<'t> {
        FoundOrigin { origin: self.origin, transform, derivation: self.steps }
    }
}

impl<'t> From<Origin<'t>> for Found<'t> {
    fn from(origin: Origin<'t>) -> Self {
        Found { origin, steps: Vec::new() }
    }
}

/// Where the arguments of a call come from, where one of them is more than a literal.
///
// port: src/extractors/plugins/javascript/arg-origins.ts#argOriginsOf@8c6d55c07c3f
pub fn arg_origins_of<'t>(index: &Index<'t>, node: Node<'t>) -> Vec<ArgumentOrigin<'t>> {
    let (k, f) = (kinds(), fields());
    if !node.is_one_of(&[k.call_expression, k.new_expression]) {
        return Vec::new();
    }
    let given = arguments_of(node);
    if given.is_empty() || given.len() > 8 || given.iter().any(|argument| argument.is(k.spread_element)) {
        return Vec::new();
    }
    // `mutation.mutate({ clubId, name })`: every property is what the callback is given.
    let callee = node.child_of(f.function, k.member_expression);
    let invokes = callee.and_then(|callee| callee.text_of(f.property)).is_some_and(|name| INVOKED_CALLBACK.1.contains(&name));
    let reader = Reader::new(index);
    let mut out = Vec::new();
    for (at, argument) in (0..).zip(given) {
        if argument.is(k.object) {
            reader.field_origins(argument, at, "", u32::from(invokes), &mut out);
            continue;
        }
        // `useSquad(() => props.clubId)`: a getter that the composable reads with `toValue`.
        let (value, transform) = match getter_body(argument) {
            Some(body) => (unwrap(index, body).0, Some("getter".into())),
            None => unwrap(index, argument),
        };
        out.extend(reader.origin_of(value, 0).map(|found| found.argument(at, None, transform)));
    }
    if out.iter().all(|argument| argument.origin.kind == LITERAL) {
        return Vec::new();
    }
    out
}

/// The body of a getter: an arrow without parameters that answers an expression.
///
// port: src/extractors/plugins/javascript/arg-origins.ts#getterBody@80c9031fb258
fn getter_body(argument: Node<'_>) -> Option<Node<'_>> {
    let (k, f) = (kinds(), fields());
    if !argument.is(k.arrow_function) || argument.child(f.parameter).is_some() {
        return None;
    }
    if argument.child(f.parameters).is_some_and(|parameters| parts_of(parameters).next().is_some()) {
        return None;
    }
    argument.child(f.body).filter(|body| !body.is(k.statement_block))
}

/// The callback that a library calls with what is handed to one of its methods, and those methods: `mutationFn` of TanStack Query
/// is given what `mutation.mutate(x)` is.
// port: src/extractors/plugins/javascript/arg-origins.ts#INVOKED_CALLBACKS@e997902e56a6
// port: src/extractors/plugins/javascript/arg-origins.ts#INVOKER_METHODS@a44a8f2a38be
const INVOKED_CALLBACK: (&str, [&str; 2]) = ("mutationFn", ["mutate", "mutateAsync"]);

/// The methods whose argument a function is called with, where it is such a callback.
///
// port: src/extractors/plugins/javascript/arg-origins.ts#invokerOf@b7e2ce54547d
fn invoker_of<'t>(function: Node<'t>) -> Option<Vec<Text<'t>>> {
    let (k, f) = (kinds(), fields());
    let pair = function.parent().filter(|pair| pair.is(k.pair) && pair.child(f.value) == Some(function))?;
    let (name, methods) = INVOKED_CALLBACK;
    (key_name(pair.child(f.key))? == name).then(|| methods.map(Text::from).to_vec())
}

/// A key that is a word, or the text of one that is a string.
fn key_name(key: Option<Node<'_>>) -> Option<Text<'_>> {
    key.filter(|key| key.is(kinds().property_identifier)).map(|key| key.text().into()).or_else(|| string_value(key))
}

/// Where a name stands in a pattern: `path.id` for `clubId` in `{ path: { id: clubId } }`.
///
// port: src/extractors/plugins/javascript/arg-origins.ts#fieldPath@92c31794077b
fn field_path(pattern: Node, name: &str, prefix: &str) -> Option<String> {
    let (k, f) = (kinds(), fields());
    for part in pattern.named_children() {
        let is_short = part.is(k.shorthand_property_identifier_pattern) && part.text() == name;
        if is_short || (part.is(k.object_assignment_pattern) && part.text_of(f.left) == Some(name)) {
            return Some(format!("{prefix}{name}"));
        }
        if !part.is(k.pair_pattern) {
            continue;
        }
        let Some(key) = part.text_of(f.key).filter(|key| !key.is_empty()) else { continue };
        let Some(value) = part.child(f.value).and_then(without_default) else { continue };
        if value.is(k.identifier) && value.text() == name {
            return Some(format!("{prefix}{key}"));
        }
        if value.is(k.object_pattern) {
            let inner = field_path(value, name, &format!("{prefix}{key}."));
            if inner.is_some() {
                return inner;
            }
        }
    }
    None
}

/// What a pattern binds without the value that stands in for a missing one.
fn without_default(pattern: Node<'_>) -> Option<Node<'_>> {
    if pattern.is(kinds().assignment_pattern) {
        pattern.child(fields().left)
    } else {
        Some(pattern)
    }
}

/// The keys of the options of a request that hold values of its address: `path` and `query` of hey-api, `params` of openapi-fetch.
// port: src/extractors/plugins/javascript/arg-origins.ts#URL_VALUE_KEYS@a63941fdbdfd
const ADDRESS_KEYS: &[&str] = &["path", "query", "params"];

/// The fields that the filter of a data statement compares with a value of known origin: `author.id` in `{ author: { id } }`.
/// Literals are left out, and a value that is made of another one is not what it compares.
///
// port: src/extractors/plugins/javascript/arg-origins.ts#filterOrigins@7e4c1a03cdcc
pub fn filter_origins<'t>(index: &Index<'t>, object: Node<'t>) -> Option<Vec<FilterOrigin<'t>>> {
    let mut out = Vec::new();
    Reader::new(index).field_origins(object, 0, "", 1, &mut out);
    let known = out.into_iter().filter(|found| found.origin.kind != LITERAL && found.derivation.is_empty());
    let known: Vec<_> = known.filter_map(|found| Some(FilterOrigin { field: found.field?, origin: found.origin, transform: found.transform })).collect();
    (!known.is_empty()).then_some(known)
}

/// Functions that hand on what they are given in another form.
// port: src/extractors/plugins/javascript/arg-origins.ts#WRAPPERS@2c7ffa3f7b52
const WRAPPERS: &[&str] = &["Number", "String", "parseInt", "parseFloat", "encodeURIComponent", "encodeURI", "BigInt"];

/// The wrappers of Vue around a value: `computed(() => Number(route.params.id))`, `ref(id)`, `toValue(clubId)`.
const REACTIVE_WRAPPERS: &[&str] = &["computed", "ref", "toRef", "unref", "toValue"];

/// What stands under the wrappers of a value, and the name of the outermost.
///
// port: src/extractors/plugins/javascript/arg-origins.ts#unwrap@693d713970d6
pub fn unwrap<'t>(_: &Index<'t>, node: Node<'t>) -> (Node<'t>, Option<Text<'t>>) {
    let k = kinds();
    let mut node = node;
    let mut transform: Option<&str> = None;
    for _ in 0..4 {
        if node.is_one_of(&[k.parenthesized_expression, k.non_null_expression, k.as_expression, k.satisfies_expression]) {
            node = node.named_child(0).unwrap_or(node);
        } else if let Some((name, value)) = wrapped_by_call(node).or_else(|| wrapped_by_template(node)) {
            transform = transform.or(Some(name));
            node = value;
        } else {
            break;
        }
    }
    (node, transform.map(Text::Borrowed))
}

fn wrapped_by_call(call: Node<'_>) -> Option<(&str, Node<'_>)> {
    let (k, f) = (kinds(), fields());
    if !call.is(k.call_expression) {
        return None;
    }
    let name = call.child_of(f.function, k.identifier)?.text();
    let given = arguments_of(call);
    let first = *given.first()?;
    if WRAPPERS.contains(&name) {
        return Some((name, first));
    }
    if given.len() != 1 || !REACTIVE_WRAPPERS.contains(&name) {
        return None;
    }
    let body = if first.is(k.arrow_function) { first.child(f.body)? } else { first };
    (!body.is(k.statement_block)).then_some((name, body))
}

fn wrapped_by_template(template: Node<'_>) -> Option<(&'static str, Node<'_>)> {
    let k = kinds();
    if !template.is(k.template_string) || template.named_children().any(|part| part.is(own_kinds::kinds().string_fragment)) {
        return None;
    }
    let mut holes = template.named_children().filter(|part| part.is(k.template_substitution));
    let hole = holes.next().filter(|_| holes.next().is_none())?;
    Some(("template", hole.named_child(0).unwrap_or(template)))
}

/// Calls that answer what the router or a component holds, or a wrapper around it, and never something made for a value.
// port: src/extractors/plugins/javascript/arg-origins.ts#NOT_COMPOSABLES@e8f90a26dc59
#[rustfmt::skip]
const NOT_COMPOSABLES: &[&str] = &[
    "defineProps", "withDefaults", "toRefs", "toRef", "storeToRefs", "useRoute", "useRouter", "useParams", "useSearchParams",
    "useLocalSearchParams", "reactive", "readonly",
];

/// The hooks of TanStack Query whose `data` is what the options fetch.
// port: src/extractors/plugins/javascript/arg-origins.ts#QUERY_HOOKS@2d4fbd748751
const QUERY_HOOKS: &[&str] = &["useQuery", "useSuspenseQuery", "useInfiniteQuery", "useSuspenseInfiniteQuery"];

/// A parameter: the function that has it, its place, and whether it is the whole of it and not a part.
struct ParameterSite<'t> {
    function: Node<'t>,
    index: u32,
    is_whole: bool,
    /// What the parameter binds, without its default.
    pattern: Option<Node<'t>>,
}

/// How values are followed back from one question.
struct Reader<'i, 't> {
    index: &'i Index<'t>,
    /// The locals of a composable are read: its parameters are the values, and not the address of a page.
    in_composable: bool,
    /// How many watched values are being followed, one inside the other.
    watching: Cell<u32>,
}

impl<'i, 't> Reader<'i, 't> {
    fn new(index: &'i Index<'t>) -> Self {
        Reader { index, in_composable: false, watching: Cell::new(0) }
    }

    fn unwrapped(&self, node: Node<'t>) -> Node<'t> {
        unwrap(self.index, node).0
    }

    /// Whether the file has a word of the router or of the props of a component. No declaration is read for one that has none.
    ///
    // port: src/extractors/plugins/javascript/arg-origins.ts#readsUrl@6825809ba46e
    // port: src/extractors/plugins/javascript/arg-origins.ts#URL_WORDS@83cb0eb4c16e
    fn reads_address(&self) -> bool {
        let words = || js_regex!(r"params|query|\$route|paramMap|useParams|useRoute|useSearchParams|props|defineProps").test(self.index.text);
        self.in_composable || *self.index.origin_facts().reads_address.get_or_init(words)
    }

    /// The properties of an object whose value is known, by their path. Of the options of a request only those are read that hold
    /// values of its address (`getClub({ path: { id } })`): that is depth 0.
    ///
    // port: src/extractors/plugins/javascript/arg-origins.ts#fieldOrigins@ac2ec1bdc6a4
    fn field_origins(&self, object: Node<'t>, at: u32, prefix: &str, depth: u32, out: &mut Vec<ArgumentOrigin<'t>>) {
        let (k, f) = (kinds(), fields());
        if depth > 2 {
            return;
        }
        for part in object.named_children() {
            // `mutateAsync({ ...club.value, archived: true })`: the record stands for the properties that it holds.
            if part.is(k.spread_element) && depth > 0 {
                let spread = parts_of(part).next().filter(|_| prefix.is_empty());
                let found = spread.and_then(|spread| self.origin_of(self.unwrapped(spread), 0));
                if let Some(found) = found.filter(Found::is_whole_record) {
                    // It may overwrite what stands before it.
                    out.retain(|earlier| earlier.index != at);
                    out.push(found.argument(at, None, None));
                }
                continue;
            }
            if part.is(k.shorthand_property_identifier) && depth > 0 {
                let found = self.identifier_origin(part, part.text(), 0);
                out.extend(found.map(|found| found.argument(at, Some(format!("{prefix}{}", part.text()).into()), None)));
                continue;
            }
            if !part.is(k.pair) {
                continue;
            }
            let (Some(key), Some(value)) = (key_name(part.child(f.key)), part.child(f.value)) else { continue };
            if depth == 0 {
                if ADDRESS_KEYS.contains(&&*key) && value.is(k.object) {
                    self.field_origins(value, at, &format!("{key}."), 1, out);
                }
                continue;
            }
            if !is_key(&key) {
                continue;
            }
            if value.is(k.object) {
                self.field_origins(value, at, &format!("{prefix}{key}."), depth + 1, out);
                continue;
            }
            let (value, transform) = unwrap(self.index, value);
            let found = self.origin_of(value, 0);
            out.extend(found.map(|found| found.argument(at, Some(format!("{prefix}{key}").into()), transform)));
        }
    }

    // port: src/extractors/plugins/javascript/arg-origins.ts#originOf@131726f9cb0e
    fn origin_of(&self, node: Node<'t>, depth: u32) -> Option<Found<'t>> {
        let (k, f) = (kinds(), fields());
        if depth > 4 {
            return None;
        }
        if node.is(k.string) {
            return string_value(Some(node)).map(Found::literal);
        }
        if node.is(k.number) {
            return Some(Found::literal(node.text()));
        }
        if node.is(k.template_string) {
            let is_whole = !node.named_children().any(|part| part.is(k.template_substitution));
            return is_whole.then(|| Found::literal(joined(node.named_children())));
        }
        if node.is(k.member_expression) {
            return self.member_origin(node, depth);
        }
        if node.is(k.subscript_expression) {
            let object = node.child(f.object);
            return self.parameter_read(node, depth).or_else(|| self.lookup_of(node, object?, depth));
        }
        if node.is(k.call_expression) {
            return self.call_origin(node, depth);
        }
        node.is(k.identifier).then(|| self.identifier_origin(node, node.text(), depth)).flatten()
    }

    // port: src/extractors/plugins/javascript/arg-origins.ts#originOf@131726f9cb0e
    fn member_origin(&self, node: Node<'t>, depth: u32) -> Option<Found<'t>> {
        let (k, f) = (kinds(), fields());
        // `query.data.value?.squad`, `query = useQuery(computed(() => clubQuery(toValue(clubId))))`: what the query fetches.
        if node.text().contains("data") {
            let fetched = self.query_data_of(node, depth);
            if fetched.is_some() {
                return fetched;
            }
        }
        let object = node.child(f.object);
        let holder = object.filter(|object| object.is(k.identifier));
        // `clubId.value`, where `clubId = computed(() => route.params.id)`: what the wrapper holds.
        if let Some(holder) = holder.filter(|_| node.text_of(f.property) == Some("value") && self.reads_address()) {
            let is_parameter = self.parameter_of(holder, holder.text()).is_some();
            match if is_parameter { None } else { self.binding_of(holder, holder.text()) } {
                Some(Binding { value, key: None }) => {
                    let (held, transform) = unwrap(self.index, value);
                    let origin = self.origin_of(held, depth + 1);
                    // `ref(0)` is state that the component changes: what it holds first is no origin.
                    return origin.filter(|origin| !(origin.is_literal() && transform.as_deref() == Some("ref")));
                }
                // `const { clubId } = toRefs(props)` and `clubId.value`: the prop.
                Some(Binding { value, key: Some(key) }) if self.is_props_source(self.unwrapped(value), depth + 1) => {
                    return Some(Found::named(PROP, key));
                }
                _ => {}
            }
        }
        let name = node.text_of(f.property).filter(|name| is_key(name));
        if let (Some(object), Some(name)) = (object, name) {
            // `label.id` of what an invoked callback is given: that property of it.
            if let Some(mut found) = holder.and_then(|holder| self.parameter_of(holder, holder.text())).filter(|found| found.origin.kind == INVOKED) {
                let field = found.origin.field.take().filter(|field| !field.is_empty());
                found.origin.field = Some(field.map_or(name.into(), |field| format!("{field}.{name}").into()));
                return Some(found);
            }
            if self.reads_address() && self.is_props_object(object, depth + 1) {
                return Some(Found::named(PROP, name));
            }
            // `this.clubId` in a Vue component with `props: { clubId }`.
            if object.is(k.this) && is_option_prop(node, name) {
                return Some(Found::named(PROP, name));
            }
        }
        let read = self.parameter_read(node, depth);
        if read.is_some() {
            return read;
        }
        let (object, name) = (object?, name.filter(|_| self.reads_address())?);
        // `clubState.club`, `clubState = useClub(() => props.clubId)`: a member of what a composable answers for the value.
        let free = holder.filter(|holder| self.parameter_of(*holder, holder.text()).is_none());
        let held = free.and_then(|holder| self.binding_of(holder, holder.text())).and_then(Binding::whole);
        let member = held.and_then(|value| self.returned_member_of(self.unwrapped(value), name, depth));
        // `club.value.id`, `club.id`: a property of what was looked up by a known value.
        member.or_else(|| self.origin_of(object, depth + 1)?.read_off(name))
    }

    // port: src/extractors/plugins/javascript/arg-origins.ts#originOf@131726f9cb0e
    fn call_origin(&self, call: Node<'t>, depth: u32) -> Option<Found<'t>> {
        let (k, f) = (kinds(), fields());
        let callee = call.child(f.function)?;
        if callee.is(k.identifier) {
            // `toRef(props, "clubId")`: that prop.
            if callee.text() == "toRef" {
                let given = arguments_of(call);
                let name = string_value(given.get(1).copied()).filter(|name| !name.is_empty());
                if let Some(name) = name.filter(|_| self.is_props_object(given[0], depth + 1)) {
                    return Some(Found::named(PROP, name));
                }
            }
            // `getSeasonId(props.clubId)`: what a function answers for the value.
            return self.helper_of(call, callee.text(), depth);
        }
        // `searchParams.get("q")`, `route.snapshot.paramMap.get("id")`.
        if !callee.is(k.member_expression) || callee.text_of(f.property) != Some("get") {
            return None;
        }
        let key = string_value(first_argument(call)).filter(|key| !key.is_empty())?;
        let object = callee.child(f.object)?;
        let kind =
            self.parameters_object(object, depth + 1).or_else(|| match object.is(k.member_expression).then(|| object.text_of(f.property)).flatten()? {
                "paramMap" => Some(FROM_ROUTE),
                "queryParamMap" => Some(FROM_QUERY),
                _ => None,
            });
        Some(Found::named(kind?, key))
    }

    /// `clubStore.clubs[props.clubId]`: the origin of the key, and that it was looked up there. Where the head of the chain holds
    /// what a call answers (`useClubStore()`), that is the store.
    ///
    // port: src/extractors/plugins/javascript/arg-origins.ts#lookupOf@d99b0f3c504e
    fn lookup_of(&self, node: Node<'t>, collection: Node<'t>, depth: u32) -> Option<Found<'t>> {
        let (k, f) = (kinds(), fields());
        let index = node.child(f.index)?;
        let object = without_space(collection.text());
        let object = js_regex!(r"\?\.", "g").replace(object.strip_suffix("?.").unwrap_or(&object), ".");
        if !js_regex!(r"^(?:this\.)?[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$").test(&*object) || !self.reads_address() {
            return None;
        }
        if self.parameters_object(collection, depth + 1).is_some() || self.is_props_object(collection, depth + 1) {
            return None;
        }
        let key = self.origin_of(self.unwrapped(index), depth + 1).filter(|key| !key.is_literal())?;
        let head = object.split_once('.').map(|(head, _)| head).filter(|head| *head != "this");
        let head = head.filter(|head| self.parameter_of(node, head).is_none());
        let held = head.and_then(|head| self.binding_of(node, head)).and_then(Binding::whole).map(|value| self.unwrapped(value));
        let factory = held.filter(|held| held.is(k.call_expression)).and_then(|held| held.child_of(f.function, k.identifier));
        Some(key.then(Step {
            kind: LOOKUP,
            line: self.index.line(node),
            from: factory.map(|factory| factory.text().into()),
            from_line: held.filter(|_| factory.is_some()).map(|held| self.index.line(held)),
            object: Some(object.into()),
            ..Step::default()
        }))
    }

    /// `helper(value, "literal", …)`: where one argument is of known origin and the others are literals, the answer is made of it.
    ///
    // port: src/extractors/plugins/javascript/arg-origins.ts#helperOf@78d125f8a800
    fn helper_of(&self, call: Node<'t>, name: &'t str, depth: u32) -> Option<Found<'t>> {
        if WRAPPERS.contains(&name) || name == "defineProps" || name == "withDefaults" {
            return None;
        }
        let given = arguments_of(call);
        if given.is_empty() || given.len() > 4 || !self.reads_address() {
            return None;
        }
        let mut known = None;
        for (at, argument) in (0..).zip(given) {
            if argument.is(kinds().spread_element) {
                return None;
            }
            let origin = self.origin_of(self.unwrapped(argument), depth + 1)?;
            if !origin.is_literal() && known.replace((at, origin)).is_some() {
                return None;
            }
        }
        let (at, origin) = known?;
        Some(origin.then(Step { kind: HELPER, name: Some(name.into()), line: self.index.line(call), index: Some(at), ..Step::default() }))
    }

    /// A name that is read at a node: a parameter of a function around it, or a local that the router or a component fills.
    ///
    // port: src/extractors/plugins/javascript/arg-origins.ts#identifierOrigin@7e80d0638e11
    fn identifier_origin(&self, node: Node<'t>, name: &str, depth: u32) -> Option<Found<'t>> {
        let parameter = self.parameter_of(node, name);
        if parameter.is_some() || !self.reads_address() {
            return parameter;
        }
        let bound = self.binding_of(node, name)?;
        let held = self.unwrapped(bound.value);
        let Some(key) = bound.key else { return self.origin_of(held, depth + 1) };
        // `const { clubId } = defineProps<…>()`, `= toRefs(props)`, `= props`: the prop.
        if self.is_props_source(held, depth + 1) {
            return Some(Found::named(PROP, key));
        }
        // `const { id } = useParams()`, `const { id: clubId } = this.props.match.params`.
        if let Some(kind) = self.parameters_object(bound.value, depth + 1) {
            return Some(Found::named(kind, key));
        }
        // `const { data } = useQuery(clubQuery(props.clubId))`: what the query fetches.
        let fetched = if key == "data" { self.query_result_of(held, &[], depth) } else { None };
        fetched.or_else(|| self.returned_member_of(held, key, depth))
    }

    /// `query.data.value.squad`, where `query` holds the answer of a hook: what its options fetch, and the properties read of it.
    ///
    // port: src/extractors/plugins/javascript/arg-origins.ts#queryDataOf@b4e9c0c8c3ad
    fn query_data_of(&self, node: Node<'t>, depth: u32) -> Option<Found<'t>> {
        let (k, f) = (kinds(), fields());
        let mut path: Vec<&str> = Vec::new();
        let mut head = node;
        loop {
            let inner = if head.is(k.non_null_expression) {
                head.named_child(0)
            } else if head.is(k.member_expression) {
                path.push(head.child_of(f.property, k.property_identifier)?.text());
                head.child(f.object)
            } else {
                break;
            };
            head = inner?;
        }
        path.reverse();
        if !head.is(k.identifier) || self.parameter_of(head, head.text()).is_some() {
            return None;
        }
        let bound = self.binding_of(head, head.text())?;
        let read = match bound.key {
            None => path.strip_prefix(&["data"])?,
            // `const { data } = useQuery(…)` and `data.value.squad`.
            Some("data") => &path,
            Some(_) => return None,
        };
        self.query_result_of(self.unwrapped(bound.value), read, depth)
    }

    /// What `useQuery(options)` fetches: the origin of the value that its options are made for. The function that makes them is
    /// the last step, and the properties read of the answer are its field.
    ///
    // port: src/extractors/plugins/javascript/arg-origins.ts#queryResultOf@8e8a79257281
    fn query_result_of(&self, call: Node<'t>, path: &[&str], depth: u32) -> Option<Found<'t>> {
        let (k, f) = (kinds(), fields());
        if !call.is(k.call_expression) || depth > 4 {
            return None;
        }
        call.child_of(f.function, k.identifier).filter(|hook| QUERY_HOOKS.contains(&hook.text()))?;
        let first = first_argument(call)?;
        let answered = |function: Node<'t>| getter_body(function).or_else(|| single_return(function));
        let options = if first.is(k.object) {
            let fetches = |part: &Node<'t>| part.is(k.pair) && part.text_of(f.key) == Some("queryFn");
            answered(first.named_children().find(fetches)?.child(f.value)?)?
        } else if first.is(k.call_expression) && first.text_of(f.function) == Some("computed") {
            // Where the body is an expression, what is unwrapped is the same.
            answered(first_argument(first)?)?
        } else {
            answered(first).unwrap_or(first)
        };
        let mut found = self.origin_of(self.unwrapped(options), depth + 1).filter(|found| !found.is_literal())?;
        let last = found.steps.last_mut().filter(|last| last.kind == HELPER && last.field.is_none())?;
        let read = path.strip_prefix(&["value"]).unwrap_or(path);
        last.field = (!read.is_empty()).then(|| read.join(".").into());
        last.query = true;
        Some(found)
    }

    /// `useClub(() => props.clubId)`, read for a member: one argument comes from somewhere, and the member is made of it if the
    /// composable says so.
    ///
    // port: src/extractors/plugins/javascript/arg-origins.ts#returnedMemberOf@178625e92ba0
    fn returned_member_of(&self, call: Node<'t>, key: &'t str, depth: u32) -> Option<Found<'t>> {
        let (k, f) = (kinds(), fields());
        if !call.is(k.call_expression) || depth > 4 {
            return None;
        }
        let name = call.child_of(f.function, k.identifier)?.text();
        let given = arguments_of(call);
        if WRAPPERS.contains(&name) || NOT_COMPOSABLES.contains(&name) || given.is_empty() || given.len() > 4 || !self.reads_address() {
            return None;
        }
        let mut known = None;
        for (at, argument) in (0..).zip(given) {
            if argument.is(k.spread_element) {
                return None;
            }
            let origin = self.origin_of(self.unwrapped(getter_body(argument).unwrap_or(argument)), depth + 1);
            if let Some(origin) = origin.filter(|origin| !origin.is_literal()) {
                if known.replace((at, origin)).is_some() {
                    return None;
                }
            }
        }
        let (at, origin) = known?;
        Some(origin.then(Step {
            kind: RETURNED,
            name: Some(name.into()),
            line: self.index.line(call),
            index: Some(at),
            key: Some(key.into()),
            ..Step::default()
        }))
    }

    /// `params.id`, `params["id"]`, where `params` is filled by the router.
    ///
    // port: src/extractors/plugins/javascript/arg-origins.ts#paramRead@755925ba785d
    fn parameter_read(&self, node: Node<'t>, depth: u32) -> Option<Found<'t>> {
        let (k, f) = (kinds(), fields());
        let object = node.child(f.object)?;
        let key = if node.is(k.member_expression) { node.text_of(f.property).map(Text::from) } else { string_value(node.child(f.index)) }?;
        if !js_regex!(r"^[\w$-]+$").test(&*key) {
            return None;
        }
        self.parameters_object(object, depth + 1).map(|kind| Found::named(kind, key))
    }

    /// Whether the router fills an object with the values of the address, and with which: those of its path or of its query.
    ///
    // port: src/extractors/plugins/javascript/arg-origins.ts#paramsObject@3707eb40034a
    fn parameters_object(&self, node: Node<'t>, depth: u32) -> Option<&'static str> {
        let (k, f) = (kinds(), fields());
        if depth > 6 {
            return None;
        }
        let text = without_space(node.text());
        if js_regex!(r"^(?:this\.)?(?:props\.)?match\.params$").test(&*text)
            || js_regex!(r"^(?:this\.)?\$route\.params$").test(&*text)
            || js_regex!(r"^(?:this\.)?(?:route|activatedRoute|activeRoute)\.snapshot\.params$").test(&*text)
        {
            return Some(FROM_ROUTE);
        }
        if js_regex!(r"^(?:this\.)?\$route\.query$").test(&*text)
            || js_regex!(r"^(?:this\.)?(?:route|activatedRoute|activeRoute)\.snapshot\.queryParams$").test(&*text)
        {
            return Some(FROM_QUERY);
        }
        if node.is(k.call_expression) {
            return match node.text_of(f.function)? {
                "useParams" | "useLocalSearchParams" => Some(FROM_ROUTE),
                "useSearchParams" => Some(FROM_QUERY),
                _ => None,
            };
        }
        if node.is(k.member_expression) {
            let owner = node.child(f.object)?;
            return match node.text_of(f.property)? {
                "params" => (self.is_route(owner, depth + 1) || is_request(owner)).then_some(FROM_ROUTE),
                "query" => (self.is_route(owner, depth + 1) || self.is_router(owner) || is_request(owner)).then_some(FROM_QUERY),
                _ => None,
            };
        }
        if !node.is(k.identifier) || self.parameter_of(node, node.text()).is_some() {
            return None;
        }
        let bound = self.binding_of(node, node.text())?;
        match bound.key {
            None => self.parameters_object(self.unwrapped(bound.value), depth + 1),
            // `const { params } = useRoute()`, `const { query } = useRouter()`.
            Some("params") => {
                let is_match = || js_regex!(r"^(?:this\.)?(?:props\.)?match$").test(bound.value.text());
                (self.is_route(bound.value, depth + 1) || is_match()).then_some(FROM_ROUTE)
            }
            Some("query") => (self.is_route(bound.value, depth + 1) || self.is_router(bound.value)).then_some(FROM_QUERY),
            Some(_) => None,
        }
    }

    /// What a name holds that is declared as a value and is no parameter.
    fn held_by(&self, name: Node<'t>) -> Option<Node<'t>> {
        if !name.is(kinds().identifier) || self.parameter_of(name, name.text()).is_some() {
            return None;
        }
        self.binding_of(name, name.text())?.whole().map(|value| self.unwrapped(value))
    }

    /// `useRoute()`, `this.$route`, or a local that holds one.
    ///
    // port: src/extractors/plugins/javascript/arg-origins.ts#routeObject@5220018e6653
    fn is_route(&self, node: Node<'t>, depth: u32) -> bool {
        if depth > 6 {
            return false;
        }
        if node.is(kinds().call_expression) {
            return node.text_of(fields().function) == Some("useRoute");
        }
        js_regex!(r"^(?:this\.)?\$route$").test(node.text()) || self.held_by(node).is_some_and(|held| self.is_route(held, depth + 1))
    }

    /// `useRouter()` of the pages of Next.js, whose `query` has the values of the address, or a local that holds one.
    ///
    // port: src/extractors/plugins/javascript/arg-origins.ts#routerObject@0520d8c39005
    fn is_router(&self, node: Node<'t>) -> bool {
        let is_call = |node: Node| node.is(kinds().call_expression) && node.text_of(fields().function) == Some("useRouter");
        is_call(node) || self.held_by(node).is_some_and(is_call)
    }

    /// A name as a parameter of the innermost function that has it. Where a library runs that function (`mutationFn`), it is what
    /// is handed to the library.
    ///
    // port: src/extractors/plugins/javascript/arg-origins.ts#paramOf@a14a4e158df6
    fn parameter_of(&self, at: Node<'t>, name: &str) -> Option<Found<'t>> {
        let k = kinds();
        let ParameterSite { function, index, is_whole, pattern } = parameter_site(at, name)?;
        let invoked = |via, field: Option<String>| -> Found<'t> {
            Origin { kind: INVOKED, via: Some(via), index: Some(index), field: field.map(Text::from), ..Origin::default() }.into()
        };
        if is_whole {
            if let Some(via) = invoker_of(function) {
                return Some(invoked(via, None));
            }
            let watched = if index == 0 { self.watched_value(function, None) } else { None };
            let parameter = || Origin { kind: PARAMETER, name: Some(name.to_string().into()), index: Some(index), ..Origin::default() }.into();
            return Some(watched.unwrap_or_else(parameter));
        }
        // `watch([() => props.clubId, query.data], ([id, value]) => …)`: one of the watched values.
        if let Some(list) = pattern.filter(|pattern| index == 0 && pattern.is(k.array_pattern)) {
            let element = parts_of(list).position(|part| part.is(k.identifier) && part.text() == name);
            if element.is_some() {
                return self.watched_value(function, element);
            }
        }
        let object = pattern.filter(|pattern| pattern.is(k.object_pattern))?;
        // The props of a component, taken apart (`function ClubCard({ clubId })`): the prop.
        if index == 0 && is_component(function) {
            return field_path(object, name, "").filter(|field| !field.contains('.')).map(|field| Found::named(PROP, field));
        }
        let via = invoker_of(function)?;
        Some(invoked(via, Some(field_path(object, name, "")?)))
    }

    /// Whether `watch` is the one of Vue in this file: from Vue or a toolkit of it, or imported nowhere. Never that of `fs`.
    ///
    // port: src/extractors/plugins/javascript/arg-origins.ts#vueWatch@99c4db67debb
    fn watches_values(&self) -> bool {
        *self.index.origin_facts().watches_values.get_or_init(|| {
            let from = js_regex!(r#"import\s*\{[^}]*\bwatch\b[^}]*\}\s*from\s*["']([^"']+)["']"#).first_group(self.index.text);
            from.is_none_or(|from| js_regex!(r"^(?:vue|vue-demi|@vue\/|@vueuse\/|#imports|nuxt)").test(from))
        })
    }

    /// What the first parameter of `watch(source, (value) => …)` is: the watched value, or with `element` that one of several.
    ///
    // port: src/extractors/plugins/javascript/arg-origins.ts#watchedValue@67f9a110e294
    fn watched_value(&self, function: Node<'t>, element: Option<usize>) -> Option<Found<'t>> {
        let (k, f) = (kinds(), fields());
        let list = function.parent().filter(|list| list.is(k.arguments))?;
        let call = list.parent().filter(|call| call.is(k.call_expression) && call.text_of(f.function) == Some("watch"))?;
        if self.watching.get() > 2 || !self.watches_values() {
            return None;
        }
        let given = arguments_of(call);
        let first = *given.first()?;
        let source = match element {
            None => Some(first).filter(|first| !first.is(k.array)),
            Some(element) => Some(first).filter(|first| first.is(k.array)).and_then(|first| parts_of(first).nth(element)),
        };
        let source = source.filter(|source| given.get(1) == Some(&function) && !source.is(k.spread_element))?;
        self.watching.set(self.watching.get() + 1);
        let found = self.origin_of(self.unwrapped(getter_body(source).unwrap_or(source)), 1);
        self.watching.set(self.watching.get() - 1);
        found.filter(|found| !found.is_literal())
    }

    /// What the props of a component are taken from: `defineProps()`, `toRefs(props)` and `props` itself.
    ///
    // port: src/extractors/plugins/javascript/arg-origins.ts#propsSource@d7aa114a9d88
    fn is_props_source(&self, node: Node<'t>, depth: u32) -> bool {
        if node.is(kinds().call_expression) && node.text_of(fields().function) == Some("toRefs") {
            return first_argument(node).is_some_and(|of| self.is_props_object(of, depth + 1));
        }
        self.is_props_object(node, depth)
    }

    /// The props of a component: `defineProps(…)` or a local that holds it, the parameter of a React component, that of `setup` in
    /// Vue, and `this.props`.
    ///
    // port: src/extractors/plugins/javascript/arg-origins.ts#propsObject@d6a98f8fcc2a
    fn is_props_object(&self, node: Node<'t>, depth: u32) -> bool {
        let k = kinds();
        if depth > 6 {
            return false;
        }
        if node.is(k.call_expression) {
            return is_define_props(node);
        }
        if node.is(k.member_expression) {
            return node.text() == "this.props";
        }
        if !node.is(k.identifier) {
            return false;
        }
        if let Some(site) = parameter_site(node, node.text()) {
            return site.index == 0 && site.is_whole && is_component(site.function);
        }
        let held = self.binding_of(node, node.text()).and_then(Binding::whole);
        held.is_some_and(|value| self.is_props_object(self.unwrapped(value), depth + 1))
    }

    /// Where a name is declared in the nearest scope around a node. A parameter hides what is declared outside of its function.
    ///
    // port: src/extractors/plugins/javascript/arg-origins.ts#bindingOf@85b1127e95fe
    // port: src/extractors/plugins/javascript/arg-origins.ts#SCOPE_NODES@8f9c54d8bd19
    fn binding_of(&self, at: Node<'t>, name: &str) -> Option<Binding<'t>> {
        let k = kinds();
        for scope in at.around() {
            if is_function(scope) && has_parameter(scope, name) {
                return None;
            }
            if scope.is_one_of(&[k.statement_block, k.program, k.class_body]) {
                let bindings = self.index.origin_facts().bindings.of(scope, || bindings_in(scope));
                if let Some(binding) = bindings.get(name) {
                    return Some(*binding);
                }
            }
        }
        None
    }

    // port: src/extractors/plugins/javascript/arg-origins.ts#templateValue@bc8901ca0ac2
    fn template_value(&self, anchor: Node<'t>, chain: &[Text<'t>], declared: &Names<'t>) -> Option<Found<'t>> {
        let (head, rest) = chain.split_first().filter(|(head, _)| !head.is_empty())?;
        let prop = |name: &Text<'t>| Some(Found::named(PROP, name.clone()));
        match (&**head, rest) {
            ("props", [name]) => return prop(name),
            ("$route" | "$router", [part, name]) => {
                let kind = match &**part {
                    "params" => FROM_ROUTE,
                    "query" => FROM_QUERY,
                    _ => return None,
                };
                return Some(Found::named(kind, name.clone()));
            }
            _ => {}
        }
        let Some(bound) = self.binding_of(anchor, head) else {
            return if rest.is_empty() && declared.contains(head) { prop(head) } else { None };
        };
        if rest.is_empty() || matches!(rest, [only] if only == "value") {
            return self.identifier_origin(anchor, head, 0);
        }
        if bound.key.is_some() {
            // `club.id` of a member of what a composable answers (`const { club } = useClub(…)`), which the template unwraps.
            let found = if rest.len() <= 2 { self.identifier_origin(anchor, head, 0) } else { None };
            return rest.iter().try_fold(found?, |found, name| found.read_off(name));
        }
        let value = self.unwrapped(bound.value);
        match rest {
            [name] if self.is_props_object(value, 1) => prop(name),
            // `club.id`, where `club = computed(() => clubStore.clubs[props.clubId])`.
            [name] => self.identifier_origin(anchor, head, 0)?.read_off(name),
            [part, name] if part == "params" && self.is_route(value, 1) => Some(Found::named(FROM_ROUTE, name.clone())),
            [part, name] if part == "query" && (self.is_route(value, 1) || self.is_router(value)) => Some(Found::named(FROM_QUERY, name.clone())),
            _ => None,
        }
    }

    /// The parameter that all values of a local are made of, and how.
    ///
    // port: src/extractors/plugins/javascript/arg-origins.ts#derivedLocalsOf@1a1573863161
    fn derived_from(&self, body: Node<'t>, local: &str, parameters: &[&str]) -> Option<(u32, Vec<Step<'t>>)> {
        let (k, f) = (kinds(), fields());
        let declared = declared_value(body, local).filter(|value| value.is(k.call_expression))?;
        let mut values = Vec::new();
        match declared.text_of(f.function)? {
            "computed" => {
                let held = self.unwrapped(declared);
                // `computed(() => { return query.data.value?.squad })`: a block that only answers.
                values.push(if held == declared { first_argument(declared).and_then(single_return)? } else { held });
            }
            "ref" | "shallowRef" => {
                values.extend(first_argument(declared).filter(|first| !self.is_empty_value(*first)));
                self.assigned_values(body, local, &mut values)?;
            }
            _ => return None,
        }
        let mut agreed = None;
        for value in values {
            let found = self.origin_of(self.unwrapped(without_await(value)), 0).filter(|found| found.origin.kind == PARAMETER)?;
            // The parameter of the composable itself, by its place: not one of a callback with the same name.
            let at = found.origin.index?;
            if parameters.get(at as usize).copied() != found.origin.name.as_deref() {
                return None;
            }
            let here = (at, found.steps);
            if agreed.as_ref().is_some_and(|agreed| *agreed != here) {
                return None;
            }
            agreed = Some(here);
        }
        agreed
    }

    /// `null`, `undefined`, `[]`, `{}` or a literal: what a ref begins as or is set back to.
    ///
    // port: src/extractors/plugins/javascript/arg-origins.ts#emptyValue@a6852f502094
    fn is_empty_value(&self, node: Node<'t>) -> bool {
        let k = kinds();
        let value = self.unwrapped(node);
        value.is_one_of(&[k.null, k.undefined, k.string, k.number, k.true_word, k.false_word])
            || (value.is(k.identifier) && value.text() == "undefined")
            || (value.is_one_of(&[k.array, k.object]) && parts_of(value).next().is_none())
    }

    /// Adds what is assigned to `local.value` in a body, in the functions inside it too. Nothing is answered where the local is
    /// changed in another way (`local = …`, `local.value += …`).
    ///
    // port: src/extractors/plugins/javascript/arg-origins.ts#assignedValues@2ddb085903a1
    fn assigned_values(&self, body: Node<'t>, local: &str, values: &mut Vec<Node<'t>>) -> Option<()> {
        let (k, f) = (kinds(), fields());
        let of_kind = |kind| self.index.below(body, kind);
        for assignment in of_kind(k.augmented_assignment_expression).chain(of_kind(k.assignment_expression)) {
            let Some(left) = assignment.child(f.left) else { continue };
            let is_member = left.is(k.member_expression) && left.text_of(f.property) == Some("value");
            let target = if is_member { left.child(f.object) } else { Some(left) };
            if !target.is_some_and(|target| target.is(k.identifier) && target.text() == local) {
                continue;
            }
            let right = assignment.child(f.right).filter(|_| is_member && assignment.is(k.assignment_expression))?;
            if !self.is_empty_value(right) {
                values.push(right);
            }
        }
        Some(())
    }
}

/// Whether a node is the request that a handler is given, with the values of its route and of its query: a parameter of a function
/// around it that is named `req`, `request` or `ctx`, or has the type of a request.
///
// port: src/extractors/plugins/javascript/arg-origins.ts#requestObject@6b2b0341c0fa
fn is_request(node: Node) -> bool {
    let (k, f) = (kinds(), fields());
    if !node.is(k.identifier) {
        return false;
    }
    let mut functions = node.around().filter(|around| is_function(*around));
    let parameter = functions.find_map(|function| {
        let binds = |parameter: &Node| {
            let name = parameter.child(f.pattern).unwrap_or(*parameter);
            name.is(k.identifier) && name.text() == node.text()
        };
        parameters_of(function).into_iter().find(binds)
    });
    parameter.is_some_and(|parameter| {
        let of = parameter.text_of(f.type_name).unwrap_or_default();
        js_regex!(r"^(?:req|request|ctx)$").test(node.text()) || js_regex!(r"^(?:\w+\.)?\w*Request\b").test(js_regex!(r"^:\s*").strip_start(of))
    })
}

/// `defineProps(…)` and `withDefaults(defineProps(…), …)`.
///
// port: src/extractors/plugins/javascript/arg-origins.ts#isDefineProps@890ccaf625fc
fn is_define_props(node: Node) -> bool {
    let mut node = node;
    while node.is(kinds().call_expression) {
        match node.text_of(fields().function) {
            Some("defineProps") => return true,
            Some("withDefaults") => match first_argument(node) {
                Some(first) => node = first,
                None => return false,
            },
            _ => return false,
        }
    }
    false
}

/// Whether `this.name` reads a prop of the Vue component around it: the nearest object around it with `props` has it there.
///
// port: src/extractors/plugins/javascript/arg-origins.ts#optionsProp@cbc4da774564
fn is_option_prop(at: Node, name: &str) -> bool {
    let (k, f) = (kinds(), fields());
    let is_pair = |part: Node, name: &str| part.is(k.pair) && part.text_of(f.key).map(without_quote_marks) == Some(name);
    for object in at.around() {
        if object.is_one_of(&[k.class_body, k.class_declaration, k.class]) {
            return false;
        }
        if !object.is(k.object) {
            continue;
        }
        let Some(props) = object.named_children().find(|part| is_pair(*part, "props")) else { continue };
        let Some(props) = props.child(f.value) else { return false };
        return if props.is(k.array) {
            props.named_children().any(|part| part.is(k.string) && unquoted(part.text()) == name)
        } else {
            let is_short = |part: Node| part.is(k.shorthand_property_identifier) && part.text() == name;
            props.is(k.object) && props.named_children().any(|part| is_pair(part, name) || is_short(part))
        };
    }
    false
}

/// The innermost function around a node that has a name as a parameter, or as a part of one.
///
// port: src/extractors/plugins/javascript/arg-origins.ts#paramSite@c20518626fa3
fn parameter_site<'t>(at: Node<'t>, name: &str) -> Option<ParameterSite<'t>> {
    let (k, f) = (kinds(), fields());
    for function in at.around().filter(|around| is_function(*around)) {
        if let Some(single) = function.child_of(f.parameter, k.identifier) {
            if single.text() == name {
                return Some(ParameterSite { function, index: 0, is_whole: true, pattern: Some(single) });
            }
            continue;
        }
        let parameters = function.child(f.parameters).into_iter().flat_map(parts_of);
        for (index, parameter) in (0..).zip(parameters) {
            let whole = parameter.child(f.pattern).unwrap_or(parameter);
            let pattern = without_default(whole);
            let is_whole = pattern.is_some_and(|pattern| pattern.is(k.identifier) && pattern.text() == name);
            if is_whole || declares(whole, name) {
                return Some(ParameterSite { function, index, is_whole, pattern });
            }
        }
    }
    None
}

/// Whether the first parameter of a function has the props of a component: one of React, by its name in capitals or through
/// `memo` and `forwardRef`, or `setup` of Vue.
///
// port: src/extractors/plugins/javascript/arg-origins.ts#isComponentFunction@283fef465c9c
fn is_component(function: Node) -> bool {
    let (k, f) = (kinds(), fields());
    let is_capital = |node: Node| node.text_of(f.name).is_some_and(|name| name.starts_with(|first: char| first.is_ascii_uppercase()));
    if function.is(k.method_definition) {
        return function.text_of(f.name) == Some("setup");
    }
    if function.is(k.function_declaration) {
        return is_capital(function);
    }
    let Some(mut around) = function.parent() else { return false };
    if around.is(k.pair) {
        return around.text_of(f.key) == Some("setup");
    }
    // `memo((props) => …)`, `forwardRef(function (props, ref) { … })`.
    if let Some(call) = around.parent().filter(|_| around.is(k.arguments)) {
        if call.text_of(f.function).is_some_and(|name| js_regex!(r"^(?:React\.)?(?:memo|forwardRef|observer)$").test(name)) {
            let Some(outside) = call.parent() else { return false };
            around = outside;
        }
    }
    around.is(k.variable_declarator) && is_capital(around)
}

/// The parameters of a function: the one without parentheses, or those of its list.
fn parameters_of(function: Node<'_>) -> Vec<Node<'_>> {
    let f = fields();
    match function.child(f.parameter) {
        Some(single) => vec![single],
        None => function.child(f.parameters).into_iter().flat_map(parts_of).collect(),
    }
}

// port: src/extractors/plugins/javascript/arg-origins.ts#parametersDeclare@6552884ba203
fn has_parameter(function: Node, name: &str) -> bool {
    parameters_of(function).into_iter().any(|parameter| declares(parameter.child(fields().pattern).unwrap_or(parameter), name))
}

/// Whether a pattern has a name anywhere, in the values that stand in for missing ones too.
///
// port: src/extractors/plugins/javascript/arg-origins.ts#declares@27c831f43460
fn declares(pattern: Node, name: &str) -> bool {
    let k = kinds();
    if pattern.is_one_of(&[k.identifier, k.shorthand_property_identifier_pattern]) {
        return pattern.text() == name;
    }
    pattern.named_children().any(|child| declares(child, name))
}

// port: src/extractors/plugins/javascript/arg-origins.ts#bindingIndexOf@e4038c8b7dcd
fn bindings_in(scope: Node<'_>) -> LookupMap<&str, Binding<'_>> {
    let (k, f) = (kinds(), fields());
    let mut bindings = LookupMap::new();
    let declarations = scope.named_children().filter_map(|part| if part.is(k.export_statement) { part.child(f.declaration) } else { Some(part) });
    let declarations = declarations.filter(|part| part.is_one_of(&[k.lexical_declaration, k.variable_declaration]));
    for declarator in declarations.flat_map(Node::named_children).filter(|part| part.is(k.variable_declarator)) {
        let (Some(target), Some(value)) = (declarator.child(f.name), declarator.child(f.value)) else { continue };
        let mut add = |name, key| {
            bindings.entry(name).or_insert(Binding { value, key });
        };
        // `const [searchParams] = useSearchParams()`: the first element of what the hook answers stands for all of it.
        let whole = if target.is(k.array_pattern) { target.named_child(0) } else { Some(target) };
        if let Some(whole) = whole.filter(|whole| whole.is(k.identifier)) {
            add(whole.text(), None);
        }
        for part in target.named_children().filter(|_| target.is(k.object_pattern)) {
            if part.is(k.shorthand_property_identifier_pattern) {
                add(part.text(), Some(part.text()));
            } else if part.is(k.pair_pattern) {
                let local = part.child(f.value).and_then(without_default).filter(|local| local.is(k.identifier));
                if let Some(local) = local {
                    add(local.text(), Some(part.text_of(f.key).unwrap_or(local.text())));
                }
            } else if let Some(left) = part.child(f.left).filter(|_| part.is(k.object_assignment_pattern)) {
                add(left.text(), Some(left.text()));
            }
        }
    }
    bindings
}

/// The children of a node that are no comments.
pub fn parts_of(node: Node<'_>) -> impl Iterator<Item = Node<'_>> {
    node.named_children().filter(|part| !part.is(kinds().comment))
}

/// What a call is given, without the comments between.
pub fn arguments_of(call: Node<'_>) -> Vec<Node<'_>> {
    call.child(fields().arguments).into_iter().flat_map(parts_of).collect()
}

/// The first argument of a call.
///
// port: src/extractors/plugins/javascript/held-functions.ts#firstArgument@0b01f54004a1
pub fn first_argument(call: Node<'_>) -> Option<Node<'_>> {
    call.child(fields().arguments).and_then(|list| parts_of(list).next())
}

/// The texts of some nodes in one.
fn joined<'t>(nodes: impl Iterator<Item = Node<'t>>) -> Text<'t> {
    nodes.fold(Text::default(), |text, node| text + node.text())
}

/// What a string holds, without the signs that it escapes.
///
// port: src/extractors/plugins/javascript/arg-origins.ts#stringValue@95a81fa31a32
// port: src/extractors/plugins/javascript/arg-origins.ts#literalArg@ade912545754
fn string_value(node: Option<Node<'_>>) -> Option<Text<'_>> {
    let string = node.filter(|node| node.is(kinds().string))?;
    Some(joined(string.named_children().filter(|part| part.is(own_kinds::kinds().string_fragment))))
}

/// The expression that a function answers whose block does nothing else.
///
// port: src/extractors/plugins/javascript/arg-origins.ts#singleReturn@5a6eda3a0bed
fn single_return(function: Node<'_>) -> Option<Node<'_>> {
    let (k, f) = (kinds(), fields());
    if !function.is_one_of(&[k.arrow_function, k.function_expression]) {
        return None;
    }
    let mut statements = parts_of(function.child_of(f.body, k.statement_block)?);
    let only = statements.next().filter(|_| statements.next().is_none())?;
    only.is(k.return_statement).then(|| only.named_child(0)).flatten()
}

/// Where the value of an expression comes from: what a component in the markup is given for a prop.
///
// port: src/extractors/plugins/javascript/arg-origins.ts#expressionOrigin@d38527bde84a
pub fn expression_origin<'t>(index: &Index<'t>, node: Node<'t>) -> Option<FoundOrigin<'t>> {
    let (value, transform) = unwrap(index, node);
    Some(Reader::new(index).origin_of(value, 0)?.found(transform))
}

/// Where a value of a template comes from, by its chain of names (`route.params.id`), read in the scope of the script: `anchor` is
/// a statement of it. A name that the script does not have is a prop, if the component has one of that name.
///
// port: src/extractors/plugins/javascript/arg-origins.ts#templateValueOrigin@0d1a84d72339
pub fn template_value_origin<'t>(index: &Index<'t>, anchor: Node<'t>, chain: &[Text<'t>], declared: &Names<'t>) -> Option<FoundOrigin<'t>> {
    Some(Reader::new(index).template_value(anchor, chain, declared)?.found(None))
}

/// The locals of a composable that are made of one of its parameters: a `computed` that looks something up by it or answers what a
/// function does for it, or a `ref` that is only ever set to such a value.
///
// port: src/extractors/plugins/javascript/arg-origins.ts#derivedLocalsOf@1a1573863161
pub fn derived_locals_of<'t>(index: &Index<'t>, function: Node<'t>, locals: &[Text<'t>]) -> Vec<DerivedLocal<'t>> {
    let (k, f) = (kinds(), fields());
    let Some(body) = function.child_of(f.body, k.statement_block).filter(|_| !locals.is_empty()) else { return Vec::new() };
    let pattern = |parameter: Node<'t>| without_default(parameter.child(f.pattern).unwrap_or(parameter));
    let name = |parameter| pattern(parameter).filter(|name| name.is(k.identifier)).map_or("", Node::text);
    let parameters: Vec<&str> = parameters_of(function).into_iter().map(name).collect();
    if parameters.iter().all(|name| name.is_empty()) {
        return Vec::new();
    }
    let reader = Reader { in_composable: true, ..Reader::new(index) };
    let derived = |local: &Text<'t>| {
        let (param, derivation) = reader.derived_from(body, local, &parameters)?;
        Some(DerivedLocal { local: local.clone(), param, derivation })
    };
    locals.iter().filter_map(derived).collect()
}

/// What a name is declared with among the statements of a body.
///
// port: src/extractors/plugins/javascript/arg-origins.ts#declaredValue@37c176afa5dc
fn declared_value<'t>(body: Node<'t>, name: &str) -> Option<Node<'t>> {
    let (k, f) = (kinds(), fields());
    let declarations = body.named_children().filter(|part| part.is_one_of(&[k.lexical_declaration, k.variable_declaration]));
    let mut declarators = declarations.flat_map(Node::named_children).filter(|part| part.is(k.variable_declarator));
    declarators.find(|declarator| declarator.text_of(f.name) == Some(name))?.child(f.value)
}

// port: src/extractors/plugins/javascript/arg-origins.ts#stripAwait@08ab0cad7626
fn without_await(node: Node<'_>) -> Node<'_> {
    let mut node = node;
    while node.is_one_of(&[kinds().await_expression, kinds().parenthesized_expression]) {
        let Some(inner) = node.named_child(0) else { break };
        node = inner;
    }
    node
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{at, with_tree};

    /// `kind name#index.field`, then each step as `> kind name@object[key].field`, and the wrapper in parentheses.
    fn said(origin: &Origin, steps: &[Step], transform: Option<&Text>) -> String {
        let part = |sign: &str, text: Option<&Text>| text.map_or(String::new(), |text| format!("{sign}{text}"));
        let count = |index: Option<u32>| index.map_or(String::new(), |index| format!("#{index}"));
        let mut out = format!("{}{}{}", origin.kind, part(" ", origin.name.as_ref()), part(" =", origin.value.as_ref()));
        out += &count(origin.index);
        out += &part(".", origin.field.as_ref());
        for step in steps {
            out += &format!(" > {}{}{}", step.kind, part(" ", step.name.as_ref()), part(" ", step.object.as_ref()));
            out += &format!("{}{}{}", count(step.index), part(" from ", step.from.as_ref()), part(" key ", step.key.as_ref()));
            out += &format!("{}{}", part(" .", step.field.as_ref()), if step.query { " fetched" } else { "" });
        }
        out + &transform.map_or(String::new(), |transform| format!(" ({transform})"))
    }

    /// The arguments of each call of `show`, in the order of the text.
    fn shown(text: &str) -> Vec<String> {
        with_tree(text, |index| {
            let calls = index.of(kinds().call_expression).filter(|call| call.text_of(fields().function) == Some("show"));
            let line = |found: ArgumentOrigin| {
                let field = found.field.as_ref().map_or(String::new(), |field| format!(":{field}"));
                format!("{}{field} {}", found.index, said(&found.origin, &found.derivation, found.transform.as_ref()))
            };
            calls.map(|call| arg_origins_of(index, call).into_iter().map(line).collect::<Vec<_>>().join("; ")).collect()
        })
    }

    /// Each statement of `asked` with what is said of the arguments of its `show`, after `before`.
    fn check(before: &str, asked: &[(&str, &str)]) {
        let text = asked.iter().fold(before.to_string(), |text, (call, _)| text + "\n" + call);
        let found: Vec<(&str, String)> = asked.iter().map(|(call, _)| *call).zip(shown(&text)).collect();
        assert_eq!(found, asked.iter().map(|(call, said)| (*call, said.to_string())).collect::<Vec<_>>());
    }

    #[test]
    fn what_the_router_reads_of_the_address() {
        let before = r#"
            const route = useRoute(); const { params, query: search } = useRoute(); const [words] = useSearchParams(); const router = useRouter();
            const id = computed(() => Number(route.params.id)); const { squadId } = useParams(); const count = ref(0);
            const { params: own } = this.props.match;
        "#;
        check(
            before,
            &[
                (r#"show(id.value, "home")"#, "0 route-param id; 1 literal =home"),
                (r#"show(route.params["club-id"])"#, "0 route-param club-id"),
                (r#"show(route.params["club id"])"#, ""),
                (r#"show(params.id, search.tab, words.get("q"))"#, "0 route-param id; 1 query-param tab; 2 query-param q"),
                ("show(squadId, count.value)", "0 route-param squadId"),
                ("show(own.id)", "0 route-param id"),
                ("show(this.props.match.params.id)", "0 route-param id"),
                ("show(match . params . id)", "0 route-param id"),
                ("show(this.$route.params.id, $route.query.q)", "0 route-param id; 1 query-param q"),
                ("show(route.snapshot.params.id)", "0 route-param id"),
                ("show(activeRoute.snapshot.queryParams.q)", "0 query-param q"),
                (r#"show(route.snapshot.paramMap.get("id"), a.queryParamMap.get("b"))"#, "0 route-param id; 1 query-param b"),
                ("show(router.query.id)", "0 query-param id"),
                (r#"show("a", 12)"#, ""),
                ("show(squadId, ...rest)", ""),
            ],
        );
    }

    #[test]
    fn a_wrapper_is_named() {
        check(
            "const { id } = useParams();",
            &[
                ("show(encodeURIComponent(String(id)))", "0 route-param id (encodeURIComponent)"),
                ("show(`${id}`)", "0 route-param id (template)"),
                ("show(`${id}/`, `a\\n`, id!)", "1 literal =a\\n; 2 route-param id"),
                ("show(() => id)", "0 route-param id (getter)"),
                ("show((a) => id)", ""),
                ("show(((((id)))))", "0 route-param id"),
                ("show((((((id))))))", ""),
            ],
        );
    }

    #[test]
    fn a_prop_of_a_component() {
        let before = r#"
            const props = withDefaults(defineProps<{ clubId: string }>(), {}); const { squadId } = toRefs(props); const { own: mine } = props;
        "#;
        check(
            before,
            &[
                ("show(props.clubId, squadId.value, mine)", "0 prop clubId; 1 prop squadId; 2 prop own"),
                (r#"show(toRef(props, "clubId"))"#, "0 prop clubId"),
                ("function ClubCard({ id, team: { id: teamId } }) { show(id) }", "0 prop id"),
                ("function ClubCard({ id, team: { id: teamId } }) { show(teamId) }", ""),
                ("function clubCard({ id }) { show(id) }", ""),
                ("const Card = React.memo((held) => show(held.id))", "0 prop id"),
                ("const card = memo((held) => show(held.id))", ""),
                ("const one = { setup(held) { show(held.id) } }", "0 prop id"),
                ("const two = { props: { 'clubId': String }, methods: { go() { show(this.clubId) } } }", "0 prop clubId"),
                ("const three = { props: ['clubId'], methods: { go() { show(this.squadId) } } }", ""),
                ("class Page { go() { const { id } = this.props; show(this.props.name, id) } }", "0 prop name; 1 prop id"),
            ],
        );
    }

    #[test]
    fn a_parameter_and_what_a_library_hands_on() {
        check(
            "const props = defineProps(); const query = useQuery(clubQuery(props.clubId));",
            &[
                ("function one(a, b = 1) { show(b, a) }", "0 param b#1; 1 param a#0"),
                ("const two = a => show(a)", "0 param a#0"),
                ("useMutation({ mutationFn: (club) => show(club.id) })", "0 invoked#0.id"),
                ("useMutation({ mutationFn: ({ path: { id: clubId }, n = 1 }) => show(clubId, n) })", "0 invoked#0.path.id; 1 invoked#0.n"),
                ("watch(() => props.clubId, (id) => show(id))", "0 prop clubId"),
                ("watch([() => props.clubId, query.data], ([id, club]) => show(id, club))", "0 prop clubId; 1 prop clubId > helper clubQuery#0 fetched"),
                ("watch(() => 1, (id) => show(id))", "0 param id#0"),
                ("get('/x', (req, res) => { const { id } = req.params; show(id, req.query.q) })", "0 route-param id; 1 query-param q"),
                ("get('/x', (r: http.ClubRequest) => show(r.params.id))", "0 route-param id"),
                ("get('/x', (r: Club) => show(r.params.id))", ""),
                ("function hides({ props }) { show(props.clubId) }", ""),
            ],
        );
        let of_files = "import { watch } from 'node:fs'; const props = defineProps();";
        check(of_files, &[("watch(props.path, (name) => show(name))", "0 param name#0")]);
    }

    #[test]
    fn a_value_made_of_a_known_one() {
        let before = r#"
            const props = defineProps(); const clubStore = useClubStore(); const club = computed(() => clubStore?.clubs[props.clubId]);
            const { squad } = useSquad("home", () => props.clubId); const state = useSquad(props.clubId);
            const query = useQuery(computed(() => clubQuery(toValue(props.clubId)))); const { data } = useQuery({ queryFn: () => { return load(props.id) } });
        "#;
        let store = "0 prop clubId > lookup clubStore.clubs from useClubStore";
        check(
            before,
            &[
                ("show(club.value.owner.id)", &format!("{store} .owner.id")),
                ("show(clubs[props.clubId])", "0 prop clubId > lookup clubs"),
                ("show(clubs()[props.clubId])", ""),
                (r#"show(seasonOf(props.clubId, "a"))"#, "0 prop clubId > helper seasonOf#0"),
                ("show(seasonOf(props.clubId, props.id))", ""),
                ("show(squad.value.id)", "0 prop clubId > returned useSquad#1 key squad .value.id"),
                ("show(state.squad)", "0 prop clubId > returned useSquad#0 key squad"),
                ("show(query.data.value?.squad.id)", "0 prop clubId > helper clubQuery#0 .squad.id fetched"),
                ("show(data.value)", "0 prop id > helper load#0 fetched"),
            ],
        );
    }

    #[test]
    fn the_properties_of_an_object() {
        let before = "const { id } = useParams(); const club = computed(() => clubs[id]);";
        check(
            before,
            &[
                (
                    r#"show({ path: { id, "own": Number(id) }, query: { q: { a: id, b: { c: id } } }, body: { id } })"#,
                    "0:path.id route-param id; 0:path.own route-param id (Number); 0:query.q.a route-param id",
                ),
                (r#"show("x", { params: { path: { id } } })"#, "0 literal =x; 1:params.path.id route-param id"),
            ],
        );
        with_tree(&format!("{before} change.mutate({{ id, ...club.value, name: id }});"), |index| {
            let call = index.of(kinds().call_expression).next_back().expect("there is a call");
            let found = arg_origins_of(index, call);
            let steps: Vec<_> = found.iter().map(|found| (found.field.as_deref(), found.derivation.len())).collect();
            assert_eq!(steps, [(None, 1), (Some("name"), 0)]);
        });
        with_tree("function get(req) { find({ id: req.params.id, team: { id: Number(req.query.t) }, n: 1, of: made(req.params.id) }) }", |index| {
            let object = index.of(kinds().object).next().expect("there is an object");
            let line = |found: FilterOrigin| format!("{} {}", found.field, said(&found.origin, &[], found.transform.as_ref()));
            let found: Vec<_> = filter_origins(index, object).into_iter().flatten().map(line).collect();
            assert_eq!(found, ["id route-param id", "team.id query-param t (Number)"]);
        });
    }

    #[test]
    fn a_value_of_a_template() {
        let script = r#"
            const route = useRoute(); const props = defineProps(); const own = props; const id = computed(() => route.params.id);
            const club = computed(() => clubs[props.clubId]); const { squad } = useSquad(props.clubId);
        "#;
        with_tree(script, |index| {
            let anchor = index.tree.root().named_child(0).expect("there is a statement");
            let declared: Names = std::iter::once(Text::from("clubId")).collect();
            let said = |chain: &str| {
                let chain: Vec<Text> = chain.split('.').map(|name| name.to_string().into()).collect();
                let found = template_value_origin(index, anchor, &chain, &declared);
                found.map_or(String::new(), |found| said(&found.origin, &found.derivation, found.transform.as_ref()))
            };
            let asked = [
                ("clubId", "prop clubId"),
                ("squadId", ""),
                ("props.name", "prop name"),
                ("own.name", "prop name"),
                ("$route.query.q", "query-param q"),
                ("route.params.id", "route-param id"),
                ("id", "route-param id"),
                ("id.value", "route-param id"),
                ("club.id", "prop clubId > lookup clubs .id"),
                ("squad.owner.id", "prop clubId > returned useSquad#0 key squad .owner.id"),
                ("squad.owner.name.first", ""),
            ];
            assert_eq!(asked.map(|(chain, _)| (chain, said(chain))), asked.map(|(chain, found)| (chain, found.to_string())));
        });
    }

    #[test]
    fn a_local_of_a_composable_made_of_its_parameter() {
        let text = r#"
            function useClub(clubId, other) {
                const club = computed(() => clubs[toValue(clubId)]); const block = computed(() => { return load(other) });
                const lazy = ref(null); const both = ref([]); const bad = ref(); const more = ref();
                watch(() => clubId, async (id) => {
                    lazy.value = await load(id); lazy.value = null;
                    both.value = await load(id); both.value = await load(other);
                    bad.value += load(id); more = load(id);
                });
                const same = computed(() => clubId); const none = computed(() => list.map((clubId) => clubId));
            }
        "#;
        with_tree(text, |index| {
            let function = index.of(kinds().function_declaration).next().expect("there is a function");
            let names = ["club", "block", "lazy", "both", "bad", "more", "same", "none", "missing"].map(Text::from);
            let found = derived_locals_of(index, function, &names);
            let found: Vec<_> = found.iter().map(|found| (&*found.local, found.param, found.derivation.first().map(|step| step.kind))).collect();
            assert_eq!(found, [("club", 0, Some(LOOKUP)), ("block", 1, Some(HELPER)), ("lazy", 0, Some(HELPER)), ("same", 0, None)]);
        });
    }

    #[test]
    fn an_expression_of_the_markup() {
        with_tree("const { id } = useParams(); const shown = Number(id);", |index| {
            let found = expression_origin(index, at(index, "Number(id)")).expect("it is known");
            assert_eq!(said(&found.origin, &found.derivation, found.transform.as_ref()), "route-param id (Number)");
        });
    }
}
