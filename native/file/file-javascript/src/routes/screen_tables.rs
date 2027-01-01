//! A router that is written by hand: a table of `{ path: "/home", screen: "Home" }`, and a layout that shows each screen by that
//! key, `<HomeScreen v-show="screen === 'Home'" />`. Neither file alone says which page a path opens.

use file_tree::Node;
use js_regex::{dynamic, js_regex};
use model::Writer;

use crate::index::Index;
use crate::records::{Import, Json, RouteFact, Text};
use crate::routes::objects::{declared_at_top, key_of_text, pairs, untyped};
use crate::shared::node_helpers::literal_string;
use crate::syntax::{fields, kinds, Steps};

struct Entry<'t> {
    path: Text<'t>,
    screen: Text<'t>,
    line: u32,
    name: Option<Text<'t>>,
}

/// The tables at the top of a module, one for each key by which two entries or more name a screen.
///
// port: src/extractors/plugins/javascript/routes/screen-tables.ts#collectScreenTables@3783b64c1ab7
// port: src/extractors/plugins/javascript/routes/screen-tables.ts#stringValue@f15c67cce0f6
// port: src/extractors/plugins/javascript/routes/screen-tables.ts#SCREEN_TABLE_FACT@d2ed3cb64fa8
pub fn collect_screen_tables<'t>(index: &Index<'t>, facts: &mut Vec<RouteFact<'t>>) {
    if !js_regex!(r"\b(?:screen|view|page)\s*:").test(index.text) || !js_regex!(r"\bpath\s*:").test(index.text) {
        return;
    }
    for declared in declared_at_top(index) {
        let table = declared.declarator.child(fields().value).and_then(untyped).filter(|value| value.is(kinds().array));
        // The tables by their keys, in the order in which the keys come.
        let mut tables: Vec<(&str, Vec<Entry>)> = Vec::new();
        for object in table.into_iter().flat_map(Node::named_children).filter(|child| child.is(kinds().object)) {
            for (key, entry) in entries_of(index, object) {
                match tables.iter_mut().find(|(known, _)| *known == key) {
                    Some((_, entries)) => entries.push(entry),
                    None => tables.push((key, vec![entry])),
                }
            }
        }
        for (key, entries) in tables.into_iter().filter(|(_, entries)| entries.len() >= 2) {
            let data = Writer::text_of(|out| {
                out.object(|out| {
                    out.key("key").text(key);
                    out.key("items").list(entries, write_entry);
                });
            });
            facts.push(RouteFact { kind: "screen-table", line: index.line(declared.declarator), owner: None, data: Json(data) });
        }
    }
}

fn write_entry(out: &mut Writer, entry: Entry) {
    out.object(|out| {
        out.key("path").text(&entry.path);
        out.key("value").text(&entry.screen);
        out.key("line").whole(entry.line.into());
        if let Some(name) = &entry.name {
            out.key("name").text(name);
        }
    });
}

/// The screens that an object names, each with its key. A route that has a component of its own is none of a table.
///
// port: src/extractors/plugins/javascript/routes/screen-tables.ts#SCREEN_KEYS@95c01146e324
fn entries_of<'t>(index: &Index<'t>, object: Node<'t>) -> Vec<(&'t str, Entry<'t>)> {
    let (mut path, mut name, mut screens) = (None, None, Vec::new());
    for pair in pairs(object) {
        let (Some(key), Some(value)) = (pair.text_of(fields().key).map(key_of_text), pair.child(fields().value)) else { continue };
        let string = || literal_string(index, Some(value), false, false);
        match key {
            "path" => path = string(),
            "name" => name = string(),
            "component" | "element" => return Vec::new(),
            "screen" | "view" | "page" => screens.extend(string().filter(|screen| !screen.is_empty()).map(|screen| (key, screen))),
            _ => {}
        }
    }
    let Some(path) = path.filter(|path| path.starts_with('/')) else { return Vec::new() };
    let name = name.filter(|name| !name.is_empty());
    let entry = |screen| Entry { path: path.clone(), screen, line: index.line(object), name: name.clone() };
    screens.into_iter().map(|(key, screen)| (key, entry(screen))).collect()
}

/// The components that a template shows when a variable holds a key: a row for each element whose own condition is exactly
/// that comparison.
///
// port: src/extractors/plugins/javascript/routes/screen-tables.ts#screenSwitchFacts@60b747f000eb
// port: src/extractors/plugins/javascript/routes/screen-tables.ts#SCREEN_SWITCH_FACT@705d2d4d7ad9
// port: src/extractors/plugins/javascript/routes/screen-tables.ts#SWITCH_ATTR@22186f77917f
pub fn screen_switch_facts<'t>(template: &'t str, offset_line: u32, imports: &[Import<'t>], source: &str) -> Vec<RouteFact<'t>> {
    let mut facts = Vec::new();
    if !template.contains("==") {
        return facts;
    }
    for (row, line) in template.split('\n').enumerate() {
        for element in js_regex!(r"<([A-Z][\w]*|[a-z][\w]*(?:-[\w]+)+)\b([^<>]*)>", "g").match_all(line) {
            let (name, attributes) = (element.get(1).unwrap_or_default(), element.get(2).unwrap_or_default());
            let condition = js_regex!(r#"\bv-(?:if|show|else-if)\s*=\s*"\s*([A-Za-z_$][\w$]*)\s*===?\s*'([^'"]+)'\s*""#).exec(attributes, 0);
            let Some(condition) = condition else { continue };
            let tag = if name.contains('-') { in_capitals(name) } else { name.into() };
            let source_of_tag = imports.iter().find(|import| import.specifiers.contains(&tag)).map(|import| &import.source);
            let has_source = source_of_tag.is_some_and(|source| !source.is_empty());
            let bound = if has_source { None } else { lazy_bind_line(&tag, source) };
            let data = Writer::text_of(|out| {
                out.object(|out| {
                    out.key("key").text(condition.get(1).unwrap_or_default());
                    out.key("value").text(condition.get(2).unwrap_or_default());
                    out.key("tag").text(&tag);
                    out.key("importSource").text_or_null(source_of_tag.map(|source| &**source));
                    if let Some(line) = bound {
                        out.key("bindLine").whole(line);
                    }
                });
            });
            facts.push(RouteFact { kind: "screen-switch", line: offset_line + row as u32, owner: None, data: Json(data) });
        }
    }
    facts
}

/// `home-screen` as `HomeScreen`.
fn in_capitals(name: &str) -> Text<'_> {
    js_regex!(r"(^|-)([a-z])", "g").replace_with(name, |letter| letter.get(2).unwrap_or_default().to_ascii_uppercase()).into()
}

/// The line that binds a name to a module that is loaded there: `const HomeScreen = defineAsyncComponent(() => import(…))`.
///
// port: src/extractors/plugins/javascript/routes/screen-tables.ts#lazyBindLine@738928cc7f4c
fn lazy_bind_line(tag: &str, source: &str) -> Option<i64> {
    let bound = dynamic(&[r"\b(?:const|let|var)\s+", tag, r"\s*=([^;]{0,200})"].concat(), "").ok()?.exec(source, 0)?;
    if !js_regex!(r"\bimport\s*\(").test(bound.get(1)?) {
        return None;
    }
    Some(source[..bound.start()].matches('\n').count() as i64 + 1)
}
