//! The fields of a model that stand for other models, by what their tags say.

use file_program::{Relation, Said};
use js_regex::js_regex;
use lookup::LookupSet;
use model::trim;

use super::fields::Member;

/// Of GORM: `gorm:"many2many:squads"`, `gorm:"foreignKey:ClubID"`. The key of a model that another one belongs to is the
/// column of its name or of its type, when no tag names one.
///
// port: src/extractors/plugins/go/entities.ts#GoEntityExtractor.gormRelations@e298a7cda3a2
pub fn of_gorm<'t>(from: &'t str, members: &[Member<'t>], structs: &LookupSet<&str>) -> Vec<Relation<'t>> {
    let named = |name: &str| members.iter().rev().find(|member| member.name == Some(name));
    let is_nullable = |member: &Member| member.of.starts_with('*') || js_regex!(r"\bnullable\b", "i").test(member.tags.gorm.unwrap_or_default());
    let key_of = |stem: &str| members.iter().filter_map(|member| member.name).find(|name| name.strip_suffix("ID") == Some(stem));
    let mut all = Vec::new();
    for (name, member) in fields(members) {
        let tag = member.tags.gorm.unwrap_or_default();
        let relation = Relation { from_entity: from.into(), from_field: name.into(), to_entity: member.refers_to.into(), orm: "gorm", ..Relation::default() };
        if !structs.contains(member.refers_to) {
            // The other side is known by a name that several types can stand for.
            if let Some(to) = js_regex!(r"polymorphic\s*:\s*([A-Za-z_]\w*)", "i").first_group(tag) {
                all.push(Relation { to_entity: to.into(), cardinality: "many-to-one", confidence: "AMBIGUOUS", ..relation });
            }
            continue;
        }
        let table = js_regex!(r"many2many\s*:\s*([A-Za-z_]\w*)", "i").first_group(tag);
        if table.is_some() || js_regex!(r"many2many\b").test(tag) {
            all.push(Relation { cardinality: "many-to-many", join_table: Said::of(table), confidence: "EXTRACTED", ..relation });
            continue;
        }
        let key = key_in(tag, "foreignKey");
        let is_said = key.is_some() || key_in(tag, "references").is_some();
        let relation = Relation { confidence: if is_said { "EXTRACTED" } else { "INFERRED" }, ..relation };
        all.push(if member.is_list() {
            Relation { cardinality: "one-to-many", foreign_key: Said::of(key), ..relation }
        } else {
            let key = key.or_else(|| key_of(name)).or_else(|| key_of(member.refers_to));
            let is_optional = is_nullable(member) || key.and_then(named).is_some_and(is_nullable);
            Relation { cardinality: "many-to-one", foreign_key: Said::of(key), optional: Some(is_optional), ..relation }
        });
    }
    all
}

/// Of Beego: `orm:"rel(fk);column(club)"`, `orm:"reverse(many)"`. The models of xorm are read the same way.
///
// port: src/extractors/plugins/go/entities.ts#GoEntityExtractor.beegoRelations@00d45040b1b7
pub fn of_beego<'t>(from: &'t str, members: &[Member<'t>], structs: &LookupSet<&str>) -> Vec<Relation<'t>> {
    let mut all = Vec::new();
    for (name, member) in fields(members).filter(|(_, member)| structs.contains(member.refers_to)) {
        let tag = member.tags.orm.unwrap_or_default();
        let owns = arguments(tag, "rel");
        let belongs = arguments(tag, "reverse");
        let has = |all: &[String], name: &str| all.iter().any(|of| of == name);
        let (cardinality, is_said) = if has(&owns, "fk") {
            ("many-to-one", true)
        } else if has(&owns, "one") {
            ("one-to-one", true)
        } else if has(&owns, "m2m") {
            ("many-to-many", true)
        } else if has(&belongs, "many") {
            ("one-to-many", true)
        } else if has(&belongs, "one") {
            ("one-to-one", true)
        } else if member.is_list() {
            ("one-to-many", false)
        } else {
            continue;
        };
        // The side that is belonged to does not say the key.
        let is_reverse = !belongs.is_empty();
        let key = key_in(tag, "column").filter(|_| !is_reverse);
        all.push(Relation {
            from_entity: from.into(),
            from_field: name.into(),
            to_entity: member.refers_to.into(),
            cardinality,
            foreign_key: Said::of(key),
            orm: "beego-orm",
            confidence: match (is_said, is_reverse) {
                (true, true) => "AMBIGUOUS",
                (true, false) => "EXTRACTED",
                (false, _) => "INFERRED",
            },
            order: vec![("confidence", "optional")],
            ..Relation::default()
        });
    }
    all
}

/// The word that a tag gives a key: `foreignKey:ClubID`.
///
// port: src/extractors/plugins/go/entities.ts#GoEntityExtractor.gormTagKey@32b1069ca624
// port: src/extractors/plugins/go/entities.ts#GoEntityExtractor.beegoTagValue@44961eddec9d
fn key_in<'t>(tag: &'t str, key: &str) -> Option<&'t str> {
    js_regex::dynamic(&format!(r"\b{key}\s*:\s*([A-Za-z_]\w*)"), "i").expect("a key is a pattern").first_group(tag)
}

/// The fields that have a name and are no functions.
fn fields<'m, 't>(members: &'m [Member<'t>]) -> impl Iterator<Item = (&'t str, &'m Member<'t>)> {
    members.iter().filter(|member| !member.is_function()).filter_map(|member| Some((member.name?, member)))
}

// port: src/extractors/plugins/go/entities.ts#GoEntityExtractor.beegoCallArgs@02846eacd6aa
fn arguments(tag: &str, name: &str) -> Vec<String> {
    let call = js_regex::dynamic(&format!(r"\b{name}\s*\(([^)]*)\)"), "i").expect("a name is a pattern");
    let all = call.first_group(tag).unwrap_or_default().split(',');
    all.map(|argument| trim(argument).to_lowercase()).filter(|argument| !argument.is_empty()).collect()
}
