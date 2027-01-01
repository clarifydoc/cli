//! The elements of lists that a file writes out, and the names that a body declares.

use file_tree::Node;
use js_regex::{dynamic, escape, js_regex};
use lookup::LookupSet;
use model::{is_word, trim_end};

use crate::node_utils::each_once;
use crate::shared::node_helpers::{is_function_expression, parameter_list, parts_of, untyped};
use crate::syntax::{fields, kinds, Steps};

/// What writes to a list, behind its name: `.push(`, `[i] =`.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#MUTATING_WRITE@72b1f5d507a9
const WRITES: &str = r"(?:\.\s*(?:push|unshift|splice|fill|copyWithin|sort|reverse|pop|shift)\b|\[[^\]]*\]\s*=(?!=))";

/// The names that a text writes to as lists.
pub fn written_names(text: &str) -> LookupSet<&str> {
    let write = dynamic(&format!(r"(?<![\w$.])([\w$]+)(?=\s*{WRITES})"), "g").expect("the pattern is one");
    write.match_all(text).filter_map(|found| found.get(1)).collect()
}

/// The names that a text passes on: as an argument (`use(name)`), first in an object in the brackets of a call
/// (`use({ name })`), later in one (`use({ a, name })`), or by a key (`use({ key: name })`). A bare `{name}` is none.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#namesHandedOn@a006bb7cce90
// port: src/extractors/plugins/javascript/functions-classes.ts#lastCharBefore@140dbbcae3a7
pub fn names_handed_on(text: &str) -> LookupSet<&str> {
    let handed = js_regex!(r"([(,{:])\s*([^\s(),{}:]+)\s*(?=[,)}])", "g");
    let is_handed = |found: &js_regex::Match| {
        let before = trim_end(&text[..found.start()]);
        match found.get(1) {
            Some("{") => before.ends_with('('),
            Some(":") => before.ends_with(|c| is_word(c) || matches!(c, '$' | '\'' | '"' | ']')),
            _ => true,
        }
    };
    handed.match_all(text).filter(is_handed).filter_map(|found| found.get(2)).collect()
}

/// The names of `[\w$]` alone of which a text reads a member (`name.save()`, `name?.id`), each no member itself.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#namesRead@37a0d02bc379
pub fn names_read(text: &str) -> LookupSet<&str> {
    js_regex!(r"(?<![\w$.])([\w$]+)\s*\??\.", "g").match_all(text).filter_map(|found| found.get(1)).collect()
}

/// Whether a text reads a member of a name. `names` are those of which it does; a name with a letter that is no ASCII is none
/// of them.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#readsMemberOf@1e07e6f5e4ef
pub fn reads_member_of(text: &str, name: &str, names: &LookupSet<&str>) -> bool {
    if is_plain(name) {
        return names.contains(name);
    }
    dynamic(&format!(r"(?<![\w$.]){}\s*\??\.", escape(name)), "").expect("a name is a pattern").test(text)
}

/// `/^[\w$]+$/`.
pub fn is_plain(name: &str) -> bool {
    !name.is_empty() && name.chars().all(|c| is_word(c) || c == '$')
}

/// Whether a text writes to the list of this name. Then it has more than its constant says. `written` are the names that it
/// writes to; a name with a letter that is no ASCII is none of them.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#mutatesCollection@c5fea711b9da
pub fn is_written_to(text: &str, name: &str, written: &LookupSet<&str>) -> bool {
    if is_plain(name) {
        return written.contains(name);
    }
    dynamic(&format!(r"(?<![\w$.]){}\s*{WRITES}", escape(name)), "").expect("a name is a pattern").test(text)
}

/// The type that a list of objects writes for its elements: `[{ kind: "league" }, { kind: "cup" }]` holds
/// `{ kind: "league" | "cup" }`. It has the keys that every element gives a text.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#literalElementType@233b2bca3ba9
pub fn literal_element_type<'t>(value: Node<'t>) -> Option<String> {
    let k = kinds();
    let list = untyped(value).filter(|value| value.is(k.array))?;
    let elements: Vec<Node> = parts_of(list).take(17).collect();
    if elements.is_empty() || elements.len() > 16 || !elements.iter().all(|element| element.is(k.object)) {
        return None;
    }
    let texts: Vec<Vec<(&str, &str)>> = elements.into_iter().map(texts_of).collect();
    let value_in = |of: &[(&'t str, &'t str)], key: &str| of.iter().find(|(known, _)| *known == key).map(|(_, value)| *value);
    let mut members = Vec::new();
    for (key, _) in &texts[0] {
        let Some(values) = texts.iter().map(|of| value_in(of, key)).collect::<Option<Vec<_>>>() else { continue };
        let union = each_once(values).iter().map(|value| format!("\"{value}\"")).collect::<Vec<_>>();
        members.push(format!("{key}: {}", union.join(" | ")));
    }
    (!members.is_empty()).then(|| format!("{{ {} }}", members.join("; ")))
}

/// The keys of an object that hold a text, each with it. A key that is written twice holds nothing that is known, and no key does
/// where the object takes over what another one has.
fn texts_of(object: Node<'_>) -> Vec<(&str, &str)> {
    let (k, f) = (kinds(), fields());
    let mut texts: Vec<(&str, &str)> = Vec::new();
    let mut unsure: LookupSet<&str> = LookupSet::default();
    for member in object.named_children() {
        if member.is(k.spread_element) {
            return Vec::new();
        }
        let Some(key) = Some(member).filter(|member| member.is(k.pair)).and_then(|pair| pair.child_of(f.key, k.property_identifier)).map(Node::text) else {
            continue;
        };
        let text = member.child_of(f.value, k.string).and_then(|value| value.text().get(1..value.text().len().saturating_sub(1))).unwrap_or_default();
        let known = texts.iter().position(|(known, _)| *known == key);
        if known.is_some() || unsure.contains(key) || text.is_empty() || text.contains(['"', '\'', '`', '\\', '\n', '$']) {
            known.map(|at| texts.remove(at));
            unsure.insert(key);
        } else {
            texts.push((key, text));
        }
    }
    texts
}

/// The names that a body declares as its own: those of its variables, also taken apart, of loops, of errors that are caught, of
/// functions and classes in it, and the parameters of functions that are handed over. What stands in a function of a name of its
/// own is not read, and an assignment declares nothing.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#ownBindings@b139e263b15e
pub fn own_bindings<'t>(body: Node<'t>) -> LookupSet<&'t str> {
    let (k, f) = (kinds(), fields());
    let mut own = LookupSet::default();
    let mut walk = body.and_below();
    while let Some(node) = walk.next() {
        if node.index() == body.index() || !node.is_named() {
            continue;
        }
        if is_function_expression(node) {
            // Of the functions in it only the parameters are read.
            node.and_below().filter(|inner| is_function_expression(*inner)).for_each(|function| add_params(function, &mut own));
            walk.pass(node);
        } else if node.is_one_of(&[k.function_declaration, k.generator_function_declaration, k.class_declaration, k.class, k.method_definition]) {
            match node.child(f.name).filter(|name| name.is_one_of(&[k.identifier, k.type_identifier])) {
                Some(name) => {
                    own.insert(name.text());
                }
                None if node.is(k.method_definition) => add_listed(node.child(f.parameters), &mut own),
                None => {}
            }
            walk.pass(node);
        } else if node.is(k.variable_declarator) {
            add_names(node.child(f.name), &mut own);
        } else if node.is(k.catch_clause) {
            add_names(node.child(f.parameter), &mut own);
        } else if node.is(k.for_in_statement) && node.children().any(|word| ["const", "let", "var"].iter().any(|known| word.is_word(known))) {
            add_names(node.child(f.left), &mut own);
        }
    }
    own
}

fn add_params<'t>(function: Node<'t>, own: &mut LookupSet<&'t str>) {
    let params = parameter_list(function);
    match params.filter(|params| params.is(kinds().identifier)) {
        Some(param) => {
            own.insert(param.text());
        }
        None => add_listed(params, own),
    }
}

fn add_listed<'t>(params: Option<Node<'t>>, own: &mut LookupSet<&'t str>) {
    for param in params.into_iter().flat_map(Node::named_children) {
        add_names(Some(param.child(fields().pattern).unwrap_or(param)), own);
    }
}

/// The names that a pattern binds.
fn add_names<'t>(pattern: Option<Node<'t>>, own: &mut LookupSet<&'t str>) {
    let (k, f) = (kinds(), fields());
    let Some(pattern) = pattern else { return };
    if pattern.is_one_of(&[k.identifier, k.shorthand_property_identifier_pattern]) {
        own.insert(pattern.text());
    } else if pattern.is_one_of(&[k.assignment_pattern, k.object_assignment_pattern]) {
        add_names(pattern.child(f.left).or_else(|| pattern.named_child(0)), own);
    } else {
        for part in pattern.named_children() {
            add_names(if part.is(k.pair_pattern) { part.child(f.value) } else { Some(part.child(f.pattern).unwrap_or(part)) }, own);
        }
    }
}

/// Whether a key of an option names a function that a library runs: `queryFn`, `mutationFn`.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#FUNCTION_OPTION_KEY@4c73c7413fa8
pub fn is_function_option(key: &str) -> bool {
    js_regex!(r#"^["']?\w*Fn["']?$"#).test(key)
}
