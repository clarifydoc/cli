//! Constants that are a text.

use file_tree::Node;
use js_regex::{js_regex, units};

use crate::index::Index;
use crate::records::{Keyed, Text};
use crate::shared::node_helpers::{unquoted, unwrap_expression};
use crate::syntax::{fields, kinds, Steps};

mod own_kinds {
    file_tree::kinds! {
        crate::family();
        kinds: enum_assignment;
        fields: ;
    }
}

/// How many of a file are kept.
// port: src/extractors/plugins/javascript/string-constants.ts#MAX_CONSTANTS@72558ea9a79c
const MOST: usize = 200;

/// The longest text that is one: a name, the kind of an action, a key, and no message.
// port: src/extractors/plugins/javascript/string-constants.ts#MAX_VALUE@acf5dfaa9fbc
const LONGEST: usize = 120;

/// The texts that a module names at its top, for the other files that say them by the name:
///
/// ```text
/// export const LOAD_CLUBS = "clubs/load";                       LOAD_CLUBS
/// export const ACTIONS = { FETCH_CLUBS: "clubs/fetch" };        ACTIONS.FETCH_CLUBS
/// export enum Kind { Club = "club" }                            Kind.Club
/// ```
///
/// An object is read two levels deep. A text with a blank or a hole in it is none of them.
///
// port: src/extractors/plugins/javascript/string-constants.ts#extractStringConstants@2e1d64a96d85
// port: src/extractors/plugins/javascript/string-constants.ts#KEEPABLE@e048d5d5eed0
// port: src/extractors/plugins/javascript/string-constants.ts#WRAPPERS@b0e15248a6ab
pub fn extract_string_constants<'t>(index: &Index<'t>) -> Keyed<'t, Text<'t>> {
    let (k, f) = (kinds(), fields());
    let mut constants = Constants { index, found: Keyed::default(), count: 0 };
    if !js_regex!(r"\b(?:const|enum)\b").test(index.text) {
        return constants.found;
    }
    for statement in index.tree.root().named_children() {
        let declared = if statement.is(k.export_statement) { statement.child(f.declaration) } else { Some(statement) };
        let Some(declared) = declared else { continue };
        if declared.is(k.lexical_declaration) && declared.children().next().is_some_and(|word| word.is_word("const")) {
            for declarator in declared.named_children().filter(|child| child.is(k.variable_declarator)) {
                if let Some(name) = declarator.child_of(f.name, k.identifier) {
                    constants.collect(name.text().into(), declarator.child(f.value), 0);
                }
            }
        } else if declared.is(k.enum_declaration) {
            for (name, key, value) in members_of_enum(declared).filter(|(_, key, _)| is_key(key)) {
                constants.put(format!("{name}.{key}").into(), value.and_then(|value| literal(index, value)));
            }
        }
    }
    constants.found
}

/// The members of an enum that have a value, each with the name of the enum and with its own.
pub fn members_of_enum<'t>(declaration: Node<'t>) -> impl Iterator<Item = (&'t str, &'t str, Option<Node<'t>>)> {
    let (assignment, f) = (own_kinds::kinds().enum_assignment, fields());
    let body = declaration.child(f.body).into_iter().flat_map(Node::named_children);
    body.filter(move |member| member.is(assignment)).filter_map(move |member| {
        let (name, key) = (declaration.text_of(f.name)?, without_quote_marks(member.text_of(f.name)?));
        (!name.is_empty() && !key.is_empty()).then(|| (name, key, member.child(f.value)))
    })
}

/// A key without a quote before it and one behind it: `text.replace(/^['"]|['"]$/g, "")`.
pub fn without_quote_marks(key: &str) -> &str {
    let key = key.strip_prefix(['\'', '"']).unwrap_or(key);
    key.strip_suffix(['\'', '"']).unwrap_or(key)
}

/// `/^[\w$]+$/`.
pub fn is_key(text: &str) -> bool {
    js_regex!(r"^[\w$]+$").test(text)
}

struct Constants<'i, 't> {
    index: &'i Index<'t>,
    found: Keyed<'t, Text<'t>>,
    count: usize,
}

impl<'t> Constants<'_, 't> {
    fn put(&mut self, key: Text<'t>, value: Option<&'t str>) {
        let is_kept = |value: &&str| units(value) <= LONGEST && js_regex!(r#"^[^\s'"`\\]+$"#).test(*value);
        let Some(value) = value.filter(is_kept).filter(|_| self.count < MOST) else { return };
        self.count += usize::from(self.found.get(&key).is_none());
        self.found.set(key, value.into());
    }

    /// Takes a value, or those in an object. It calls itself for the objects in one, two levels deep.
    fn collect(&mut self, key: Text<'t>, value: Option<Node<'t>>, depth: usize) {
        let (k, f) = (kinds(), fields());
        let mut value = unwrap_expression(self.index, value);
        if let Some(call) = value.filter(|value| value.is(k.call_expression) && value.text_of(f.function) == Some("Object.freeze")) {
            let given = call.child(f.arguments).and_then(|arguments| arguments.named_child(0));
            value = unwrap_expression(self.index, given);
        }
        let Some(value) = value else { return };
        if !value.is(k.object) {
            return self.put(key, literal(self.index, value));
        }
        if depth >= 2 {
            return;
        }
        for member in value.named_children().filter(|member| member.is(k.pair)) {
            let written = member.child(f.key).filter(|key| key.is_one_of(&[k.string, k.property_identifier, k.identifier]));
            let name = written.map(|key| if key.is(k.string) { unquoted(key.text()) } else { key.text() });
            if let Some(name) = name.filter(|name| is_key(name)) {
                self.collect(format!("{key}.{name}").into(), member.child(f.value), depth + 1);
            }
        }
    }
}

/// The text of a string or of a template without a hole.
fn literal<'t>(index: &Index<'t>, value: Node<'t>) -> Option<&'t str> {
    let k = kinds();
    let value = unwrap_expression(index, Some(value))?;
    let is_whole = || value.is(k.template_string) && !value.named_children().any(|part| part.is(k.template_substitution));
    (value.is(k.string) || is_whole()).then(|| unquoted(value.text()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{json_of, with_tree};

    fn constants(text: &str) -> String {
        with_tree(text, |index| json_of(&extract_string_constants(index)))
    }

    #[test]
    fn constants_objects_and_enums_name_a_text() {
        let text = r#"
            export const LOAD_CLUBS = "clubs/load";
            export const ACTIONS = Object.freeze({ FETCH: "clubs/fetch", "drop-it": "x", "sold": 'yes', deep: { a: { b: "far" }, c: "near" } } as const);
            enum Kind { Club = "club", "Match" = `match`, Count = 4, 'x-y' = "x" }
            const wrapped = ("round") as string;
        "#;
        let expected = [
            r#""LOAD_CLUBS":"clubs/load","ACTIONS.FETCH":"clubs/fetch","ACTIONS.sold":"yes","ACTIONS.deep.c":"near""#,
            r#""Kind.Club":"club","Kind.Match":"match","wrapped":"round""#,
        ];
        assert_eq!(constants(text), format!("{{{}}}", expected.join(",")));
    }

    #[test]
    fn a_text_with_a_blank_or_a_hole_and_a_name_that_changes_are_none() {
        assert_eq!(constants(r#"const spaced = "two words", hole = `${HOST}`, empty = ""; let late = "late"; var old = "old";"#), "{}");
        assert_eq!(constants(&format!("const long = {:?};", "x".repeat(LONGEST + 1))), "{}");
        assert_eq!(constants(r#"let late = "late";"#), "{}");
    }
}
