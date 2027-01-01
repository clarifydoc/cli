//! Where the values of a body come from, and the addresses that it builds.

mod addresses;
mod object_paths;
mod returns;

use file_core::docs::one_spaced;
use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupMap;
use model::trim;

use self::addresses::{
    decorated_path, descriptor_url, is_address_param, is_resolvable, leading_base_text, named_base_path, strip_url_base, this_method_call, url_object_argument,
};
use self::object_paths::object_path_types;
use self::returns::{append_variants, collect_returns, reassigned_values, ternary_arms, Locals, DEEPEST_GROUP};
use crate::block_scope::owns_block;
use crate::functions_classes::bodies::{initializer_local, member_copy_local, scan_body, TypedLocal};
use crate::index::{Index, Names};
use crate::mentions::places;
use crate::node_utils::is_name;
use crate::records::{Class, EntryOf, Function, Lines, Local, Param, RequestDescriptor, RequestParam, Text};
use crate::request_access::{scan_request_access, REQUEST_PARAM_NAMES};
use crate::shared::node_helpers::{unquoted, unwrap_parenthesized};
use crate::shared::type_parameter_bounds::type_parameter_names_of;
use crate::shared::value_resolver::{fold_value, FoldOptions, Scope, Unknown, ValueExpr};
use crate::syntax::{fields, kinds, Steps};
use crate::type_binders::alias_type_names;
use crate::value_capture::ast_to_value_expr;
use crate::wrapped_functions::is_function_expression;

mod own_kinds {
    file_tree::kinds! {
        crate::family();
        kinds: abstract_method_signature, constraint, function_type, method_signature, parenthesized_type, switch_statement;
        fields: ;
    }
}

/// How many addresses one function has at most.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#MAX_URL_TEMPLATES@20265d31b615
const MAX_URL_TEMPLATES: usize = 6;

pub struct AssignedArms<'t> {
    pub locals: Vec<Option<TypedLocal<'t>>>,
    pub assignments: Vec<Node<'t>>,
}
#[derive(Default)]
pub struct UrlTemplateFound<'t> {
    /// Asked for and not found is `Some(None)`.
    pub base: Option<Option<Text<'t>>>,
    pub property: Option<Text<'t>>,
    pub entry_of: Option<EntryOf<'t>>,
}
/// What the addresses of a function say of it.
#[derive(Default)]
pub struct UrlTemplateRecord<'t> {
    pub url_template: Option<Text<'t>>,
    pub url_template_alternatives: Vec<Text<'t>>,
    pub url_template_base: Option<Text<'t>>,
    pub request_descriptor: Option<RequestDescriptor<'t>>,
    pub returns_entry_of: Option<EntryOf<'t>>,
}
/// A store of Pinia.
pub struct PiniaStore<'t> {
    pub binding: &'t str,
    pub class_name: Text<'t>,
    pub options: Option<Node<'t>>,
    pub setup: Option<Node<'t>>,
}
/// A class that is written as a function with a prototype.
pub struct PrototypeClass<'t> {
    pub class: Class<'t>,
    pub prototype_lines: Vec<u32>,
    pub own_spans: Vec<(u32, u32)>,
}

/// The arms of a name that is declared without a value and then given one in each arm of the `if` or `switch` right behind it:
/// one local for each arm, and the assignments. Nothing where an arm does anything else with the name, where one gives it none,
/// or where the name stands anywhere else before the end of that statement.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#assignedArms@7e0b446bdfd8
pub fn assigned_arms<'t>(index: &Index<'t>, declarator: Node<'t>, children: &[Node<'t>], body: Node<'t>) -> Option<AssignedArms<'t>> {
    let (k, f) = (kinds(), fields());
    let [named] = children else { return None };
    let name = Some(named.text()).filter(|name| !name.is_empty())?;
    let declaration = declarator.parent().filter(|declaration| declaration.is_one_of(&[k.lexical_declaration, k.variable_declaration]))?;
    let mut next = declaration.next_named_sibling().filter(|_| declaration.named_children().nth(1).is_none())?;
    while next.is(k.comment) {
        next = next.next_named_sibling()?;
    }
    let arms = arms_of(next).filter(|arms| arms.len() > 1)?;
    let mut found = AssignedArms { locals: Vec::with_capacity(arms.len()), assignments: Vec::with_capacity(arms.len()) };
    for arm in arms {
        let mut own = arm.into_iter().filter_map(|statement| assignment_of(statement, name));
        let assignment = own.next().filter(|_| own.next().is_none())?;
        let mut typed = initializer_local(index, unwrap_parenthesized(assignment.child(f.right)?)?, name).filter(is_from_call)?;
        typed.local.choice = Some(index.position(declarator.start()));
        found.assignments.push(assignment);
        found.locals.push(Some(typed));
    }
    let own: Vec<usize> = found.assignments.iter().filter_map(|assignment| assignment.child(f.left)).chain([*named]).map(Node::index).collect();
    let mut others =
        [k.identifier, k.shorthand_property_identifier].into_iter().flat_map(|kind| index.below(body, kind).take_while(|node| node.start() < next.end()));
    let is_free = !others.any(|other| other.text() == name && !own.contains(&other.index()));
    is_free.then_some(found)
}

fn is_from_call(typed: &TypedLocal) -> bool {
    typed.local.from.as_deref().is_some_and(|from| !from.is_empty())
}

/// The assignment to a name that a statement is.
fn assignment_of<'t>(statement: Node<'t>, name: &str) -> Option<Node<'t>> {
    let k = kinds();
    let assignment = statement.named_child(0).filter(|value| statement.is(k.expression_statement) && value.is(k.assignment_expression))?;
    let is_own = assignment.text_of(fields().left) == Some(name) && assignment.children().any(|child| child.is_word("="));
    is_own.then_some(assignment)
}

/// The statements of each arm of an `if` that ends with an `else`, or of a `switch` that has a `default`.
fn arms_of(statement: Node<'_>) -> Option<Vec<Vec<Node<'_>>>> {
    let (k, f) = (kinds(), fields());
    if statement.is(own_kinds::kinds().switch_statement) {
        return switch_arms_of(statement);
    }
    let mut arms = Vec::new();
    let mut open = statement;
    while open.is(k.if_statement) {
        arms.push(open.child(f.consequence).map_or(Vec::new(), statements_of));
        open = open.child(f.alternative)?.named_children().find(|child| !child.is(k.comment))?;
    }
    if arms.is_empty() {
        return None;
    }
    arms.push(statements_of(open));
    Some(arms)
}

fn statements_of(branch: Node<'_>) -> Vec<Node<'_>> {
    let k = kinds();
    if branch.is(k.statement_block) {
        branch.named_children().filter(|child| !child.is(k.comment)).collect()
    } else {
        vec![branch]
    }
}

/// A case that does nothing runs on into the next one and is none of the arms. One that does something and then runs on has its
/// value replaced there.
fn switch_arms_of(statement: Node<'_>) -> Option<Vec<Vec<Node<'_>>>> {
    let k = kinds();
    let cases = || statement.child(fields().body).into_iter().flat_map(Node::named_children).filter(|case| case.is_one_of(&[k.switch_case, k.switch_default]));
    let mut arms = Vec::new();
    cases().find(|case| case.is(k.switch_default))?;
    for case in cases() {
        let is_case = case.is(k.switch_case);
        let all: Vec<Node> = case.named_children().skip(usize::from(is_case)).filter(|child| !child.is(k.comment)).collect();
        let own: Vec<Node> = all.iter().copied().filter(|child| !child.is(k.break_statement)).collect();
        if is_case && own.is_empty() {
            continue;
        }
        let ends = [k.break_statement, k.return_statement, k.throw_statement, k.continue_statement];
        if is_case && !all.last().is_some_and(|last| last.is_one_of(&ends)) {
            return None;
        }
        arms.push(own);
    }
    Some(arms)
}

/// One local for each arm of `const api = isPublic ? usePublicApi().clubs : useClubApi()`. The arms that hold what a call gives
/// have the same `choice`. Nothing for any other value, or where the type is written.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#conditionalLocals@98956848bc17
pub fn conditional_locals<'t>(index: &Index<'t>, declarator: Node<'t>, children: &[Node<'t>], name: &str, choice: u32) -> Option<Vec<Option<TypedLocal<'t>>>> {
    let (k, f) = (kinds(), fields());
    let behind_name = children.get(1..)?;
    if behind_name.iter().any(|child| child.is(k.type_annotation)) {
        return None;
    }
    let sign = behind_name.iter().rposition(|child| child.is_word("="))?;
    let value = unwrap_parenthesized(*behind_name.get(sign + 1)?).filter(|value| value.is(k.ternary_expression))?;
    let arm = |arm: Option<Node<'t>>| {
        let arm = unwrap_parenthesized(arm?)?;
        let mut typed = member_copy_local(arm, name, declarator).or_else(|| initializer_local(index, arm, name))?;
        if is_from_call(&typed) {
            typed.local.choice = Some(choice);
        }
        Some(typed)
    };
    Some(vec![arm(value.child(f.consequence)), arm(value.child(f.alternative))])
}

/// The lines of the block that a `let` or a `const` holds in, where that block is no body of a function or a class.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#blockScopeOf@981742a564b8
pub fn block_scope_of<'t>(declaration: Node<'t>) -> Option<Lines> {
    let k = kinds();
    let block = declaration.parent().filter(|block| declaration.is(k.lexical_declaration) && block.is(k.statement_block))?;
    block.parent().filter(|owner| !owns_block(*owner))?;
    Some(Lines { line: block.row() as u32 + 1, end_line: block.end_row() as u32 + 1 })
}

/// What the names of a module are, for every function of the file that does not bind them itself.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#topLevelLocalTypes@544ccd6b4f05
pub fn top_level_local_types<'t>(index: &Index<'t>) -> Vec<Local<'t>> {
    let mut locals = scan_body(index, Some(index.tree.root()), &Names::default(), &[], None).local_types;
    if index.text.contains("new ") {
        locals.extend(object_path_types(index));
    }
    locals
}

/// The part of a path that a body only returns: `clubs` of `{ return "clubs"; }`.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#returnedSegment@cb489ddf2b01
pub fn returned_segment<'t>(body: Option<Node<'t>>) -> Option<Text<'t>> {
    let k = kinds();
    let mut statements = body.filter(|body| body.is(k.statement_block))?.named_children().filter(|child| !child.is(k.comment));
    let only = statements.next().filter(|only| statements.next().is_none() && only.is(k.return_statement))?;
    let segment = unquoted(only.named_child(0).filter(|value| value.is(k.string))?.text());
    js_regex!(r"^[a-z][\w-]*(?:\/[\w-]+)*$").test(segment).then(|| segment.into())
}

/// The addresses that a function returns, one for each branch, with `{club}` for a parameter. Its base is left out where the
/// environment or a store of settings holds it, and stays as `${…}` where a later pass may know it. A value is an address where
/// it has a `/`. `out` is given what else is found: the call that the addresses begin with, the key of the object that has them,
/// or the table whose entry is returned.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#extractUrlTemplates@511ac87c4da7
pub fn extract_url_templates<'t>(index: &Index<'t>, body: Option<Node<'t>>, param_names: &Names<'t>, out: Option<&mut UrlTemplateFound<'t>>) -> Vec<Text<'t>> {
    let Some(body) = body else { return Vec::new() };
    let mut unasked = UrlTemplateFound::default();
    let out = out.unwrap_or(&mut unasked);
    let mut locals = Locals::default();
    let mut returns = Vec::new();
    if body.is(kinds().statement_block) {
        collect_returns(&mut body.named_children(), &mut locals, &mut returns, 0, None, param_names);
    } else {
        returns.push(body);
    }
    if let [only] = returns[..] {
        out.entry_of = table_entry(only, param_names);
        if out.entry_of.is_some() {
            return Vec::new();
        }
    }
    let descriptors: Option<Vec<_>> = returns.iter().map(|returned| descriptor_url(*returned)).collect();
    if let Some(descriptors) = descriptors.filter(|all| all.first().is_some_and(|(key, _)| all.iter().all(|(other, _)| other == key))) {
        out.property = Some(descriptors[0].0.into());
        returns = descriptors.into_iter().map(|(_, address)| address).collect();
    }
    if returns.is_empty() {
        return Vec::new();
    }
    let scope = locals.named.iter().map(|name| (*name, locals.values.get(name).copied()));
    let mut bound = Scope::default();
    for (name, value) in scope {
        bound.insert(name.into(), Some(ast_to_value_expr(index, value, false)));
    }
    let mut addresses = Addresses { index, params: param_names, scope: bound, is_rewritten: false, found: Vec::new() };
    for returned in returns {
        let is_full = addresses.add(returned, &locals, out);
        if is_full {
            break;
        }
    }
    addresses.found
}

/// The addresses that are found so far, and what the names in them hold.
struct Addresses<'a, 't> {
    index: &'a Index<'t>,
    params: &'a Names<'t>,
    scope: Scope<'t>,
    /// Whether the returned name has got another value that is not built on its first.
    is_rewritten: bool,
    found: Vec<Text<'t>>,
}

impl<'t> Addresses<'_, 't> {
    /// Adds what one `return` gives, and says whether there are as many as a function has at most.
    fn add(&mut self, returned: Node<'t>, locals: &Locals<'t>, out: &mut UrlTemplateFound<'t>) -> bool {
        let is_name = |node: Node| node.is(kinds().identifier);
        self.is_rewritten = is_name(returned) && locals.rewritten.contains(returned.text());
        let made_of = url_object_argument(returned, locals);
        // An address that another method of the class gives is worked out for the class of who calls.
        if let Some(call) = made_of.and_then(|made_of| this_method_call(made_of, self.params)) {
            return self.push(&call, false);
        }
        let returned = made_of.unwrap_or(returned);
        let name = is_name(returned).then(|| returned.text());
        let first_value = name.and_then(|name| locals.values.get(name)).copied();
        if out.base.as_ref().and_then(Option::as_deref).is_none_or(str::is_empty) {
            out.base = Some(leading_base_text(self.index, first_value.unwrap_or(returned)));
        }
        if let (Some(name), Some(value)) = (name, first_value) {
            let start = ast_to_value_expr(self.index, Some(value), false);
            if let Some(given) = locals.reassigns.get(name) {
                return reassigned_values(self.index, name, start, given).any(|value| self.push_folded(&value, true));
            }
            if let Some(appends) = locals.appends.get(name) {
                return append_variants(appends).any(|added| {
                    let parts = added.into_iter().map(|part| ast_to_value_expr(self.index, Some(part), false));
                    self.push_folded(&ValueExpr::Concat(std::iter::once(start.clone()).chain(parts).collect()), false)
                });
            }
        }
        // A name that only the branches give a value: one address for each of its values.
        let branched = locals.assigned.iter().find(|(name, _)| stands_in(returned.text(), name));
        ternary_arms(returned, 0).into_iter().any(|arm| {
            let arm = ast_to_value_expr(self.index, Some(decorated_path(arm).unwrap_or(arm)), false);
            let Some((name, values)) = branched else { return self.push_folded(&arm, false) };
            let before = self.scope.remove(*name);
            let is_full = values.iter().flat_map(|value| ternary_arms(*value, 0)).any(|value| {
                self.scope.insert((*name).into(), Some(ast_to_value_expr(self.index, Some(value), false)));
                self.push_folded(&arm, false)
            });
            self.scope.remove(*name);
            if let Some(before) = before {
                self.scope.insert((*name).into(), before);
            }
            is_full
        })
    }

    fn push_folded(&mut self, value: &ValueExpr<'t>, may_be_field: bool) -> bool {
        let options = FoldOptions {
            params: Some(self.params),
            collapse_environment: true,
            opaque_call: Unknown::Template,
            unknown_name: Unknown::Template,
            keep_hole: Some(&is_resolvable),
            max_depth: Some(DEEPEST_GROUP),
        };
        let folded = fold_value(value, &self.scope, options).text;
        folded.is_some_and(|text| self.push(&text, may_be_field))
    }

    /// Adds a text where it is an address, once, and says whether there are as many as a function has at most.
    fn push(&mut self, text: &str, may_be_field: bool) -> bool {
        // `{club?/}` stands for a parameter that may be left out.
        if js_regex!(r"\{([A-Za-z_$][\w$]*)\?\/\}", "g").match_all(text).any(|optional| !optional.get(1).is_some_and(|name| self.params.contains(name))) {
            return false;
        }
        if let Some(address) = self.address_of(text, may_be_field).filter(|address| !self.found.iter().any(|known| known == address)) {
            self.found.push(address.into());
        }
        self.found.len() >= MAX_URL_TEMPLATES
    }

    fn address_of(&self, text: &str, may_be_field: bool) -> Option<String> {
        let is_param = |name: &&str| is_address_param(name, self.params);
        // What is only known when it runs, and then the path that the caller hands in: that is the address.
        if let Some(path) = js_regex!(r"^\{\}\{([A-Za-z_$][\w$]*)\}(?:\?.*)?$").first_group(text).filter(is_param) {
            return Some(["{", path, "}"].concat());
        }
        let address = strip_url_base(text);
        let based = named_base_path(self.index, address, false);
        if based.is_none() && !self.is_rewritten {
            if let Some(path) = named_base_path(self.index, address, true).filter(is_param) {
                return Some(["{", path, "}"].concat());
            }
        }
        let is_address = address.contains('/')
            || based.filter(is_param).is_some()
            || may_be_field && js_regex!(r"^\$\{this\.[\w$]+\}$").test(address)
            // `{path}clubs`: what the caller hands in goes on.
            || js_regex!(r"^\{[A-Za-z_$][\w$]*\}[\w.-]+$").test(address)
            // Another method of the class: `${this.addressOf({id}, "photo")}`.
            || js_regex!(r"^\$\{this\.[\w$]+\([^{}]*(?:\{[\w$]+\}[^{}]*)*\)\}$").test(address);
        is_address.then(|| address.to_string())
    }
}

/// `/(?<![\w$.])name(?![\w$])/`: whether a name stands in a text, and not as a member of something.
fn stands_in(text: &str, name: &str) -> bool {
    places(text, name).any(|at| !text[..at].ends_with('.'))
}

/// The table and the parameter of `endPoints[page]`, an entry of a table that a parameter picks.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#tableEntry@008dee5d749a
pub fn table_entry<'t>(expression: Node<'t>, params: &Names<'t>) -> Option<EntryOf<'t>> {
    let (k, f) = (kinds(), fields());
    let entry = unwrap_parenthesized(expression).filter(|entry| entry.is(k.subscript_expression))?;
    let (table, param) = (entry.child_of(f.object, k.identifier)?, entry.child_of(f.index, k.identifier)?);
    params.contains(param.text()).then(|| EntryOf { table: table.text().into(), param: param.text().into() })
}

/// The address of an object for a request is no value of the function and is kept apart.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#urlTemplateRecord@69205e7d195c
// port: src/extractors/plugins/javascript/functions-classes.ts#urlTemplateFields@9e5356a3a4f9
pub fn url_template_record<'t>(templates: Vec<Text<'t>>, found: UrlTemplateFound<'t>) -> UrlTemplateRecord<'t> {
    if found.entry_of.is_some() {
        return UrlTemplateRecord { returns_entry_of: found.entry_of, ..UrlTemplateRecord::default() };
    }
    if templates.is_empty() {
        return UrlTemplateRecord::default();
    }
    if let Some(key) = found.property {
        return UrlTemplateRecord { request_descriptor: Some(RequestDescriptor { key, url_templates: templates }), ..UrlTemplateRecord::default() };
    }
    let mut templates = templates.into_iter();
    UrlTemplateRecord {
        url_template: templates.next(),
        url_template_alternatives: templates.collect(),
        url_template_base: found.base.flatten().filter(|base| !base.is_empty()),
        ..UrlTemplateRecord::default()
    }
}

/// The name of a type without what it is given: `Repository` of `Repository<Club>`.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#bareTypeName@f2f690c6f86d
pub fn bare_type_name<'t>(text: &'t str) -> Text<'t> {
    trim(text.split_once('<').map_or(text, |(name, _)| name)).into()
}

/// The decorators that are children of a field or a parameter, without their `@` and on one line.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#childDecorators@1d4a39b24f7b
pub fn child_decorators<'t>(node: Node<'t>) -> Vec<Text<'t>> {
    let decorators = node.children().filter(|child| child.is(kinds().decorator)).map(Node::text);
    decorators.map(|text| one_spaced(text.strip_prefix('@').unwrap_or(text))).collect()
}

/// Whether a field or a parameter has a `?` and may be left out.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#hasOptionalMarker@4a11fd28a418
pub fn has_optional_marker<'t>(node: Node<'t>) -> bool {
    node.children().any(|child| child.is_word("?"))
}

/// The bound of a written type that is a type parameter around `from`: `Club` for `T` of `<T extends Club>`. The innermost list
/// that has the name counts. Any other type stays as it is written.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#typeParameterBound@3521f6c97988
pub fn type_parameter_bound<'t>(index: &Index<'t>, from: Node<'t>, written: Option<&str>) -> Option<Text<'t>> {
    let written = written?;
    let bound = if index.has(kinds().type_parameter) && is_name(written) { bound_around(from, written) } else { None };
    Some(bound.map_or_else(|| written.to_string().into(), Text::Borrowed))
}

fn bound_around<'t>(from: Node<'t>, name: &str) -> Option<&'t str> {
    let (k, f, own) = (kinds(), fields(), own_kinds::kinds());
    let functions =
        [k.function_declaration, k.method_definition, k.arrow_function, k.function_expression, k.generator_function_declaration, k.generator_function];
    let others = [k.class_declaration, k.abstract_class_declaration, k.class, own.method_signature, own.abstract_method_signature];
    let owners = std::iter::once(from).chain(from.around()).filter(|node| node.is_one_of(&functions) || node.is_one_of(&others));
    let lists = owners.filter_map(|owner| owner.child(f.type_parameters).or_else(|| owner.named_children().find(|child| child.is(k.type_parameters))));
    let entry = lists.flat_map(Node::named_children).find(|entry| entry.is(k.type_parameter) && entry.text_of(f.name) == Some(name))?;
    let bound = entry.named_children().find(|child| child.is(own.constraint))?.named_child(0)?.text();
    Some(bound).filter(|bound| !bound.is_empty() && !bound.contains(['|', '&']))
}

/// What a function reads of its request, where its first parameter has the name of one.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#requestAccessOf@73440e7116f2
pub fn request_access_of<'t>(params: &[Param<'t>], body: Option<Node<'t>>) -> Vec<RequestParam<'t>> {
    let request = params.first().map(|param| &*param.name).filter(|name| REQUEST_PARAM_NAMES.contains(name));
    match (request, body) {
        (Some(request), Some(body)) => scan_request_access(body.text(), request),
        _ => Vec::new(),
    }
}

/// The options of a component of Vue: the object itself, or the one handed to `defineComponent` and its like.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#vueComponentOptions@3cd676cb33db
pub fn vue_component_options<'t>(value: Node<'t>) -> Option<Node<'t>> {
    let (k, f) = (kinds(), fields());
    let options = if value.is(k.call_expression) {
        value.text_of(f.function).filter(|called| matches!(*called, "defineComponent" | "Vue.extend" | "defineNuxtComponent"))?;
        value.child(f.arguments)?.named_children().find(|argument| argument.is(k.object))
    } else {
        Some(value)
    };
    options.filter(|options| options.is(k.object) && is_vue_component_options(*options))
}

/// Whether an object has a key that only the options of a component have.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#isVueComponentOptions@0cd9da507633
// port: src/extractors/plugins/javascript/functions-classes.ts#VUE_OPTION_KEYS@0439477e4633
pub fn is_vue_component_options<'t>(object: Node<'t>) -> bool {
    let (k, f) = (kinds(), fields());
    let keys =
        object.named_children().map(
            |member| {
                if member.is(k.pair) {
                    member.child(f.key)
                } else {
                    member.child(f.name).filter(|_| member.is(k.method_definition))
                }
            },
        );
    let is_option = |name: &str| {
        matches!(name, "data" | "methods" | "computed" | "watch" | "props" | "components" | "template")
            || matches!(name, "render" | "setup" | "mixins" | "emits" | "created" | "mounted" | "beforeMount")
    };
    keys.filter_map(object_key_name).any(|name| is_option(&name))
}

/// The key of an object where it can be the name of something: a name, or a text that reads as one.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#objectKeyName@f6f42fbbee39
pub fn object_key_name<'t>(key: Option<Node<'t>>) -> Option<Text<'t>> {
    let k = kinds();
    let key = key?;
    if key.is_one_of(&[k.property_identifier, k.identifier]) {
        return Some(key.text().into());
    }
    Some(unquoted(key.text())).filter(|name| key.is(k.string) && is_name(name)).map(Text::Borrowed)
}

/// The key of an action. One that is computed from a constant has the name of that in brackets: `[ACTIONS.LOAD_CLUBS]`.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#actionKeyName@38a0b22bc430
pub fn action_key_name<'t>(key: Option<Node<'t>>) -> Option<Text<'t>> {
    let constant = key.filter(|key| key.is(kinds().computed_property_name));
    let Some(constant) = constant else { return object_key_name(key) };
    let name = constant.named_child(0)?.text();
    js_regex!(r"^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$").test(name).then(|| ["[", name, "]"].concat().into())
}

/// The store of `const useClubStore = defineStore("club", …)`. What the function gives is an instance of a class of its own, whose
/// members are those of the options or what the function of the store returns.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#piniaStoreOf@fa44daf81f5c
pub fn pinia_store_of<'t>(_: &Index<'t>, declarator: Node<'t>) -> Option<PiniaStore<'t>> {
    let (k, f) = (kinds(), fields());
    let binding = declarator.child_of(f.name, k.identifier)?.text();
    let call = declarator.child_of(f.value, k.call_expression).filter(|call| call.text_of(f.function) == Some("defineStore"))?;
    let handed = || call.child(f.arguments).into_iter().flat_map(Node::named_children);
    let (options, setup) = (handed().find(|argument| argument.is(k.object)), handed().find(|argument| is_function_expression(*argument)));
    (options.is_some() || setup.is_some()).then(|| PiniaStore { binding, class_name: store_class_name(binding), options, setup })
}

/// `ClubStore` for `useClubStore`. Any other name begins with a capital, and one that does already has `Instance` behind it.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#storeClassName@0892c966de16
fn store_class_name(binding: &str) -> Text<'_> {
    if let Some(name) = js_regex!(r"^use([A-Z][\w$]*)$").first_group(binding) {
        return name.into();
    }
    let mut signs = binding.chars();
    // Only a letter of one UTF-16 unit has a capital one here.
    let first: String = match signs.next() {
        Some(first) if first.len_utf16() == 1 => first.to_uppercase().collect(),
        first => first.into_iter().collect(),
    };
    let name = [&first, signs.as_str()].concat();
    if name == binding {
        [binding, "Instance"].concat().into()
    } else {
        name.into()
    }
}

/// The object that the option `state` of a store is, or that its function returns first.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#piniaStateObject@034446a17458
pub fn pinia_state_object<'t>(member: Node<'t>) -> Option<Node<'t>> {
    let (k, f) = (kinds(), fields());
    let state = if member.is(k.pair) { member.child(f.value)? } else { member };
    if state.is(k.object) {
        return Some(state);
    }
    let body = unwrap_parenthesized(state.child(f.body)?)?;
    if !body.is(k.statement_block) {
        return Some(body).filter(|body| body.is(k.object));
    }
    let first = body.named_children().find(|statement| statement.is(k.return_statement))?;
    unwrap_parenthesized(first.named_child(0)?).filter(|returned| returned.is(k.object))
}

/// The functions without those that a class has now: the members of a prototype, and the calls of the methods that a constructor
/// gives its instance.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#withoutPrototypeMembers@d479712f1096
pub fn without_prototype_members<'t>(mut functions: Vec<Function<'t>>, classes: &[PrototypeClass<'t>]) -> Vec<Function<'t>> {
    let mut by_name: LookupMap<&str, &PrototypeClass> = LookupMap::default();
    for class in classes {
        by_name.insert(&class.class.name, class);
    }
    functions.retain_mut(|function| {
        let owner = function.name.split_once('.').and_then(|(owner, _)| by_name.get(owner));
        if owner.is_some_and(|owner| owner.prototype_lines.contains(&function.line)) {
            return false;
        }
        if let Some(class) = by_name.get(&*function.name).filter(|class| class.class.line == function.line && !class.own_spans.is_empty()) {
            function.calls.retain(|call| !class.own_spans.iter().any(|(from, to)| (*from..=*to).contains(&call.line)));
            // They are a new list, which the calls that wait for their receivers do not belong to.
            function.calls.forget_held();
        }
        true
    });
    functions
}

/// The function type of a member that is written with one: `kick: (ball: Ball) => void`.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#functionTypeOf@97bf4a614efa
pub fn function_type_of<'t>(member: Node<'t>) -> Option<Node<'t>> {
    let own = own_kinds::kinds();
    let written = member.child(fields().type_name)?.named_child(0)?.under(&[own.parenthesized_type])?;
    Some(written).filter(|written| written.is(own.function_type))
}

/// An interface, or what reads as one, with the names of its type parameters.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#interfaceInfo@72605a6d0392
pub fn interface_info<'t>(index: &Index<'t>, written: Class<'t>, node: Node<'t>) -> Class<'t> {
    let is_alias = node.is(kinds().type_alias_declaration);
    let type_parameter_names = if is_alias { alias_type_names(index, node) } else { type_parameter_names_of(index, node) };
    Class { type_parameter_names, ..written }
}

/// The column on which a function begins, and the one on which it ends.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#spanColumns@9d77cb5662dc
pub fn span_columns<'t>(index: &Index<'t>, node: Node<'t>) -> (u32, u32) {
    (index.column(node), index.end_column(node))
}

#[cfg(test)]
mod tests;
