//! The name of an entity as its table, a path or a column says it.

use file_program::underscore;
use js_regex::js_regex;
use model::trim;

/// The entity of a table: `clubs` is `Club`, `press` is `Press`.
///
// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.entityName@e8f8184f8b24
pub fn entity_name(table: &str) -> String {
    let name = trim(table);
    let is_many = name.len() > 1 && name.ends_with(['s', 'S']) && !name[..name.len() - 1].ends_with(['s', 'S']);
    upper_first(&name[..name.len() - usize::from(is_many)])
}

/// `Club` is `Clubs`.
///
// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.plural@52fd4a35de16
pub fn plural(name: &str) -> String {
    let name = trim(name);
    if name.is_empty() || name.ends_with(['s', 'S']) {
        name.to_string()
    } else {
        [name, "s"].concat()
    }
}

fn segments(path: &str) -> Vec<&str> {
    path.split("::").map(trim).filter(|segment| !segment.is_empty()).collect()
}

/// The entity that a path names: `super::clubs::Entity` is `Club`.
///
// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.entityFromPath@a2b76791ee01
pub fn entity_of_path(path: &str) -> Option<String> {
    let segments = segments(path);
    let entity = segments.iter().position(|segment| matches!(*segment, "Entity" | "Model")).filter(|at| *at > 0);
    let named = segments.get(entity.unwrap_or(segments.len()).checked_sub(1)?)?;
    Some(if named.contains('_') { entity_name(named) } else { entity_name(&upper_first(named)) })
}

/// The last name of a path.
///
// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.lastSegment@b2870999b422
pub fn last_segment(path: &str) -> Option<&str> {
    segments(path).pop()
}

/// The column that a path names: `Column::ClubId` is `club_id`.
///
// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.columnPathToSnake@1e5924454520
pub fn column_of_path(path: &str) -> String {
    snake(trim(path).rsplit("::").next().unwrap_or_default())
}

// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.snake@498884960c0f
pub fn snake(name: &str) -> String {
    js_regex!(r"[\s-]+", "g").replace(&*underscore(name), "_")
}

/// The field of a key: `club_id` is `club`, and any other key is its own field.
///
// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.relationFieldFromFk@e717db626c08
pub fn field_of_key(key: &str) -> &str {
    let at = key.len().saturating_sub("_id".len());
    if key.get(at..).is_some_and(|end| end.eq_ignore_ascii_case("_id")) {
        &key[..at]
    } else {
        key
    }
}

// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.upperFirst@651568c08ed4
pub fn upper_first(text: &str) -> String {
    with_first(text, |first| first.to_uppercase().collect())
}

// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.lowerFirst@1e0cddc44f02
pub fn lower_first(text: &str) -> String {
    with_first(text, |first| first.to_lowercase().collect())
}

/// JavaScript takes half of a letter outside its 16 bits, which has no other case.
fn with_first(text: &str, turned: fn(char) -> String) -> String {
    let mut rest = text.chars();
    match rest.next() {
        Some(first) if first.len_utf16() == 1 => turned(first) + rest.as_str(),
        _ => text.to_string(),
    }
}
