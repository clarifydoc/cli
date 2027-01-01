//! Objects whose members are functions, and the calls that go through them.

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};

use crate::arg_origins::expression_origin;
use crate::iife_locals::is_function_value;
use crate::index::Index;
use crate::node_utils::{is_name, key_word};
use crate::records::{Origin, Text};
use crate::shared::node_helpers::{arguments_of, declares_constants, is_function_expression, parameter_list, unquoted, unwrap_parenthesized};
use crate::syntax::{fields, kinds, Steps};
use crate::wrapped_functions::peel_types;

mod more {
    file_tree::kinds! {
        crate::family();
        kinds: switch_statement;
        fields: ;
    }
}

/// A member of an object that is read as a table of functions.
#[derive(Clone, Copy)]
pub struct DispatchMapEntry<'t> {
    pub value: Node<'t>,
    pub key: &'t str,
}
pub struct DispatchMap<'t> {
    pub holder: &'t str,
    pub entries: Vec<DispatchMapEntry<'t>>,
}

/// The members of such an object, those with a name for their value apart from those with a function written in place.
pub struct ExportedMap<'t> {
    pub entries: Vec<DispatchMapEntry<'t>>,
    /// Its functions that are written in place.
    pub inline: Vec<DispatchMapEntry<'t>>,
}

/// An object whose members are what calls give, or a `switch` that picks one of several.
pub struct CallRecord<'t> {
    pub holder: &'t str,
    /// Each call, and the key that it is found by where the file says it: `'club'`, or `Kind.Club`.
    pub entries: Vec<(Node<'t>, Option<Text<'t>>)>,
}

/// The names of a file through which a member is looked up.
#[derive(Default)]
pub struct MapNames<'t> {
    /// The maps of functions, each with its keys.
    maps: LookupMap<&'t str, MapKeys<'t>>,
    /// What the file loads, and what of it comes from a file of the project.
    imported: LookupSet<&'t str>,
    of_project: LookupSet<&'t str>,
    /// The records of what calls give.
    records: LookupSet<&'t str>,
}

#[derive(Default)]
struct MapKeys<'t> {
    entries: LookupSet<&'t str>,
    inline: LookupSet<&'t str>,
}

/// A name, or several with dots between them (`saveClub`, `clubs.loadLatest`), and none of the words for nothing or a truth.
///
// port: src/extractors/plugins/javascript/dispatch-maps.ts#NAMED_VALUE@30b3c57d44f0
// port: src/extractors/plugins/javascript/member-values.ts#NAMED_VALUE@30b3c57d44f0
// port: src/extractors/plugins/javascript/call-hooks.ts#JSX_PASSED_NAME@9aa6788d6460
pub fn is_named_value(text: &str) -> bool {
    js_regex!(r"^(?!undefined$|null$|true$|false$)[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$").test(text)
}

/// Whether a value is such a name.
pub fn names_value(value: Node) -> bool {
    value.is_one_of(&[kinds().identifier, kinds().member_expression]) && is_named_value(value.text())
}

/// What stands under parentheses and what only says a type (`{ … } as const`), under `<Club>club` too, which the `untyped` of the other
/// readers keeps. Where nothing stands below, it is the wrapper itself.
///
// port: src/extractors/plugins/javascript/dispatch-maps.ts#TYPE_WRAPPERS@4b3372d6ceef
fn untyped<'t>(value: Option<Node<'t>>) -> Option<Node<'t>> {
    let k = kinds();
    value.map(|value| peel_types(value, Some(&[k.parenthesized_expression, k.satisfies_expression, k.as_expression, k.type_assertion])))
}

/// The name that a `const` binds, for a declarator of one.
fn constant_name(declarator: Node<'_>) -> Option<&str> {
    let k = kinds();
    declarator.parent().filter(|around| declarator.is(k.variable_declarator) && declares_constants(*around))?;
    declarator.child_of(fields().name, k.identifier).map(Node::text)
}

/// The members of a table of functions that a declarator binds: `const ACTIONS = { save: saveClub, list: clubs.load, remove }`.
/// Only a `const` for an object is one whose every member names a value or is a function written in place: one with a literal,
/// with a spread or with another object in it holds data. Whether a value is a function is not known here.
///
// port: src/extractors/plugins/javascript/dispatch-maps.ts#dispatchMapEntries@e26c783191ae
pub fn dispatch_map_entries<'t>(declarator: Node<'t>) -> Option<DispatchMap<'t>> {
    let (holder, map) = read_map(declarator)?;
    (!map.entries.is_empty()).then_some(DispatchMap { holder, entries: map.entries })
}

/// The same with the functions written in place, and also where there is nothing but those.
///
// port: src/extractors/plugins/javascript/dispatch-maps.ts#readMap@819e7989dba1
fn read_map<'t>(declarator: Node<'t>) -> Option<(&'t str, ExportedMap<'t>)> {
    let holder = constant_name(declarator)?;
    let object = untyped(declarator.child(fields().value)).filter(|value| value.is(kinds().object))?;
    Some((holder, map_of_object(object)?))
}

/// The object that a file exports by default without a name, where it is such a table: `export default { save: saveClub }`.
///
// port: src/extractors/plugins/javascript/dispatch-maps.ts#defaultExportMap@6716bd051284
pub fn default_export_map<'t>(statement: Node<'t>) -> Option<ExportedMap<'t>> {
    let k = kinds();
    let is_of_file = statement.is(k.export_statement) && statement.parent().is_some_and(|around| around.is(k.program));
    if !is_of_file || !statement.children().any(|child| child.is_word("default")) {
        return None;
    }
    untyped(statement.child(fields().value)).filter(|value| value.is(k.object)).and_then(map_of_object)
}

/// The members of an object, or nothing where one is no function.
///
// port: src/extractors/plugins/javascript/dispatch-maps.ts#mapOfObject@d84e5251e3a1
// port: src/extractors/plugins/javascript/dispatch-maps.ts#INLINE_FUNCTIONS@a09241813176
fn map_of_object(object: Node<'_>) -> Option<ExportedMap<'_>> {
    let (k, f) = (kinds(), fields());
    let mut map = ExportedMap { entries: Vec::new(), inline: Vec::new() };
    for member in object.named_children() {
        if member.is_one_of(&[k.comment, k.method_definition]) {
            continue;
        }
        if member.is(k.shorthand_property_identifier) {
            map.entries.push(DispatchMapEntry { value: member, key: member.text() });
            continue;
        }
        let (key, value) = (member.child(f.key), member.child(f.value));
        let (key, value) = key.zip(value).filter(|_| member.is(k.pair))?;
        let entry = DispatchMapEntry { value, key: key_word(key) };
        if is_function_value(value) {
            if key.is_one_of(&[k.property_identifier, k.string]) {
                map.inline.push(entry);
            }
        } else if names_value(value) {
            map.entries.push(entry);
        } else {
            return None;
        }
    }
    (!map.entries.is_empty() || !map.inline.is_empty()).then_some(map)
}

/// The names of a file through which a member is looked up, in any of its scopes.
///
// port: src/extractors/plugins/javascript/dispatch-maps.ts#dispatchMapNames@d84d9b9c65ef
// port: src/extractors/plugins/javascript/dispatch-maps.ts#mapKeysOf@818351c27028
// port: src/extractors/plugins/javascript/dispatch-maps.ts#recordHolders@1c79bdcd5b47
pub fn map_names<'t>(index: &Index<'t>) -> MapNames<'t> {
    let mut names = MapNames::default();
    read_imported(index, &mut names);
    for declarator in index.of(kinds().variable_declarator) {
        if let Some((holder, map)) = read_map(declarator) {
            let keys = names.maps.entry(holder).or_default();
            for entry in map.entries {
                keys.entries.insert(entry.key);
            }
            for entry in map.inline {
                keys.inline.insert(entry.key);
            }
        }
        if let Some(record) = record_entries(declarator) {
            names.records.insert(record.holder);
        }
    }
    names
}

/// The names that the file loads. A path of the project begins with a dot or with a sign that stands for its folder; a package
/// has no table of the project: `_.map`.
///
// port: src/extractors/plugins/javascript/dispatch-maps.ts#importedNames@cf2ad9f220df
fn read_imported<'t>(index: &Index<'t>, names: &mut MapNames<'t>) {
    let (k, f) = (kinds(), fields());
    for statement in index.tree.root().named_children().filter(|child| child.is(k.import_statement)) {
        let source = statement.text_of(f.source).map_or("", unquoted);
        let of_project = js_regex!(r"^(?:\.{1,2}\/|[@~#]\/)").test(source);
        let named = index.below(statement, k.import_specifier).filter_map(|specifier| specifier.child(f.alias).or_else(|| specifier.child(f.name)));
        let whole = index.below(statement, k.identifier).filter(|name| name.parent().is_some_and(|around| around.is(k.import_clause)));
        for name in named.chain(whole) {
            names.imported.insert(name.text());
            if of_project {
                names.of_project.insert(name.text());
            }
        }
    }
}

/// The two parts of `ACTIONS.save`, and nothing for a name with more dots or with none.
fn of_two(call_name: &str) -> Option<(&str, &str)> {
    call_name.split_once('.').filter(|(holder, key)| !holder.is_empty() && !key.contains('.'))
}

/// Whether a call reads a key of what the file loads from the project: `ACTIONS.map(…)`. The key may be one of an object there,
/// though it looks like the method of a list, and only what reads that file can tell.
///
// port: src/extractors/plugins/javascript/dispatch-maps.ts#importedMapMember@ecf9ae26550f
pub fn imported_map_member(index: &Index, call_name: &str) -> bool {
    of_two(call_name).is_some_and(|(holder, _)| index.map_names().of_project.contains(holder))
}

/// The name of a call of what is looked up in such a table: `ACTIONS.save` for `ACTIONS["save"]()`, and `ACTIONS[]`, any of its
/// functions, for `ACTIONS[kind]()`. It is one of the file or something the file loads.
///
// port: src/extractors/plugins/javascript/dispatch-maps.ts#dispatchMapCallee@12e766df1486
pub fn dispatch_map_callee<'t>(index: &Index<'t>, callee: Node<'t>) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let object = callee.child_of(f.object, k.identifier).filter(|_| callee.is(k.subscript_expression))?.text();
    let names = index.map_names();
    if !names.maps.get(object).is_some_and(|keys| !keys.entries.is_empty()) && !names.imported.contains(object) {
        return None;
    }
    let key = callee.child_of(f.index, k.string).filter(|key| js_regex!(r#"^["'][A-Za-z_$][\w$]*["']$"#).test(key.text()));
    Some(key.map_or_else(|| [object, "[]"].concat(), |key| [object, ".", unquoted(key.text())].concat()).into())
}

/// Whether a call names a key of a table of the file (`ACTIONS.send(…)`), with `with_inline` one for a function written in
/// place too.
///
// port: src/extractors/plugins/javascript/dispatch-maps.ts#dispatchMapMember@4da4a571529e
pub fn dispatch_map_member(index: &Index, call_name: &str, with_inline: bool) -> bool {
    let Some((holder, key)) = of_two(call_name) else { return false };
    index.map_names().maps.get(holder).is_some_and(|keys| keys.entries.contains(key) || (with_inline && keys.inline.contains(key)))
}

/// Whether a key is worked out while the program runs: `stores[kind]`, and not `stores["club"]` or `stores[0]`.
///
// port: src/extractors/plugins/javascript/dispatch-maps.ts#runtimeIndex@f8a94813baa1
fn is_computed(key: Option<Node>) -> bool {
    key.is_some_and(|key| !key.is_one_of(&[kinds().string, kinds().number, kinds().template_string]))
}

/// A call of a name or of a member, under what says a type of it.
fn named_call<'t>(value: Option<Node<'t>>) -> Option<Node<'t>> {
    untyped(value).filter(|value| value.is(kinds().call_expression) && value.child(fields().function).is_some_and(names_value))
}

/// A record of what calls give: `const stores = { [Kind.Club]: useClubStore(), player: usePlayerStore() }`. A lookup in it at
/// run time (`stores[props.kind]`) gives what one of the calls did.
///
// port: src/extractors/plugins/javascript/dispatch-maps.ts#recordEntries@e054dc5fcb0f
pub fn record_entries<'t>(declarator: Node<'t>) -> Option<CallRecord<'t>> {
    let (k, f) = (kinds(), fields());
    let holder = constant_name(declarator)?;
    let object = untyped(declarator.child(f.value)).filter(|value| value.is(k.object))?;
    let mut entries = Vec::new();
    for member in object.named_children().filter(|member| !member.is(k.comment)) {
        let call = named_call(member.child(f.value)).filter(|_| member.is(k.pair))?;
        entries.push((call, member.child(f.key).and_then(entry_key)));
    }
    (!entries.is_empty()).then_some(CallRecord { holder, entries })
}

/// The text of a literal in single quotes, and nothing for an empty one.
fn quoted_key(literal: &str) -> Option<Text<'_>> {
    let text = unquoted(literal);
    (!text.is_empty()).then(|| ["'", text, "'"].concat().into())
}

/// The key of a member of a record: what is quoted, or the name that a computed one reads.
///
// port: src/extractors/plugins/javascript/dispatch-maps.ts#entryKey@23d801e503fd
fn entry_key(key: Node<'_>) -> Option<Text<'_>> {
    let k = kinds();
    if key.is_one_of(&[k.property_identifier, k.identifier]) {
        return Some(["'", key.text(), "'"].concat().into());
    }
    if key.is(k.string) {
        return quoted_key(key.text());
    }
    let inner = key.named_child(0).filter(|_| key.is(k.computed_property_name))?;
    if inner.is(k.string) {
        return quoted_key(inner.text());
    }
    inner.text().split('.').all(is_name).then(|| inner.text().into())
}

/// The origin of a value that is a property of the component and nothing made of one.
fn plain_prop<'t>(index: &Index<'t>, value: Node<'t>) -> Option<Origin<'t>> {
    expression_origin(index, value)
        .filter(|found| found.transform.is_none() && found.derivation.is_empty() && found.origin.kind == "prop")
        .map(|found| found.origin)
}

/// Where the key comes from with which a record is read: the property `kind` for `stores[props.kind].actions`. What uses the
/// component says the value of a property, and of nothing else.
///
// port: src/extractors/plugins/javascript/dispatch-maps.ts#recordIndexOrigin@3803f4a56aa2
pub fn record_index_origin<'t>(index: &Index<'t>, node: Node<'t>) -> Option<Origin<'t>> {
    let (k, f) = (kinds(), fields());
    let mut read = node;
    while read.is(k.member_expression) {
        read = read.child(f.object)?;
    }
    read.child_of(f.object, k.identifier).filter(|holder| read.is(k.subscript_expression) && index.map_names().records.contains(holder.text()))?;
    plain_prop(index, read.child(f.index)?)
}

/// What a `switch` on a property picks, as the record that its cases are and the property that is its key:
///
/// ```js
/// const store = (() => { switch (props.kind) { case "club": return useClubStore(); case "player": return usePlayerStore(); } })();
/// ```
///
/// Cases that share a `return` have an entry each. A `default` that gives something has no key, so that the read reaches every
/// entry, and one that only throws has no entry. The `switch` may also stand in a function of the file with one parameter that
/// is handed the property. A function that does anything else says nothing.
///
// port: src/extractors/plugins/javascript/dispatch-maps.ts#switchRecordEntries@9b0080c507c4
pub fn switch_record_entries<'t>(index: &Index<'t>, declarator: Node<'t>) -> Option<(CallRecord<'t>, Origin<'t>)> {
    let (k, f) = (kinds(), fields());
    let holder = constant_name(declarator)?;
    let call = declarator.child_of(f.value, k.call_expression)?;
    let arguments: Vec<_> = arguments_of(call).collect();
    let function = call.child(f.function)?.under(&[k.parenthesized_expression])?;
    let (switch, origin) = if is_function_expression(function) {
        if !arguments.is_empty() || parameter_list(function).is_some_and(|list| list.named_child_count() > 0) {
            return None;
        }
        let switch = sole_switch(function)?;
        (switch, prop_origin(index, switch.child(f.value)))
    } else {
        let [argument] = arguments[..] else { return None };
        let helper = local_function(index, function.is(k.identifier).then(|| function.text())?)?;
        let list = parameter_list(helper)?;
        let only = if list.is(k.identifier) { list } else { list.named_child(0).filter(|_| list.named_child_count() == 1)? };
        let name = if only.is(k.identifier) { only } else { only.child_of(f.pattern, k.identifier).filter(|_| only.is(k.required_parameter))? };
        let switch = sole_switch(helper)?;
        let subject = switch.child(f.value)?.under(&[k.parenthesized_expression])?;
        (switch, prop_origin(index, Some(argument)).filter(|_| subject.is(k.identifier) && subject.text() == name.text()))
    };
    let origin = origin?;
    Some((CallRecord { holder, entries: switch_arms(switch)? }, origin))
}

/// The origin of a property, in parentheses or not.
///
// port: src/extractors/plugins/javascript/dispatch-maps.ts#propOrigin@8a5ee56e024b
fn prop_origin<'t>(index: &Index<'t>, node: Option<Node<'t>>) -> Option<Origin<'t>> {
    plain_prop(index, unwrap_parenthesized(node?)?)
}

/// The one `switch` that the body of a function is.
///
// port: src/extractors/plugins/javascript/dispatch-maps.ts#soleSwitch@b23cef0578a0
fn sole_switch(function: Node<'_>) -> Option<Node<'_>> {
    let body = function.child_of(fields().body, kinds().statement_block)?;
    model::only(body.named_children().filter(|child| !child.is(kinds().comment))).filter(|only| only.is(more::kinds().switch_statement))
}

/// A function that the file declares at its top by this name.
///
// port: src/extractors/plugins/javascript/dispatch-maps.ts#localFunction@3529fececc7b
fn local_function<'t>(index: &Index<'t>, name: &str) -> Option<Node<'t>> {
    index.functions_at_top().get(name).copied()
}

/// The first function of each name that the file declares at its top.
///
// port: src/extractors/plugins/javascript/dispatch-maps.ts#functionsAtTop@781abeb2aa70
pub fn functions_at_top<'t>(index: &Index<'t>) -> LookupMap<&'t str, Node<'t>> {
    let (k, f) = (kinds(), fields());
    let mut functions = LookupMap::new();
    let mut add = |declaration: Node<'t>, function: Node<'t>| {
        declaration.text_of(f.name).map(|name| *functions.entry(name).or_insert(function));
    };
    for statement in index.tree.root().named_children() {
        let exported = statement.named_children().find(|child| child.is_one_of(&[k.function_declaration, k.lexical_declaration]));
        let declaration = exported.filter(|_| statement.is(k.export_statement)).unwrap_or(statement);
        if declaration.is(k.function_declaration) {
            add(declaration, declaration);
        } else if declaration.is(k.lexical_declaration) {
            for declarator in declaration.named_children().filter(|child| child.is(k.variable_declarator)) {
                if let Some(function) = declarator.child(f.value).filter(|value| is_function_expression(*value)) {
                    add(declarator, function);
                }
            }
        }
    }
    functions
}

/// The entries of a `switch` whose every arm gives what a call gives, or throws.
///
// port: src/extractors/plugins/javascript/dispatch-maps.ts#switchArms@cce56682dfe9
fn switch_arms<'t>(switch: Node<'t>) -> Option<Vec<(Node<'t>, Option<Text<'t>>)>> {
    let (k, f) = (kinds(), fields());
    let is_code = |node: &Node| !node.is(k.comment);
    let mut entries = Vec::new();
    let mut waiting: Vec<Option<Text>> = Vec::new();
    for arm in switch.child(f.body).into_iter().flat_map(|body| body.named_children()).filter(is_code) {
        let label = arm.child(f.value);
        waiting.push(if arm.is(k.switch_case) {
            Some(label.filter(|label| label.is(k.string)).and_then(|label| quoted_key(label.text()))?)
        } else if arm.is(k.switch_default) {
            None
        } else {
            return None;
        });
        let mut statements = arm.named_children().filter(|child| is_code(child) && Some(*child) != label);
        let Some(mut only) = statements.next() else { continue };
        if statements.next().is_some() {
            return None;
        }
        if only.is(k.statement_block) {
            only = model::only(only.named_children().filter(is_code))?;
        }
        if only.is(k.throw_statement) {
            waiting.clear();
            continue;
        }
        let call = named_call(only.named_children().find(is_code)).filter(|_| only.is(k.return_statement))?;
        entries.extend(waiting.drain(..).map(|key| (call, key)));
    }
    (waiting.is_empty() && !entries.is_empty()).then_some(entries)
}

/// A member of what a record gives for a key that is worked out, as a name: `stores[].actions` for `stores[props.kind].actions`.
/// Nothing for a key that is known, for a step that may be left out, and with a call in the chain.
///
// port: src/extractors/plugins/javascript/dispatch-maps.ts#recordMemberChain@a6e506e13694
pub fn record_member_chain<'t>(index: &Index<'t>, node: Node<'t>) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let may_stop = |node: Node<'t>| node.children().any(|child| child.is_word("?."));
    let mut members = Vec::new();
    let mut read = node;
    while read.is(k.member_expression) {
        members.push(read.child_of(f.property, k.property_identifier).filter(|_| !may_stop(read))?.text());
        read = read.child(f.object)?;
    }
    if !read.is(k.subscript_expression) || may_stop(read) {
        return None;
    }
    let holder = read.child_of(f.object, k.identifier)?.text();
    if !is_computed(read.child(f.index)) || !index.map_names().records.contains(holder) {
        return None;
    }
    let mut name = [holder, "[]"].concat();
    for member in members.into_iter().rev() {
        name.push('.');
        name.push_str(member);
    }
    Some(name.into())
}

/// The name of a call on such a record: `stores[].actions.save` for `stores[props.kind].actions.save()`.
///
// port: src/extractors/plugins/javascript/dispatch-maps.ts#recordCallee@df0c31c0631b
pub fn record_callee<'t>(index: &Index<'t>, callee: Node<'t>) -> Option<Text<'t>> {
    record_member_chain(index, callee).filter(|_| callee.is(kinds().member_expression))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{at, first, with_tree};

    fn shown<'t>(entries: &[DispatchMapEntry<'t>]) -> Vec<(&'t str, &'t str)> {
        entries.iter().map(|entry| (entry.key, entry.value.text())).collect()
    }

    #[test]
    fn a_table_holds_functions_by_their_keys() {
        let text = "const ACTIONS = ({ save: saveClub, 'list': clubs.load, remove, /* late */ add() {}, kick: () => 1 } as const);";
        with_tree(text, |index| {
            let map = dispatch_map_entries(first(index, kinds().variable_declarator)).unwrap();
            assert_eq!((map.holder, shown(&map.entries)), ("ACTIONS", vec![("save", "saveClub"), ("list", "clubs.load"), ("remove", "remove")]));
            for (name, with_inline, is_member) in [
                ("ACTIONS.save", false, true),
                ("ACTIONS.kick", false, false),
                ("ACTIONS.kick", true, true),
                ("ACTIONS.save.x", true, false),
                ("save", true, false),
                (".save", true, false),
            ] {
                assert_eq!(dispatch_map_member(index, name, with_inline), is_member, "{name}");
            }
        });
        let others = ["let A = { save: saveClub }", "const A = { save: 1 }", "const A = { ...b, save }", "const { A } = { save }", "const A = { on: true }"];
        for text in others.into_iter().chain(["const A = { save: () => 1 }", "const A = {}", "var A = { save }", "const A = { save: a?.b }"]) {
            with_tree(text, |index| assert!(dispatch_map_entries(first(index, kinds().variable_declarator)).is_none(), "{text}"));
        }
    }

    #[test]
    fn a_table_is_exported_without_a_name() {
        with_tree("export default { save: saveClub, list: () => load(), 4: kick } satisfies Actions", |index| {
            let map = default_export_map(first(index, kinds().export_statement)).unwrap();
            assert_eq!((shown(&map.entries), shown(&map.inline)), (vec![("save", "saveClub"), ("4", "kick")], vec![("list", "() => load()")]));
        });
        for text in ["export default { name: 'Club' }", "export const a = { save }", "export default saveClub"] {
            with_tree(text, |index| assert!(default_export_map(first(index, kinds().export_statement)).is_none(), "{text}"));
        }
    }

    #[test]
    fn a_call_goes_through_a_table() {
        let text = "import { A as ACTIONS, B } from './actions'; import _, * as all from 'kit'; import C from '@/c';
            const M = { save }; const P = { save: () => 1 };
            M['save'](); M[kind](); M['a-b'](); ACTIONS[kind](); A[kind](); _[kind](); all[kind](); P[kind](); M.save();";
        with_tree(text, |index| {
            let callee = |text| dispatch_map_callee(index, at(index, text));
            for (text, name) in [("M['save']", "M.save"), ("M[kind]", "M[]"), ("M['a-b']", "M[]"), ("ACTIONS[kind]", "ACTIONS[]"), ("_[kind]", "_[]")] {
                assert_eq!(callee(text).as_deref(), Some(name));
            }
            for text in ["A[kind]", "all[kind]", "P[kind]", "M.save"] {
                assert_eq!(callee(text), None, "{text}");
            }
            let imported = |name| imported_map_member(index, name);
            assert!(imported("ACTIONS.map") && imported("B.map") && imported("C.map") && !imported("_.map") && !imported("A.map") && !imported("B.a.b"));
        });
    }

    #[test]
    fn a_record_holds_what_calls_give() {
        let text =
            "const stores = { [Kind.Club]: useClubs(), 'player': api.usePlayers(id) as Store, ['']: useA(), [a + b]: useB(), 7: useC(), ['car']: useD() };
            stores[props.kind].actions.save(); stores['club'].load(); stores[kind](); other[kind].load();";
        with_tree(text, |index| {
            let record = record_entries(first(index, kinds().variable_declarator)).unwrap();
            let keys: Vec<_> = record.entries.iter().map(|(call, key)| (call.child(fields().function).unwrap().text(), key.as_deref())).collect();
            let expected = [
                ("useClubs", Some("Kind.Club")),
                ("api.usePlayers", Some("'player'")),
                ("useA", None),
                ("useB", None),
                ("useC", None),
                ("useD", Some("'car'")),
            ];
            assert_eq!((record.holder, keys), ("stores", expected.to_vec()));
            assert_eq!(record_callee(index, at(index, "stores[props.kind].actions.save")).as_deref(), Some("stores[].actions.save"));
            assert_eq!(record_member_chain(index, at(index, "stores[kind]")).as_deref(), Some("stores[]"));
            for text in ["stores[kind]", "stores['club'].load", "other[kind].load"] {
                assert_eq!(record_callee(index, at(index, text)), None, "{text}");
            }
        });
        for text in ["const a = { b: load }", "const a = { b: load()() }", "const a = { ...load() }", "const a = {}", "let a = { b: load() }"] {
            with_tree(text, |index| assert!(record_entries(first(index, kinds().variable_declarator)).is_none(), "{text}"));
        }
    }

    /// The entries of the first `switch` of a text.
    fn arms(text: &str) -> Option<Vec<(String, Option<String>)>> {
        with_tree(text, |index| {
            let arms = switch_arms(first(index, more::kinds().switch_statement))?;
            Some(arms.into_iter().map(|(call, key)| (call.text().to_string(), key.map(Text::into_owned))).collect())
        })
    }

    #[test]
    fn a_switch_picks_what_a_call_gives() {
        let cases =
            "switch (kind) { case 'club': case 'team': return useClubs(); /* and */ case 'player': { return usePlayers() } default: throw new Error() }";
        let entry = |call: &str, key: Option<&str>| (call.to_string(), key.map(str::to_owned));
        assert_eq!(arms(cases), Some(vec![entry("useClubs()", Some("'club'")), entry("useClubs()", Some("'team'")), entry("usePlayers()", Some("'player'"))]));
        assert_eq!(arms("switch (a) { default: return load() }"), Some(vec![entry("load()", None)]));
        for text in [
            "case 1: return a()",
            "case 'a': b(); return a()",
            "case 'a': return 1",
            "case 'a': return a(); case 'b':",
            "case 'a': break",
            "default: throw a",
            "case '': return a()",
        ] {
            assert_eq!(arms(&format!("switch (a) {{ {text} }}")), None, "{text}");
        }
    }

    #[test]
    fn a_function_of_the_file_is_found_by_its_name() {
        let text = "const pick = 1; export const pick = (kind) => { switch (kind) {} }; function goal() { return 1 } export function kick() { switch (a) {} }";
        with_tree(text, |index| {
            let has_switch = |name| local_function(index, name).map(|function| sole_switch(function).is_some());
            assert_eq!([has_switch("pick"), has_switch("goal"), has_switch("kick"), has_switch("play")], [Some(true), Some(false), Some(true), None]);
        });
    }
}
