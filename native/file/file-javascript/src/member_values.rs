//! The value of a member of an object of the file.
//!
//! An object that the site binds itself, as a parameter or as a name of its own, is another one each time. So only what the
//! objects of the module hold is said: the function that is assigned to a member, and those of the objects of a list.

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};

use crate::arg_origins::first_argument;
use crate::block_scope::{bound_by_parameter_at, module_binding_at};
use crate::dispatch_maps::{dispatch_map_entries, is_named_value};
use crate::held_functions::{held_function, holds_no_callback, may_be_assigned};
use crate::index::Index;
use crate::node_utils::is_name;
use crate::records::Text;
use crate::shared::node_helpers::unquoted;
use crate::syntax::{fields, kinds, Steps};
use crate::wrapped_functions::{is_function_expression, wrapped_function};

/// A function that a member holds.
pub struct MemberValue<'t> {
    pub name: Text<'t>,
    pub node: Node<'t>,
    /// The member, by the names that lead to it.
    pub holder: Text<'t>,
}

/// The functions that the objects of an array hold.
pub struct ArrayMap<'t> {
    pub holder: &'t str,
    pub entries: Vec<ArrayMapEntry<'t>>,
}

pub struct ArrayMapEntry<'t> {
    pub name: Text<'t>,
    pub node: Node<'t>,
    pub key: Text<'t>,
}

/// What stands under parentheses, a cast and `!`.
///
// port: src/extractors/plugins/javascript/member-values.ts#WRAPPERS@271bc0736f60
fn uncovered(value: Node<'_>) -> Option<Node<'_>> {
    let k = kinds();
    value.under(&[k.parenthesized_expression, k.as_expression, k.satisfies_expression, k.non_null_expression])
}

/// The functions that an assignment puts under a member of an object of the module: `dialog.callback = deleteClubs`. For a
/// lookup in a table of the file (`dialog.callback = callbacks[mode]`) it is any of the table's.
///
// port: src/extractors/plugins/javascript/member-values.ts#memberAssignment@472c9bede8f0
pub fn member_assignment<'t>(index: &Index<'t>, assignment: Node<'t>) -> Vec<MemberValue<'t>> {
    let (k, f) = (kinds(), fields());
    let left = assignment.child_of(f.left, k.member_expression);
    let Some((left, right)) = left.zip(assignment.child(f.right).and_then(uncovered)) else { return Vec::new() };
    let object = left.child(f.object).filter(|object| object.is_one_of(&[k.identifier, k.this]));
    let Some((object, member)) = object.zip(left.child_of(f.property, k.property_identifier)) else { return Vec::new() };
    let holds = |name: Text<'t>| MemberValue { name, node: right, holder: [object.text(), ".", member.text()].concat().into() };
    let text = right.text();
    let is_identifier = right.is(k.identifier);
    // A field that is assigned a class: the dialog that it opens.
    if object.is(k.this) {
        let is_class = is_identifier && text.starts_with(|first: char| first.is_ascii_uppercase());
        return is_class.then(|| holds(text.into())).into_iter().collect();
    }
    if !module_binding_at(index, assignment, object.text()) {
        return Vec::new();
    }
    if let Some(held) = held_function(index, right) {
        return (!may_be_assigned(index, right)).then(|| holds(held)).into_iter().collect();
    }
    if (is_identifier && names_function(index, assignment, text)) || (right.is(k.member_expression) && is_named_value(text)) {
        return vec![holds(text.into())];
    }
    let map = right.child_of(f.object, k.identifier).filter(|_| right.is(k.subscript_expression));
    let map = map.and_then(|map| map_declarator(index, assignment, map.text())).and_then(|declarator| dispatch_map_entries(index, declarator));
    map.into_iter().flat_map(|map| map.entries).map(|entry| holds(entry.value.text().into())).collect()
}

/// Whether a name can mean a function at a node: one that the file binds to a function, wrapped or not, or one that it does not
/// bind. A name for anything else, and a parameter, holds data.
///
// port: src/extractors/plugins/javascript/member-values.ts#namesFunction@513511ef2754
pub fn names_function<'t>(index: &Index<'t>, site: Node<'t>, name: &str) -> bool {
    if !is_named_value(name) {
        return false;
    }
    match map_declarator(index, site, name) {
        Some(declarator) => {
            let value = declarator.child(fields().value).and_then(uncovered);
            value.is_some_and(|value| is_function_expression(value) || wrapped_function(index, value).is_some())
        }
        None => !bound_by_parameter_at(index, site, name),
    }
}

/// What the statements of each block and of the file declare, by the node of the block and the name.
#[derive(Default)]
pub struct BlockDeclarations<'t> {
    /// The first `const`, `let` or `var` of a name.
    values: LookupMap<(usize, &'t str), Node<'t>>,
    functions: LookupSet<(usize, &'t str)>,
}

fn is_block(node: Node) -> bool {
    node.is_one_of(&[kinds().statement_block, kinds().program])
}

pub fn block_declarations<'t>(index: &Index<'t>) -> BlockDeclarations<'t> {
    let (k, f) = (kinds(), fields());
    let mut declared = BlockDeclarations::default();
    for block in index.of_kinds(&[k.program, k.statement_block]) {
        let declarations = block.named_children().filter_map(|part| if part.is(k.export_statement) { part.child(f.declaration) } else { Some(part) });
        for declaration in declarations {
            if declaration.is_one_of(&[k.lexical_declaration, k.variable_declaration]) {
                for declarator in declaration.named_children().filter(|part| part.is(k.variable_declarator)) {
                    declarator.text_of(f.name).map(|name| declared.values.entry((block.index(), name)).or_insert(declarator));
                }
            } else if declaration.is_one_of(&[k.function_declaration, k.generator_function_declaration]) {
                declaration.text_of(f.name).map(|name| declared.functions.insert((block.index(), name)));
            }
        }
    }
    declared
}

/// Whether the file declares a function of this name where the site sees it.
///
// port: src/extractors/plugins/javascript/member-values.ts#declaresFunction@9c0fe2b2c0c0
fn declares_function<'t>(index: &Index<'t>, site: Node<'t>, name: &'t str) -> bool {
    if map_declarator(index, site, name).is_some() {
        return names_function(index, site, name);
    }
    let functions = &index.block_declarations().functions;
    site.around().any(|around| is_block(around) && functions.contains(&(around.index(), name)))
}

/// What binds a name that the site sees: in a block around it, or at the top of the file.
///
// port: src/extractors/plugins/javascript/member-values.ts#mapDeclarator@8c02d0a568c5
fn map_declarator<'t>(index: &Index<'t>, site: Node<'t>, name: &str) -> Option<Node<'t>> {
    let values = &index.block_declarations().values;
    site.around().filter(|around| is_block(*around)).find_map(|block| values.get(&(block.index(), name)).copied())
}

/// The functions that the objects of a list hold by their keys: `const items = [{ run: sellPlayer }, { run: () => … }]`.
///
// port: src/extractors/plugins/javascript/member-values.ts#arrayMapEntries@526710da9b9a
pub fn array_map_entries<'t>(index: &Index<'t>, declarator: Node<'t>) -> Option<ArrayMap<'t>> {
    let (k, f) = (kinds(), fields());
    let holder = declarator.child_of(f.name, k.identifier)?.text();
    let mut value = declarator.child(f.value)?;
    // `ref([…])`, `computed(() => […])`. A function by itself that gives the list is a function.
    let mut is_wrapped = false;
    for _ in 0..3 {
        value = uncovered(value)?;
        if value.is(k.call_expression) && value.child_of(f.function, k.identifier).is_some() {
            value = first_argument(value)?;
            is_wrapped = true;
        } else if value.is(k.arrow_function) && is_wrapped {
            value = value.child(f.body)?;
        } else {
            break;
        }
    }
    if !value.is(k.array) {
        return None;
    }
    let objects = value.named_children().filter(|element| element.is(k.object));
    let entries: Vec<_> = objects.flat_map(Node::named_children).filter_map(|member| array_map_entry(index, member)).collect();
    (!entries.is_empty()).then_some(ArrayMap { holder, entries })
}

/// The function that a member of such an object holds. The name of one begins with a small letter: one with a capital is a
/// component or a constant.
fn array_map_entry<'t>(index: &Index<'t>, member: Node<'t>) -> Option<ArrayMapEntry<'t>> {
    let (k, f) = (kinds(), fields());
    let is_small = |name: &str| name.starts_with(|first: char| matches!(first, 'a'..='z' | '_' | '$'));
    if member.is(k.shorthand_property_identifier) {
        let name = member.text();
        let is_function = is_small(name) && !holds_no_callback(name) && declares_function(index, member, name);
        return is_function.then(|| ArrayMapEntry { name: name.into(), node: member, key: name.into() });
    }
    let key = member.child(f.key).filter(|key| member.is(k.pair) && key.is_one_of(&[k.property_identifier, k.string]))?;
    let key = if key.is(k.string) { unquoted(key.text()) } else { key.text() };
    let node = member.child(f.value).and_then(uncovered).filter(|_| is_name(key) && !holds_no_callback(key))?;
    let text = node.text();
    let is_function = || {
        let is_known = if node.is(k.identifier) { declares_function(index, node, text) } else { node.is(k.member_expression) && text.starts_with("this.") };
        let is_translation = || js_regex!(r"^(?:this\.)?\$?t$").test(text);
        is_known && is_named_value(text) && is_small(text.rsplit('.').next().unwrap_or(text)) && !is_translation()
    };
    let name = held_function(index, node).or_else(|| is_function().then(|| text.into()))?;
    Some(ArrayMapEntry { name, node, key: key.into() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{at, first, with_tree};

    /// What the assignments of a text put under a member.
    fn assigned(text: &str) -> Vec<String> {
        with_tree(text, |index| {
            let values = index.of(kinds().assignment_expression).flat_map(|assignment| member_assignment(index, assignment));
            values.map(|value| format!("{} = {}", value.holder, value.name)).collect()
        })
    }

    #[test]
    fn a_member_is_assigned_a_function() {
        let text = "const dialog = make(); const draft = load(); const save = useCallback(() => 1); const on = { a: open, b: shut };
            function run(mode, given) {
              dialog.callback = remove; dialog.x = draft; dialog.save = (save as any); dialog.given = given; dialog.own = this.kick;
              dialog.any = on[mode]; dialog.held = () => 1; mode.callback = remove; dialog.none = undefined; dialog[a] = remove;
              this.box = ClubDialog; this.low = remove; dialog.a.b = remove;
            }";
        let expected = [
            "dialog.callback = remove",
            "dialog.save = save",
            "dialog.own = this.kick",
            "dialog.any = open",
            "dialog.any = shut",
            "dialog.held = <dialog.held@4>",
            "this.box = ClubDialog",
        ];
        assert_eq!(assigned(text), expected);
        assert_eq!(assigned("const dialog = make(); if (debug) { dialog.callback = () => 1 }"), [""; 0]);
    }

    #[test]
    fn a_name_means_a_function() {
        let text = "export const kick = () => 1; let goals = 0; function play(ball) { const pass = memo(function () {}); site }";
        with_tree(text, |index| {
            let names = |name| names_function(index, at(index, "site"), name);
            assert!(names("kick") && names("pass") && names("other") && names("play") && names("a.b"));
            assert!(!names("goals") && !names("ball") && !names("null") && !names("a()"));
        });
    }

    #[test]
    fn the_objects_of_a_list_hold_functions() {
        let text = "const items = computed(() => ([{ run: sell, 'stop': this.stop, sell, icon: Icon, label: t, title: this.$t, go: () => 1 }, 4, { run: other, loader: sell, goals, 'a b': sell }]));
            export function sell() {} const goals = 1; function t() {}";
        with_tree(text, |index| {
            let map = array_map_entries(index, first(index, kinds().variable_declarator)).unwrap();
            let entries: Vec<_> = map.entries.iter().map(|entry| [&*entry.key, " ", &*entry.name].concat()).collect();
            assert_eq!((map.holder, entries.join(", ").as_str()), ("items", "run sell, stop this.stop, sell sell, go <items[].go@1>"));
        });
        for text in ["const a = () => [{ run: sell }]", "const a = [{ run: 1 }]", "const { a } = [{ run: () => 1 }]", "const a = { run: () => 1 }"] {
            with_tree(text, |index| assert!(array_map_entries(index, first(index, kinds().variable_declarator)).is_none(), "{text}"));
        }
    }
}
