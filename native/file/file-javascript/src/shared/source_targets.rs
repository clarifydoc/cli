//! The module that a place of data belongs to, and what it reads there.

use js_regex::js_regex;

use crate::records::{DataSource, Import, Text};
use crate::variable_aliases::{VariableAlias, VariableAliases};

/// Says of each place what module it goes to, by the name that it is called on, and which table or model it means.
///
// port: src/core/import-index.ts#enrichFileDataSources@32680f477b65
pub fn enrich_file_data_sources<'t>(sources: &mut [DataSource<'t>], imports: &[Import<'t>], aliases: &VariableAliases<'t>) {
    for source in sources.iter_mut() {
        // What a request or a queue is asked for is an address, and no module.
        let is_known = source.target.as_ref().is_some_and(|target| !target.is_empty());
        if !is_known && !matches!(source.kind, "api-call" | "queue-publish" | "queue-consume") {
            state_target(source, imports, aliases);
        }
    }
    for source in sources.iter_mut() {
        if source.kind != "database" || source.entity.as_ref().is_some_and(|entity| !entity.is_empty()) || source.receiver_is_instance {
            continue;
        }
        let of_target = || source.target.as_deref().and_then(entity_from_generic);
        let entity = entity_segment(&source.name).or_else(of_target).or_else(|| entity_from_generic(&source.name));
        if let Some(entity) = entity {
            source.entity = Some(entity.to_string().into());
        }
    }
}

fn state_target<'t>(source: &mut DataSource<'t>, imports: &[Import<'t>], aliases: &VariableAliases<'t>) {
    if let Some(root) = root_identifier(&source.name) {
        if let Some(module) = source_at(imports, root, source.line).filter(|module| !module.is_empty()) {
            source.target = Some(module.clone());
            return;
        }
        let alias = match aliases.get(root) {
            Some(VariableAlias::Of(module) | VariableAlias::Made { source: module, .. }) => Some(module),
            None => None,
        };
        if let Some(module) = alias.filter(|module| !module.is_empty()) {
            source.target = Some(module.clone());
            source.target_confidence = Some("INFERRED");
            return;
        }
    }
    if source.kind == "database" {
        let mut opened = imports.iter().filter(|import| import.specifiers.is_empty()).map(|import| &import.source);
        if let Some(module) = opened.find(|module| is_of_database(module)) {
            source.target = Some(module.clone());
        }
    }
}

/// The module of the import that binds a name at a line: of those of functions the one of the innermost, then the first of
/// the file.
///
// port: src/core/import-scope.ts#scopedSourceAt@ef8b5a428594
fn source_at<'i, 't>(imports: &'i [Import<'t>], name: &str, line: u32) -> Option<&'i Text<'t>> {
    let binders = || imports.iter().filter(|import| import.specifiers.iter().any(|specifier| specifier == name));
    let scoped = binders().rev().filter_map(|import| import.scope.as_ref().map(|lines| (import, lines)));
    let held = scoped.filter(|(_, lines)| lines.line <= line && line <= lines.end_line);
    let innermost = held.min_by_key(|(_, lines)| lines.end_line - lines.line).map(|(import, _)| import);
    innermost.or_else(|| binders().find(|import| import.scope.is_none())).map(|import| &import.source)
}

/// The name that a chain of calls begins with.
///
// port: src/core/import-index.ts#rootIdentifier@76df4ca26193
fn root_identifier(name: &str) -> Option<&str> {
    name.split(['.', '(', '[', '<']).next().filter(|head| is_name(head))
}

fn is_name(text: &str) -> bool {
    js_regex!(r"^[A-Za-z_$][\w$]*$").test(text)
}

/// Whether a module that is loaded without a name for it is one of a database.
///
// port: src/core/import-index.ts#matchesDbNamespace@63651637f296
// port: src/core/import-index.ts#DB_NAMESPACE_MARKERS@e610ecb71a55
fn is_of_database(module: &str) -> bool {
    const MARKERS: [&str; 16] = [
        "entityframework",
        "prisma",
        "sequelize",
        "typeorm",
        "mongoose",
        "knex",
        "hibernate",
        "persistence",
        "jpa",
        "sqlalchemy",
        "mongo",
        "redis",
        "dapper",
        "repository",
        "dataaccess",
        "database",
    ];
    // A path that ends in a class (`com.example.league.Constants`) is none.
    if js_regex!(r"\.[A-Z][\w$]*(?:\.\*)?$").test(module) && js_regex!(r"[a-z]\.[a-z]").test(module) {
        return false;
    }
    let module = module.to_lowercase();
    MARKERS.iter().any(|marker| module.contains(marker))
}

/// The model or the table in a chain of calls: `club` of `prisma.club.findMany`, `Club` of `Club.findOne`.
///
// port: src/core/import-index.ts#entitySegment@a860851603f0
fn entity_segment(name: &str) -> Option<&str> {
    // A label (`ADO.NET: ExecuteScalar`) is no chain.
    if js_regex!(r"^[\w.]+:\s").test(name) {
        return None;
    }
    let chain = name.split(['(', '[', '<']).next()?;
    let parts: Vec<&str> = chain.split('.').map(model::trim).filter(|part| !part.is_empty()).collect();
    match parts[..] {
        [root, _] => Some(root).filter(|root| root.starts_with(|first: char| first.is_ascii_uppercase())),
        [.., entity, _] => Some(entity),
        _ => None,
    }
    .filter(|entity| is_entity_candidate(entity))
}

/// The type in the first `<…>`, where it is spelled as one.
///
// port: src/core/import-index.ts#entityFromGeneric@9178d7a1cd41
// port: src/core/import-index.ts#GENERIC_ARG_RE@a107c62b75e6
fn entity_from_generic(text: &str) -> Option<&str> {
    let argument = js_regex!(r"<\s*([A-Za-z_][\w.]*)\s*>").exec(text, 0)?.get(1)?;
    argument.rsplit('.').next().filter(|last| last.starts_with(|first: char| first.is_ascii_uppercase()) && is_identifier(last))
}

// port: src/core/import-index.ts#isIdentifier@8330a12a65d9
fn is_identifier(name: &str) -> bool {
    is_name(name) && !is_client(&name.to_lowercase())
}

/// The names of what gives access to the data, which is none of it.
///
// port: src/core/import-index.ts#NON_ENTITY_ROOTS@f3f616892d5e
#[rustfmt::skip]
fn is_client(name: &str) -> bool {
    matches!(
        name,
        "prisma" | "db" | "client" | "knex" | "ctx" | "context" | "dbcontext" | "_context" | "_db" | "session" | "em" | "entitymanager" | "repo"
            | "repository" | "conn" | "connection" | "pool" | "cursor" | "engine" | "datasource" | "ds" | "orm" | "sequelize" | "mongoose"
            | "models" | "qb" | "querybuilder" | "this" | "self" | "manager" | "store"
    )
}

/// A constant (`CLUB_TABLE`) and what begins with `_` is no model.
///
// port: src/core/import-index.ts#isEntityCandidate@8460bf6527b5
fn is_entity_candidate(name: &str) -> bool {
    is_identifier(name) && !(js_regex!(r"^[A-Z][A-Z0-9_]*$").test(name) && name.contains('_')) && !name.starts_with('_')
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::records::Lines;

    #[test]
    fn a_place_of_data_goes_to_the_module_of_its_first_name() {
        let import = |source: &'static str, names: &[&'static str], lines: Option<(u32, u32)>| Import {
            source: source.into(),
            specifiers: names.iter().map(|name| (*name).into()).collect(),
            scope: lines.map(|(line, end_line)| Lines { line, end_line }),
            ..Import::default()
        };
        let imports = [
            import("./clubs", &["clubs"], None),
            import("./cup", &["clubs"], Some((10, 20))),
            import("./match", &["clubs"], Some((12, 14))),
            import("com.league.persistence.Tables", &[], None),
            import("mongoose/register", &[], None),
        ];
        let mut aliases = VariableAliases::default();
        aliases.set("league", VariableAlias::Of("./league".into()));
        let target = |kind, name: &'static str, line| {
            let mut sources = [DataSource { kind, name: name.into(), line, ..DataSource::default() }];
            enrich_file_data_sources(&mut sources, &imports, &aliases);
            let [source] = sources;
            [source.target, source.target_confidence.map(Text::from), source.entity].into_iter().flatten().collect::<Vec<_>>().join(" ")
        };
        for (kind, name, line, told) in [
            ("database", "clubs.find", 1, "./clubs"),
            ("database", "clubs.find", 11, "./cup"),
            ("database", "clubs.player.find", 13, "./match player"),
            ("database", "league.find", 1, "./league INFERRED"),
            ("api-call", "clubs.find", 1, ""),
            ("database", "db.find", 1, "mongoose/register"),
            ("store", "db.find", 1, ""),
        ] {
            assert_eq!(target(kind, name, line), told, "{name} at {line}");
        }
    }

    #[test]
    fn a_chain_names_its_model() {
        for (name, entity) in [
            ("prisma.club.findMany", Some("club")),
            ("Club.findOne", Some("Club")),
            ("club.findOne", None),
            ("Session.get", None),
            ("SELECT", None),
            ("this.CLUB_TABLE.all", None),
            ("this._clubs.all", None),
            ("Settings: Club.get", None),
        ] {
            assert_eq!(entity_segment(name), entity, "{name}");
        }
        assert_eq!(entity_from_generic("league.Set< model.Club >()"), Some("Club"));
        assert_eq!((entity_from_generic("Task<bool>"), entity_from_generic("clubs")), (None, None));
    }
}
