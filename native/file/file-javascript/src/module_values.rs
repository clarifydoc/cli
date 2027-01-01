//! Names of a module that stand for a text.

use file_tree::Node;
use js_regex::{js_regex, units};
use lookup::LookupMap;

use crate::index::Index;
use crate::records::{Keyed, Text};
use crate::shared::node_helpers::unquoted;
use crate::string_constants::{is_key, members_of_enum};
use crate::syntax::{fields, kinds, Steps};
use crate::url_expr::render_url_expr;

/// How many values are kept of a file, and of one enum.
const MOST: usize = 200;
/// How many bytes may be put in the holes of the values of a file: a few lines can name each other into any size.
const LONGEST: usize = 1 << 25;

/// The addresses that a module names at its top. The members of an object are named with it, three levels deep:
///
/// ```text
/// const HOST = "localhost";
/// export const environment = { apiUrl: "http://" + HOST + "/api/" };      environment.apiUrl    http://localhost/api/
/// ```
///
/// What is named in the file is put in its place, the rest stays a hole. Kept are texts with a `/`, versions (`v1`), what is
/// named as a path, and all texts of enums.
///
// port: src/extractors/plugins/javascript/module-values.ts#extractModuleValues@7592378c71b8
// port: src/extractors/plugins/javascript/module-values.ts#URLISH_LITERAL@46dad45732f5
// port: src/extractors/plugins/javascript/module-values.ts#PATH_MEMBER@1cbc72f34014
pub fn extract_module_values<'t>(index: &Index<'t>) -> Keyed<'t, Text<'t>> {
    let mut kept = Keyed::default();
    let may_have_some =
        js_regex!(r#"['"`][^'"`\n]*\/|\b\w*(?:[pP]ath|[rR]oute)\s*:|\b\w*(?:[pP]aths|[rR]outes|PATHS|ROUTES|[pP]refix(?:es)?|PREFIX(?:ES)?)\s*[:=]|\benum\b"#);
    if !may_have_some.test(index.text) {
        return kept;
    }
    let enums = values_of_enums(index);
    // An enum of a project may have hundreds of members, and one file all enums of it: the bound is one for each.
    let mut of_enum: LookupMap<&str, usize> = LookupMap::new();
    for (key, value) in &enums.rows {
        let name = key.split('.').next().unwrap_or_default();
        let count = of_enum.get(name).copied().unwrap_or(0);
        if count < MOST && of_enum.len() <= 300 {
            of_enum.insert(name, count + 1);
            kept.set(key.clone(), value.clone());
        }
    }
    let values = values_of_module(index, &enums);
    let mut resolver = Resolver { values: &values, known: LookupMap::new(), left: LONGEST };
    let mut count = 0;
    for (place, (key, _)) in values.rows.iter().enumerate() {
        if count == MOST {
            break;
        }
        if kept.get(key).is_some() {
            continue;
        }
        let resolved = resolver.at(place, 0);
        // An index route is an empty path.
        let is_route = || {
            js_regex!(r"(?:^|\.)\w*(?:[pP]ath|[rR]oute)$|^\w*(?:[pP]aths|[rR]outes|PATHS|ROUTES|[pP]refix(?:es)?|PREFIX(?:ES)?)\.").test(&**key)
                && js_regex!(r"^[\w\-:.*]*$").test(&*resolved)
        };
        if resolved.contains('/') || js_regex!(r"^v?\d+(?:\.\d+)*$").test(&*resolved) || is_route() {
            kept.set(key.clone(), resolved);
            count += 1;
        }
    }
    kept
}

/// Values by their names, in the order in which the names came.
#[derive(Default)]
struct Values<'t> {
    rows: Vec<(Text<'t>, Text<'t>)>,
    at: LookupMap<Text<'t>, usize>,
}

impl<'t> Values<'t> {
    fn set(&mut self, key: Text<'t>, value: Text<'t>) {
        let place = *self.at.entry(key.clone()).or_insert(self.rows.len());
        if place == self.rows.len() {
            self.rows.push((key, value));
        } else {
            self.rows[place].1 = value;
        }
    }

    fn get(&self, key: &str) -> Option<&Text<'t>> {
        self.at.get(key).map(|place| &self.rows[*place].1)
    }
}

/// The texts of the enums of a file, wherever they stand.
fn values_of_enums<'t>(index: &Index<'t>) -> Values<'t> {
    let mut values = Values::default();
    for (name, key, value) in index.of(kinds().enum_declaration).flat_map(members_of_enum) {
        if let Some(value) = value.filter(|value| value.is(kinds().string)) {
            values.set(format!("{name}.{key}").into(), unquoted(value.text()).into());
        }
    }
    values
}

/// The values at the top of a module as they are written, with holes for the names in them.
fn values_of_module<'t>(index: &Index<'t>, enums: &Values<'t>) -> Values<'t> {
    let (k, f) = (kinds(), fields());
    let mut values = Values::default();
    let mut default_of = None;
    for statement in index.tree.root().named_children() {
        let declared = if statement.is(k.export_statement) { statement.child(f.declaration) } else { Some(statement) };
        let Some(declared) = declared else {
            // `import urls from "./urls"; urls.clubs` reads `default.clubs`, of an object that stands there or that is named.
            let exported = statement.child(f.value);
            if exported.is_some_and(|exported| exported.is(k.object)) {
                collect(index, enums, &mut values, "default".into(), exported, 0);
            } else if let Some(name) = exported.filter(|exported| exported.is(k.identifier)) {
                default_of = Some(name.text());
            }
            continue;
        };
        if declared.is_one_of(&[k.lexical_declaration, k.variable_declaration]) {
            for declarator in declared.named_children().filter(|child| child.is(k.variable_declarator)) {
                if let Some(name) = declarator.child_of(f.name, k.identifier) {
                    collect(index, enums, &mut values, name.text().into(), declarator.child(f.value), 0);
                }
            }
        }
    }
    if let Some(name) = default_of.filter(|name| !name.is_empty()) {
        let member = |key: &str| key.strip_prefix(name).filter(|rest| rest.starts_with('.')).map(|rest| format!("default{rest}"));
        let of_default: Vec<_> = values.rows.iter().filter_map(|(key, value)| Some((member(key)?, value.clone()))).collect();
        of_default.into_iter().for_each(|(key, value)| values.set(key.into(), value));
    }
    values
}

/// Takes a value, or those in an object. It calls itself for the objects in one, three levels deep.
fn collect<'t>(index: &Index<'t>, enums: &Values<'t>, values: &mut Values<'t>, key: Text<'t>, value: Option<Node<'t>>, depth: usize) {
    let (k, f) = (kinds(), fields());
    let value = value.and_then(|value| value.under(&[k.as_expression, k.satisfies_expression, k.parenthesized_expression]));
    if !value.is_some_and(|value| value.is(k.object)) {
        if let Some(text) = render_url_expr(index, value).filter(|text| units(text) <= 300) {
            values.set(key, text);
        }
        return;
    }
    for member in value.into_iter().filter(|_| depth < 3).flat_map(Node::named_children) {
        if member.is(k.shorthand_property_identifier) {
            values.set(format!("{key}.{}", member.text()).into(), format!("${{{}}}", member.text()).into());
        } else if let Some(written) = member.child(f.key).filter(|_| member.is(k.pair)) {
            let name = if written.is(k.string) {
                unquoted(written.text())
            } else if written.is(k.computed_property_name) {
                enums.get(model::trim(unquoted(written.text()))).map_or("", |value| value)
            } else {
                written.text()
            };
            if is_key(name) {
                collect(index, enums, values, format!("{key}.{name}").into(), member.child(f.value), depth + 1);
            }
        }
    }
}

/// Values with those that they name in them. Each is worked out once for each depth.
struct Resolver<'v, 't> {
    values: &'v Values<'t>,
    known: LookupMap<(usize, usize), Text<'t>>,
    /// How many more bytes may be put in holes.
    left: usize,
}

impl<'t> Resolver<'_, 't> {
    /// The value at a place with what it names, four deep.
    fn at(&mut self, place: usize, depth: usize) -> Text<'t> {
        let value = &self.values.rows[place].1;
        if depth > 3 || !value.contains("${") {
            return value.clone();
        }
        if let Some(known) = self.known.get(&(place, depth)) {
            return known.clone();
        }
        let hole = js_regex!(r"\$\{([\w$.]+)\}", "g");
        let resolved: Text =
            hole.replace_with(&**value, |hole| self.named(hole.get(1).unwrap_or_default(), depth + 1).unwrap_or_else(|| hole.as_str().into())).into();
        self.known.insert((place, depth), resolved.clone());
        resolved
    }

    fn named(&mut self, name: &str, depth: usize) -> Option<Text<'t>> {
        let text = self.at(*self.values.at.get(name)?, depth);
        self.left = self.left.checked_sub(text.len())?;
        Some(text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{json_of, with_tree};

    fn values(text: &str) -> String {
        with_tree(text, |index| json_of(&extract_module_values(index)))
    }

    #[test]
    fn what_a_module_names_is_put_in_its_place() {
        let text = r#"
            const HOST = "localhost";
            enum Kind { Club = "club", "Match" = `match`, Count = 4, 'x-y' = "x", Plain }
            export const environment = {
                apiUrl: "http://" + HOST + "/api/", version: "v1", title: "Clubs",
                deep: { "matches": `${HOST}/matches`, list: ["/a"], more: { path: "clubs", last: { url: "/x" } } },
                [Kind.Club]: "/of/clubs", HOST,
            };
            export const routePath = "league";
            const paths = { club: "club", away: "not this one!" };
            const kindUrl = `/of/${Kind.Club}/${other}`;
        "#;
        let expected = [
            r#""Kind.Club":"club","Kind.x-y":"x","environment.apiUrl":"http://localhost/api/","environment.version":"v1""#,
            r#""environment.deep.matches":"localhost/matches","environment.deep.more.path":"clubs""#,
            r#""environment.club":"/of/clubs","routePath":"league","paths.club":"club","kindUrl":"/of/${Kind.Club}/${other}""#,
        ];
        assert_eq!(values(text), format!("{{{}}}", expected.join(",")));
    }

    #[test]
    fn a_default_export_is_named_default() {
        assert_eq!(values(r#"const urls = { clubs: "/clubs" }; export default urls;"#), r#"{"urls.clubs":"/clubs","default.clubs":"/clubs"}"#);
        assert_eq!(values(r#"export default { clubs: "/clubs" };"#), r#"{"default.clubs":"/clubs"}"#);
    }

    #[test]
    fn two_values_that_name_each_other_end() {
        assert_eq!(values("const a = { b: `${a.c}/x`, c: `${a.b}/y` };"), r#"{"a.b":"${a.c}/x/y/x/y/x","a.c":"${a.b}/y/x/y/x/y"}"#);
    }

    #[test]
    fn values_that_name_each_other_many_times_end() {
        let many = |name: &str| format!("${{{name}}}").repeat(70);
        let kept = values(&format!("const a = `/{}`; const b = `/{}`; const c = `/x`;", many("b"), many("a")));
        assert!(kept.starts_with(r#"{"a":"/"#) && kept.ends_with(r#""c":"/x"}"#));
        assert!(kept.len() < 2 * LONGEST);
    }

    #[test]
    fn a_text_without_an_address_has_no_values() {
        assert_eq!(values(r#"const club = "Rovers"; const count = 4;"#), "{}");
        assert_eq!(values(r#"const clubRoute = { path: "two words" };"#), "{}");
    }
}
