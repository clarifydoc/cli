//! The types that the comment before a declaration states, as plain JavaScript writes them: `@param {Club} club`.
//!
//! An annotation of TypeScript on the same declaration always wins over them.

use file_tree::Node;
use js_regex::{js_regex, JsRegex};
use lookup::LookupMap;
use model::{first_units, trim};

use crate::index::Index;
use crate::node_utils::is_name;
use crate::records::Text;
use crate::syntax::{kinds, Steps};

/// The comment directly before a declaration, its decorators and an `export` around it left out.
///
// port: src/extractors/plugins/javascript/jsdoc.ts#precedingJsDoc@572aeb9850df
pub fn preceding_js_doc<'t>(_: &Index<'t>, node: Node<'t>) -> Option<&'t str> {
    let target = node.parent().filter(|around| around.is(kinds().export_statement)).unwrap_or(node);
    let mut ahead = std::iter::successors(target.previous_named_sibling(), |sibling| sibling.previous_named_sibling());
    let before = ahead.find(|sibling| !sibling.is(kinds().decorator))?;
    Some(before.text()).filter(|text| before.is(kinds().comment) && text.starts_with("/**"))
}

/// How far the type of a tag is read for its end.
///
// port: src/extractors/plugins/javascript/jsdoc.ts#MAX_JSDOC_TYPE_LENGTH@0ae7c05e2607
const MAX_TYPE_LENGTH: usize = 400;

/// The type in braces that a text begins with, and what stands behind it.
///
// port: src/extractors/plugins/javascript/jsdoc.ts#bracedType@5bfffab820ee
fn braced_type(text: &str) -> Option<(&str, &str)> {
    let text = text.trim_start_matches([' ', '\t']).strip_prefix('{')?;
    let mut depth = 1;
    for (at, byte) in first_units(text, MAX_TYPE_LENGTH - 1).bytes().enumerate() {
        match byte {
            b'{' => depth += 1,
            b'}' => depth -= 1,
            _ => {}
        }
        if depth == 0 {
            return Some((&text[..at], &text[at + 1..]));
        }
    }
    None
}

/// A type as the linker reads it: `import('./club.js').Club`, `?Club`, `!Club` and `Club=` are all `Club`. Nothing for one that
/// states no receiver: `*`, `?` and `...Club`.
///
// port: src/extractors/plugins/javascript/jsdoc.ts#normalizeJsDocType@c8835ae1daa5
fn normalized(written: &str) -> Option<String> {
    let text = js_regex!(r"\s+", "g").replace(written, " ");
    let text = js_regex!(r#"\bimport\(\s*(['"])[^'"]*\1\s*\)\."#, "g").replace(trim(&text), "");
    let text = text.trim_start_matches(['?', '!']);
    let text = trim(text.strip_suffix('=').unwrap_or(text));
    (!text.is_empty() && !matches!(text, "*" | "?") && !text.starts_with("...")).then(|| text.to_string())
}

/// The types that the tags of a pattern state, each with what stands behind it.
fn tagged<'t>(doc: &'t str, tag: &'t JsRegex) -> impl Iterator<Item = (&'t str, &'t str)> {
    tag.match_all(doc).filter_map(|found| braced_type(&doc[found.end()..]))
}

/// The type of the first tag, nothing where that one states none.
fn first_type(doc: &str, tag: &JsRegex) -> Option<String> {
    normalized(braced_type(&doc[tag.exec(doc, 0)?.end()..])?.0)
}

/// The type of each parameter by its name, the first one where several tags name it: `@param {Club} club`, `[club]` and
/// `[club=first]` too. A name with a dot describes a member and no parameter.
///
// port: src/extractors/plugins/javascript/jsdoc.ts#jsDocParamTypes@7b08af4fa544
pub fn js_doc_param_types<'t>(doc: &'t str) -> LookupMap<Text<'t>, Text<'t>> {
    let mut types: LookupMap<Text, Text> = LookupMap::new();
    for (written, rest) in tagged(doc, js_regex!(r"@(?:param|arg|argument)\b", "g")) {
        let Some(name) = js_regex!(r"^\s*\[?\s*([A-Za-z_$][\w$]*)(?![\w$.])").first_group(rest) else { continue };
        if let Some(stated) = normalized(written) {
            types.entry(name.into()).or_insert(stated.into());
        }
    }
    types
}

// port: src/extractors/plugins/javascript/jsdoc.ts#jsDocReturnType@a7821cecc055
pub fn js_doc_return_type<'t>(doc: &'t str) -> Option<Text<'t>> {
    first_type(doc, js_regex!(r"@returns?\b")).map(Text::Owned)
}

/// The names of the exceptions that a function throws. A type that is no name states none.
///
// port: src/extractors/plugins/javascript/jsdoc.ts#jsDocThrows@8590d08378e6
pub fn js_doc_throws<'t>(doc: &'t str) -> Vec<Text<'t>> {
    let mut names: Vec<Text> = Vec::new();
    for name in tagged(doc, js_regex!(r"@(?:throws|exception)\b", "g")).flat_map(|(written, _)| written.split('|')).map(trim) {
        if name.split('.').all(is_name) && !names.iter().any(|known| known == name) {
            names.push(name.into());
        }
    }
    names
}

// port: src/extractors/plugins/javascript/jsdoc.ts#jsDocTypeTag@6cf4150d008b
pub fn js_doc_type_tag<'t>(doc: &'t str) -> Option<Text<'t>> {
    first_type(doc, js_regex!(r"@type\b")).map(Text::Owned)
}

/// The names of the interfaces that a class implements, without their type arguments.
///
// port: src/extractors/plugins/javascript/jsdoc.ts#jsDocImplements@3f6098f6eadf
pub fn js_doc_implements<'t>(doc: &'t str) -> Vec<Text<'t>> {
    let bare = |stated: String| trim(stated.split('<').next().unwrap_or_default()).to_string();
    let names = tagged(doc, js_regex!(r"@implements\b", "g")).filter_map(|(written, _)| normalized(written)).map(bare);
    names.filter(|name| js_regex!(r"^[A-Za-z_$][\w$.]*$").test(name.as_str())).map(Text::Owned).collect()
}

/// Whether the comment of a class says that it is an interface.
///
// port: src/extractors/plugins/javascript/jsdoc.ts#jsDocIsInterface@78c2756973f1
pub fn js_doc_is_interface(doc: &str) -> bool {
    js_regex!(r"@interface\b").test(doc)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{first, with_tree};

    #[test]
    fn a_comment_stands_right_before_its_declaration() {
        let doc = |text: &str| with_tree(text, |index| preceding_js_doc(index, first(index, kinds().class_declaration)).map(str::to_string));
        assert_eq!(doc("/** a */ /** b */ export class Club {}").as_deref(), Some("/** b */"));
        assert_eq!(doc("/** a */ @Team() class Club {}").as_deref(), Some("/** a */"));
        let method = |text: &str| with_tree(text, |index| preceding_js_doc(index, first(index, kinds().method_definition)).map(str::to_string));
        assert_eq!(method("class Club { /** a */ @Get() @Late() play() {} }").as_deref(), Some("/** a */"));
        assert_eq!(method("class Club { /** a */ coach; play() {} }"), None);
        assert_eq!(doc("/* a */ class Club {}"), None);
        assert_eq!(doc("/** a */ let b; class Club {}"), None);
        assert_eq!(doc("class Club {}"), None);
    }

    #[test]
    fn a_parameter_has_a_type() {
        let types = |doc: &str| {
            let types = js_doc_param_types(doc);
            ["b", "c", "club", "coach", "rest"].into_iter().filter_map(|name| Some(format!("{name}: {}", types.get(name)?))).collect::<Vec<_>>()
        };
        assert_eq!(
            types("@param {Club} club @arg {?Coach} [coach=first] @argument {{ a: { b: 1 } }} [ rest ]"),
            ["club: Club", "coach: Coach", "rest: { a: { b: 1 } }"]
        );
        assert_eq!(types("@param {Club} club.name @param club @param {*} a @param {...Club} b @param {?} c @param {Club"), Vec::<String>::new());
        assert_eq!(types("@param {! ?} a @param {? *} b @param {! Club} c"), ["c: Club"]);
        assert_eq!(types("@param {A} club @param {B} club @params {C} d"), ["club: A"]);
        assert_eq!(types("@param {import('./club.js').Club=} club @param {Map<A,\n * B>} b"), ["b: Map<A, * B>", "club: Club"]);
        assert_eq!(types(&format!("@param {{{}}} club", "é".repeat(398))).len(), 1);
        assert_eq!(types(&format!("@param {{{}}} club", "é".repeat(399))).len(), 0);
    }

    #[test]
    fn the_other_tags_state_types_too() {
        assert_eq!(js_doc_return_type("@returns {!Club} @return {Coach}").as_deref(), Some("Club"));
        assert_eq!(js_doc_return_type("@returns the club @return {Coach}"), None);
        assert_eq!(js_doc_type_tag("@typedef {A} B @type\t{Club}").as_deref(), Some("Club"));
        assert_eq!(js_doc_throws("@throws {Foul|league.Late} @exception {Foul} @throws {*} @throws {A<B>}"), ["Foul", "league.Late"]);
        assert_eq!(js_doc_implements("@implements {Club<Player>} @implements {!league.Team} @implements {{a: 1}}"), ["Club", "league.Team"]);
        assert_eq!(["@interface", "@interfaces"].map(js_doc_is_interface), [true, false]);
    }
}
