//! Statements in SQL that a call or a tag of a template sends.

use file_core::queries::{joined_tables, table_from, verb_access};
use file_tree::Node;
use js_regex::{js_regex, JsRegex};
use model::{trim, without_space};

use super::{push, row};
use crate::index::{Index, Names};
use crate::node_utils::is_name;
use crate::node_utils::last_of;
use crate::records::{DataSource, Text};
use crate::shared::node_helpers::strip_quotes;
use crate::syntax::{fields, kinds, Steps};

mod types {
    file_tree::kinds! {
        crate::family();
        kinds: instantiation_expression;
        fields: ;
    }
}

/// A statement, and the table that it is about.
pub struct Statement<'t> {
    table: String,
    access: Option<&'static str>,
    text: Text<'t>,
}

/// The names that are a tag of a template with a statement in it: those of a package that has one, and what a call of one makes.
///
// port: src/extractors/plugins/javascript/data-sources.ts#sqlTagNames@2f80acc4de3d
pub fn tag_names<'t>(index: &Index<'t>) -> Names<'t> {
    let mut names = Names::new();
    let mut bind = |list: &str, separator: &JsRegex| {
        for part in js_regex!(r"[{}]|\*\s+as\s+", "g").replace(list, ",").split(',') {
            let name = separator.split(trim(part), None).pop().flatten().map(trim).unwrap_or_default();
            if name != "type" && is_name(name) {
                names.insert(name.to_owned().into());
            }
        }
    };
    let imports = js_regex!(r#"\bimport\s+([^'";]*?)\s+from\s+['"]([^'"]+)['"]"#, "g");
    let requires = js_regex!(r#"(?:const|let|var)\s+(\{[^}]*\}|[A-Za-z_$][\w$]*)\s*=\s*require\(\s*['"]([^'"]+)['"]"#, "g");
    for (loads, separator) in [(imports, js_regex!(r"\s+as\s+")), (requires, js_regex!(r":"))] {
        for load in loads.match_all(index.text).filter(|load| load.get(2).is_some_and(has_tag)) {
            bind(load.get(1).unwrap_or_default(), separator);
        }
    }
    if !names.is_empty() {
        let made = js_regex!(r"\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=\s*(?:await\s+)?([A-Za-z_$][\w$]*)\s*\(", "g");
        for made in made.match_all(index.text) {
            if made.get(2).is_some_and(|maker| names.contains(maker)) {
                names.insert(made.get(1).unwrap_or_default().into());
            }
        }
    }
    names
}

// port: src/extractors/plugins/javascript/data-sources.ts#SQL_TAG_PACKAGES@f69a8e6ba508
fn has_tag(package: &str) -> bool {
    matches!(package, "postgres" | "@vercel/postgres" | "@neondatabase/serverless" | "slonik" | "drizzle-orm" | "kysely")
}

/// The tag and the template of a statement. A tag with a type argument is read as two comparisons.
///
// port: src/extractors/plugins/javascript/data-sources.ts#taggedSqlTemplate@1cea2d089d5f
pub fn tagged<'t>(index: &Index<'t>, node: Node<'t>) -> Option<(Node<'t>, Node<'t>)> {
    let (k, f) = (kinds(), fields());
    let (tag, template) = if node.is(k.call_expression) {
        let template = node.child_of(f.arguments, k.template_string)?;
        (node.child(f.function), template)
    } else if node.is(k.binary_expression) {
        let template = node.child_of(f.right, k.template_string).filter(|_| node.text_of(f.operator) == Some(">"))?;
        let left = node.child_of(f.left, k.binary_expression).filter(|left| left.text_of(f.operator) == Some("<"))?;
        left.child(f.right).filter(|argument| argument.is_one_of(&[k.identifier, k.member_expression]))?;
        (left.child(f.left), template)
    } else {
        return None;
    };
    let tag = tag_of(tag?)?;
    is_tag(index, tag).then_some((tag, template))
}

/// The name or the member that a tag is, under its type arguments and the call that sets it up.
///
// port: src/extractors/plugins/javascript/data-sources.ts#templateTag@40373ecc6246
fn tag_of(node: Node<'_>) -> Option<Node<'_>> {
    const DEEPEST: usize = 6;
    let (k, f) = (kinds(), fields());
    let mut tag = node;
    for _ in 0..DEEPEST {
        tag = if tag.is_one_of(&[k.non_null_expression, k.parenthesized_expression, types::kinds().instantiation_expression]) {
            tag.named_child(0)?
        } else if tag.is(k.await_expression) {
            tag.named_children().last()?
        } else if tag.is(k.call_expression) {
            tag.child(f.function)?
        } else {
            break;
        };
    }
    tag.is_one_of(&[k.identifier, k.member_expression]).then_some(tag)
}

// port: src/extractors/plugins/javascript/data-sources.ts#isSqlTag@1f890f92c972
// port: src/extractors/plugins/javascript/data-sources.ts#SQL_TAG_LEAVES@8fb6056d4264
// port: src/extractors/plugins/javascript/data-sources.ts#SQL_TAG_MEMBERS@27abd89e6cc2
fn is_tag(index: &Index, tag: Node) -> bool {
    let tag = without_space(tag.text());
    let parts: Vec<&str> = tag.split('.').collect();
    let is_named = |root: &str| index.sql_tags().contains(root);
    match parts[..] {
        [.., "sql" | "SQL" | "$queryRaw" | "$executeRaw"] => true,
        [name] => is_named(name),
        [root, "unsafe" | "type" | "typeAlias"] => root == "sql" || is_named(root),
        _ => false,
    }
}

/// The statement that a string or a template is. A hole of the template is a value.
///
// port: src/extractors/plugins/javascript/data-sources.ts#rawSqlAccess@75fd15ae1e7e
// port: src/extractors/plugins/javascript/data-sources.ts#SQL_OPENER@9e15efa72399
pub fn statement<'t>(node: Option<Node<'t>>) -> Option<Statement<'t>> {
    let k = kinds();
    let node = node.filter(|node| node.is_one_of(&[k.string, k.template_string]))?;
    let text: Text = if node.is(k.template_string) && node.text().contains("${") {
        strip_quotes(&js_regex!(r"\$\{[^}]*\}", "g").replace(node.text(), "?")).to_owned().into()
    } else {
        strip_quotes(node.text()).into()
    };
    if !js_regex!(r"^\s*\(?\s*(?:SELECT|INSERT|UPDATE|DELETE|WITH|REPLACE|MERGE|TRUNCATE)\b", "i").test(&*text) {
        return None;
    }
    let (verb, table) = table_from(&text)?;
    let table = last_of(&table).to_owned();
    Some(Statement { table, access: verb_access(&verb), text })
}

/// A row for the table that a statement is about, and one for each other table in it.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.rawSqlRows@181791989c29
pub fn rows<'t>(index: &Index<'t>, statement: Statement<'t>, callee: &str, node: Node<'t>, sources: &mut Vec<DataSource<'t>>) {
    let name = without_space(callee).into_owned();
    let line = index.line(node);
    let others = joined_tables(&statement.text, &statement.table);
    let own = row("database", name.clone(), Some(statement.table.clone().into()), line);
    push(sources, DataSource { entity: Some(statement.table.into()), access: statement.access, order: vec![("entity", "target")], ..own });
    sources.extend(others.into_iter().map(|(access, table)| DataSource {
        access,
        entity: Some(table.clone().into()),
        joined: true,
        order: vec![("access", "target"), ("entity", "target"), ("joined", "target"), ("calls", "target")],
        ..row("database", name.clone(), Some(table.into()), line)
    }));
}
