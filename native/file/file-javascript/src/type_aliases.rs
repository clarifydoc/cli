//! Names that stand for a type or for another name.

use file_tree::Node;
use js_regex::js_regex;

use crate::index::Index;
use crate::records::{NameAlias, Text, TypeAlias};
use crate::syntax::{fields, kinds, Steps};

mod kind_names {
    file_tree::kinds! {
        crate::family();
        kinds: literal_type, predefined_type;
        fields: ;
    }
}

/// Generic wrappers that keep the members of their first argument (`Readonly<{ read(): number }>`).
///
// port: src/extractors/plugins/javascript/type-aliases.ts#MEMBER_PRESERVING_WRAPPERS@98b6d88aa5a5
pub const MEMBER_PRESERVING_WRAPPERS: [&str; 3] = ["Readonly", "Partial", "Required"];

/// The declarations at the top of a file, exported or not.
pub fn top_declarations<'t>(index: &Index<'t>) -> impl Iterator<Item = Node<'t>> + use<'t> {
    let (k, f) = (kinds(), fields());
    index.tree.root().named_children().filter_map(move |top| if top.is(k.export_statement) { top.child(f.declaration) } else { Some(top) })
}

/// `type Repo = ClubRepository`, where it names one type (`Garage<T>`, `league.Club`, `Club | null`) and no object or function;
/// also a union of names, and one of texts (`'clubs' | 'players'`), as they are written.
///
// port: src/extractors/plugins/javascript/type-aliases.ts#extractTsTypeAliases@1d7093fe5868
pub fn extract_ts_type_aliases<'t>(index: &Index<'t>) -> Vec<TypeAlias<'t>> {
    let (k, f) = (kinds(), fields());
    let mut aliases = Vec::new();
    for declaration in top_declarations(index).filter(|top| top.is(k.type_alias_declaration)) {
        let Some(name) = declaration.text_of(f.name).filter(|name| !name.is_empty()) else { continue };
        let Some(value) = declaration.child(f.value) else { continue };
        let of: Text = match named_type(value) {
            Some(named) => named.text().into(),
            None if is_union_of(value, is_named) || is_union_of(value, is_text) => on_one_line(value.text()),
            None => continue,
        };
        aliases.push(TypeAlias { name: name.into(), of, line: index.line(declaration) });
    }
    aliases
}

/// The text of a union on one line, without the bar before its first arm.
fn on_one_line(text: &str) -> Text<'_> {
    let text = js_regex!(r"\s+", "g").replace(text, " ");
    js_regex!(r"^\|\s*").replace(&*text, "").into()
}

/// `const s = attrs`, exported or not: a call of `s` is one of `attrs`. A `let` may be given something else.
///
// port: src/extractors/plugins/javascript/type-aliases.ts#extractJsNameAliases@3fdbc4339f0f
pub fn extract_js_name_aliases<'t>(index: &Index<'t>) -> Vec<NameAlias<'t>> {
    let (k, f) = (kinds(), fields());
    let mut aliases = Vec::new();
    let constants = top_declarations(index).filter(|top| top.is(k.lexical_declaration) && top.child_at(0).is_some_and(|word| word.is_word("const")));
    for declarator in constants.flat_map(Node::named_children).filter(|declarator| declarator.is(k.variable_declarator)) {
        let (name, value) = (declarator.child_of(f.name, k.identifier), declarator.child_of(f.value, k.identifier));
        let Some((name, value)) = name.zip(value).filter(|(_, value)| value.text() != "undefined") else { continue };
        aliases.push(NameAlias { name: name.text().into(), target: value.text().into(), line: index.line(declarator) });
    }
    aliases
}

/// The arms of a union, those of the unions in it too.
fn arms_of(union: Node<'_>) -> Vec<Node<'_>> {
    let mut arms = Vec::new();
    let mut open = vec![union];
    while let Some(node) = open.pop() {
        if node.is(kinds().union_type) {
            open.extend(node.named_children().collect::<Vec<_>>().into_iter().rev());
        } else {
            arms.push(node);
        }
    }
    arms
}

/// `null` and `undefined`, however the grammar reads them.
///
// port: src/extractors/plugins/javascript/type-aliases.ts#EMPTY_TYPES@72211b3e46bb
fn is_empty(node: &Node) -> bool {
    let (k, own) = (kinds(), kind_names::kinds());
    (node.is(own.literal_type) && node.named_child(0).is_some_and(|value| value.is_one_of(&[k.null, k.undefined])))
        || (node.is(own.predefined_type) && ["null", "undefined"].contains(&node.text()))
}

// port: src/extractors/plugins/javascript/type-aliases.ts#NAMED_TYPES@35644ea68348
fn is_named(node: &Node) -> bool {
    let k = kinds();
    node.is_one_of(&[k.type_identifier, k.nested_type_identifier, k.generic_type])
}

fn is_text(node: &Node) -> bool {
    node.is(kind_names::kinds().literal_type) && node.named_child(0).is_some_and(|value| value.is(kinds().string))
}

/// The one named type that a type is, `null` and `undefined` beside it left out.
///
// port: src/extractors/plugins/javascript/type-aliases.ts#namedType@678462352b8a
fn named_type(node: Node<'_>) -> Option<Node<'_>> {
    let mut arms = arms_of(node).into_iter().filter(|arm| !is_empty(arm));
    arms.next().filter(|arm| arms.next().is_none() && is_named(arm))
}

/// Whether a type is a union of two or more such arms and nothing else but `null` and `undefined`.
///
// port: src/extractors/plugins/javascript/type-aliases.ts#isNamedUnion@62adf9bb46e6
// port: src/extractors/plugins/javascript/type-aliases.ts#isStringLiteralUnion@f2121668cded
fn is_union_of(node: Node, holds: fn(&Node) -> bool) -> bool {
    let arms: Vec<Node> = arms_of(node).into_iter().filter(|arm| !is_empty(arm)).collect();
    node.is(kinds().union_type) && arms.len() >= 2 && arms.iter().all(holds)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    #[test]
    fn a_type_that_names_one_type_stands_for_it() {
        let text = "type Repo = ClubRepository;\nexport type Home = league.Club | null | undefined;\ntype Cars = Garage<Car>;\n\
            type Kind =\n  | 'clubs'\n  | ('players')\n  | 'cars' | null;\ntype Side = | Club\n | Player | undefined;\n\
            type None = null; type Mixed = Club | 'club'; type Shape = { name: string }; type Kick = () => void; type One = 'club' | null;\n\
            type Kinds = 'clubs' | 'players';\nfunction inner() { type Local = Club; }";
        with_tree(text, |index| {
            let aliases = extract_ts_type_aliases(index);
            let told: Vec<_> = aliases.iter().map(|alias| (&*alias.name, &*alias.of, alias.line)).collect();
            assert_eq!(
                told,
                [
                    ("Repo", "ClubRepository", 1),
                    ("Home", "league.Club", 2),
                    ("Cars", "Garage<Car>", 3),
                    ("Side", "Club | Player | undefined", 8),
                    ("Kinds", "'clubs' | 'players'", 11)
                ]
            );
        });
    }

    #[test]
    fn a_constant_that_holds_a_name_stands_for_it() {
        with_tree("const s = attrs, t = 1;\nexport const kick = shoot;\nlet away = home; var a = b; const none = undefined; const { x } = club;", |index| {
            let aliases = extract_js_name_aliases(index);
            assert_eq!(aliases.iter().map(|alias| (&*alias.name, &*alias.target, alias.line)).collect::<Vec<_>>(), [("s", "attrs", 1), ("kick", "shoot", 2)]);
        });
    }
}
