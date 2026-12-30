//! The fields of a struct as its mapper reads them.

use std::borrow::Cow;

use js_regex::js_regex;
use model::trim;

use super::structs::Struct;
use crate::text::Text;

/// A field, or a type that stands for its own fields (`gorm.Model`).
#[derive(Debug)]
pub struct Member<'t> {
    /// Nothing of a type that stands alone.
    pub name: Option<&'t str>,
    /// Its type as it is written.
    pub of: &'t str,
    /// The type that it names, without what holds it and without its package.
    pub refers_to: &'t str,
    pub tags: Tags<'t>,
}

/// What the tag of a field says to a mapper: `gorm:"foreignKey:ClubID"`.
#[derive(Debug, Default)]
pub struct Tags<'t> {
    pub gorm: Option<&'t str>,
    pub orm: Option<&'t str>,
    pub xorm: bool,
}

impl<'t> Member<'t> {
    pub fn is_function(&self) -> bool {
        self.name.is_some() && js_regex!(r"^func\s*\(").test(self.of)
    }

    pub fn is_list(&self) -> bool {
        self.name.is_some() && js_regex!(r"^\s*\[\s*\]").test(self.of)
    }

    /// Whether it is a type that stands alone, out of a package.
    pub fn embeds(&self, of: &str, package: &str) -> bool {
        self.name.is_none() && self.refers_to == of && self.of.contains(package)
    }

    /// The type of the column: with its package, which says what the database holds.
    ///
    // port: src/extractors/plugins/go/entities.ts#GoEntityExtractor.columnType@8d900705957e
    pub fn column(&self) -> Option<&'t str> {
        let of = held_type(self.of);
        Some(of).filter(|of| !of.is_empty() && !js_regex!(r"^func\s*\(").test(*of))
    }
}

/// The fields of a struct. What declares several names at once is none.
pub fn members<'t>(text: &Text<'t>, of: &Struct<'t>) -> Vec<Member<'t>> {
    of.body.iter().filter_map(|&(row, statement)| member(text, row, statement)).collect()
}

// port: src/extractors/plugins/go/entities.ts#GoEntityExtractor.parseField@3a13e7723034
fn member<'t>(text: &Text<'t>, row: usize, statement: &'t str) -> Option<Member<'t>> {
    let one_line = |of: &str| text.forms.hold(row, js_regex!(r"\s*\n\s*", "g").replace(of, " "));
    let mut member = trim(if statement.contains('\n') { one_line(statement) } else { statement });
    let mut tags = Tags::default();
    // The first text between backticks is the tag.
    if let Some(tag) = js_regex!(r"`([^`]*)`").exec(member, 0) {
        tags = tags_in(tag.get(1).unwrap_or_default());
        let (before, behind) = (&member[..tag.start()], &member[tag.end()..]);
        member = match (trim(before), trim(behind)) {
            (before, "") => before,
            ("", behind) => behind,
            _ => trim(text.forms.hold(row, [before, behind].concat())),
        };
    }
    if js_regex!(r"^([*]?[A-Za-z_][\w.]*)$").test(member) {
        return Some(Member { name: None, of: member, refers_to: ref_type(member), tags });
    }
    let named = js_regex!(r"^([A-Za-z_]\w*)\s+([\s\S]+)$").exec(member, 0)?;
    let of = trim(named.get(2)?);
    Some(Member { name: named.get(1), of, refers_to: ref_type(of), tags })
}

// port: src/extractors/plugins/go/entities.ts#GoEntityExtractor.parseTags@45a75293ca83
fn tags_in(tag: &str) -> Tags<'_> {
    let mut tags = Tags::default();
    for pair in js_regex!(r#"(\w+)\s*:\s*"([^"]*)""#, "g").match_all(tag) {
        match pair.get(1) {
            Some("gorm") => tags.gorm = pair.get(2),
            Some("orm") => tags.orm = pair.get(2),
            Some("xorm") => tags.xorm = true,
            _ => {}
        }
    }
    tags
}

/// The type that a type is made of: `league.Club` of `[]*league.Club[int]` is `Club`.
///
// port: src/extractors/plugins/go/entities.ts#GoEntityExtractor.refType@f60a0fc61a94
pub fn ref_type(of: &str) -> &str {
    let of = held_type(of);
    let of = js_regex!(r"\[.*$").exec(of, 0).map_or(of, |arguments| &of[..arguments.start()]);
    trim(of.rsplit('.').next().unwrap_or(of))
}

/// A type without the pointers, lists and dots before it, and the values of a map in place of the map.
///
// port: src/extractors/plugins/go/entities.ts#GoEntityExtractor.stripContainers@9ac46ca0fdef
fn held_type(of: &str) -> &str {
    let mut of = trim(of);
    loop {
        let before = of;
        for holder in [js_regex!(r"^\*"), js_regex!(r"^\[\s*\d*\s*\]"), js_regex!(r"^\.\.\.")] {
            of = holder.exec(of, 0).map_or(of, |holder| &of[holder.end()..]);
        }
        of = trim(of);
        if of == before {
            break;
        }
    }
    match js_regex!(r"^map\[[^\]]*\]\s*([\s\S]+)$").first_group(of) {
        Some(values) => {
            let values = trim(values);
            trim(values.strip_prefix('*').unwrap_or(values))
        }
        None => of,
    }
}

/// A text without its line ends, which stand for a space there.
pub fn on_one_line(text: &str) -> Cow<'_, str> {
    if text.contains('\n') {
        text.replace('\n', " ").into()
    } else {
        text.into()
    }
}
