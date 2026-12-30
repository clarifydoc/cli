//! The fields of a struct.

use std::borrow::Cow;

use file_program::Field;
use js_regex::js_regex;
use model::{is_space, trim};

/// The type of a field, with one space for each run of blanks.
fn one_spaced(of: &str) -> Cow<'_, str> {
    if of.contains(is_space) {
        js_regex!(r"\s+", "g").replace(of, " ").into()
    } else {
        of.into()
    }
}

/// The tags behind a member, each as `key:"value"`, and where they begin.
///
// port: src/extractors/plugins/go/bound-tags.ts#goTags@6698192963ed
pub fn tags(member: &str) -> Option<(Vec<Cow<'_, str>>, usize)> {
    let tag = js_regex!(r"`([^`]*)`\s*$").exec(member, 0)?;
    let all = js_regex!(r#"(\w+):"((?:[^"\\]|\\.)*)""#, "g").match_all(tag.get(1)?).map(|found| found.as_str().into()).collect();
    Some((all, tag.start()))
}

/// The part of a request that a framework puts into a field with a tag: `param:"club"`, `query:"season"`.
///
// port: src/extractors/plugins/go/bound-tags.ts#boundFromTags@a8e4544c437f
pub fn bound_from<'x>(tags: &[Cow<'x, str>]) -> Option<(&'static str, Cow<'x, str>)> {
    tags.iter().find_map(|tag| {
        let found = js_regex!(r#"^(param|uri|params|path|query):"([\w-]+)"#).exec(&**tag, 0)?;
        let name = found.span(2).filter(|name| &tag[name.clone()] != "-")?;
        Some((if found.get(1) == Some("query") { "query-param" } else { "route-param" }, crate::initializer::cut(tag, name)))
    })
}

/// The fields of one member: `Name string`, `a, b *Repo`, or a type alone, which stands for a field of its name. A field that
/// is a function or a struct of its own is left out.
///
// port: src/extractors/plugins/go/classes.ts#parseGoFields@3e8330bda593
pub fn fields<'x>(member: &'x str) -> Vec<Field<'x>> {
    let mut text = trim(member);
    if text.is_empty() {
        return Vec::new();
    }
    let mut decorators = Vec::new();
    if let Some((tags, at)) = tags(text) {
        text = trim(&text[..at]);
        decorators = tags;
    }
    let bound_from = bound_from(&decorators);
    if let Some(name) = js_regex!(r"^\*?\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)(?:\[[^\]]*\])?$").first_group(text) {
        let name = name.rsplit('.').next().unwrap_or_default();
        return vec![Field {
            name: name.into(),
            of: Some(text.into()),
            is_public: starts_exported(name),
            decorators,
            markers: vec!["embedded".into()],
            bound_from,
        }];
    }
    let Some(named) = js_regex!(r"^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s+(\S.*)$").exec(text, 0) else { return Vec::new() };
    let of = one_spaced(trim(named.get(2).unwrap_or_default()));
    if js_regex!(r"[{(]").test(&js_regex!(r"interface\s?\{\}|struct\s?\{\}", "g").replace(&*of, "")[..]) {
        return Vec::new();
    }
    let names = named.get(1).unwrap_or_default().split(',').map(trim).filter(|name| !name.is_empty() && *name != "_");
    let field = |name: &'x str| Field {
        name: name.into(),
        of: Some(of.clone()),
        is_public: starts_exported(name),
        decorators: decorators.clone(),
        markers: Vec::new(),
        bound_from: bound_from.clone(),
    };
    names.map(field).collect()
}

/// Whether other packages see a name.
pub fn starts_exported(name: &str) -> bool {
    name.starts_with(|c: char| c.is_ascii_uppercase())
}

/// The fields of a text that does not live on.
pub fn owned_fields<'y>(member: &str) -> Vec<Field<'y>> {
    fn own<'y>(text: Cow<str>) -> Cow<'y, str> {
        text.into_owned().into()
    }
    let owned = |field: Field| Field {
        name: own(field.name),
        of: field.of.map(own),
        is_public: field.is_public,
        decorators: field.decorators.into_iter().map(own).collect(),
        markers: field.markers.into_iter().map(own).collect(),
        bound_from: field.bound_from.map(|(kind, name)| (kind, own(name))),
    };
    fields(member).into_iter().map(owned).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn told(member: &str) -> Vec<String> {
        let tell = |field: Field| {
            format!("{} {} {} {:?} {:?} {:?}", field.name, field.of.unwrap_or_default(), field.is_public, field.decorators, field.markers, field.bound_from)
        };
        assert_eq!(fields(member), owned_fields(member));
        fields(member).into_iter().map(tell).collect()
    }

    #[test]
    fn a_member_has_its_fields() {
        assert_eq!(told("a, B  *kit.Repo"), [r#"a *kit.Repo false [] [] None"#, r#"B *kit.Repo true [] [] None"#]);
        assert_eq!(told("ID  int `json:\"id,x\" param:\"club\"` "), [r#"ID int true ["json:\"id,x\"", "param:\"club\""] [] Some(("route-param", "club"))"#]);
        assert_eq!(told("*kit.Base[int] `query:\"-\"`"), [r#"Base *kit.Base[int] true ["query:\"-\""] ["embedded"] None"#]);
        assert_eq!(
            told("season map[string]interface {} `query:\"season\"`"),
            [r#"season map[string]interface {} false ["query:\"season\""] [] Some(("query-param", "season"))"#]
        );
        assert_eq!((told("kick func(int)"), told("bay struct { a int"), told("_ int"), told("")), (vec![], vec![], vec![], vec![]));
    }
}
