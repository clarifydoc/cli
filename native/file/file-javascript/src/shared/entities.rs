//! The pieces of a table's declaration: the class that stands for it, its columns, and the lines that declare them.

use std::borrow::Cow;

use file_program::{matching_bracket, statements, without_comments, Statement};
use js_regex::js_regex;
use model::{split_top_level, trim, trim_start, Split};

use crate::records::{Class, Property, Text};

/// What begins a comment up to the end of its line.
const LINE_COMMENTS: [&str; 1] = ["//"];

/// What a declaration says of a table.
#[derive(Default)]
pub struct WrittenEntity<'t> {
    pub name: Text<'t>,
    pub orm: Text<'t>,
    pub properties: Vec<Property<'t>>,
    /// The other tables that it refers to.
    pub implements: Vec<Text<'t>>,
    pub extends: Option<Text<'t>>,
    pub line: u32,
    pub end_line: Option<u32>,
    /// The table in the database, where the code names one.
    pub table_name: Option<Text<'t>>,
}

/// A member of a class with the decorators in front of it.
pub struct DecoratedMember {
    pub decorators: Vec<String>,
    pub declaration: String,
}

/// The class of a table. A name in the database that differs in its case alone says nothing new.
///
// port: src/extractors/entities/base.ts#EntityExtractor.entity@f3bebeb5e80e
pub fn entity(written: WrittenEntity) -> Class {
    let WrittenEntity { name, orm, properties, implements, extends, line, end_line, table_name } = written;
    let table_name = table_name.filter(|table| !table.is_empty() && table.to_lowercase() != name.to_lowercase());
    Class {
        extends,
        implements,
        markers: vec!["entity".into(), orm],
        properties,
        is_exported: true,
        line,
        end_line: end_line.unwrap_or(line),
        order: if table_name.is_some() { vec![("tableName", "name")] } else { Vec::new() },
        table_name,
        name,
        ..Class::default()
    }
}

/// A column of a table.
///
// port: src/extractors/entities/base.ts#EntityExtractor.column@2ed491053ebd
pub fn column<'t>(name: Text<'t>, of: Option<Text<'t>>) -> Property<'t> {
    Property { name, of, visibility: Some("public"), ..Property::default() }
}

/// A line without its comments.
///
// port: src/extractors/entities/base.ts#EntityExtractor.stripLineComment@4679fbacc2c0
pub fn strip_line_comment(line: &str) -> Cow<'_, str> {
    without_comments(line, &LINE_COMMENTS)
}

/// The statements of some lines, without their comments.
///
// port: src/extractors/entities/base.ts#EntityExtractor.logicalLines@b3120cece1a6
pub fn logical_lines<'l>(lines: impl IntoIterator<Item = &'l str>) -> Vec<Statement<'l>> {
    statements(lines, &LINE_COMMENTS)
}

/// The members of a class, each with its decorators: those that are written on lines of their own, too.
///
// port: src/extractors/entities/base.ts#EntityExtractor.decoratedMembers@bd648e0f3044
pub fn decorated_members(body: &str) -> Vec<DecoratedMember> {
    let mut members = Vec::new();
    let mut waiting = Vec::new();
    for statement in logical_lines(body.split('\n')) {
        let (decorators, declaration) = leading_decorators(&statement.text);
        let has_decorators = !decorators.is_empty();
        waiting.extend(decorators.into_iter().map(str::to_string));
        let declaration = trim(declaration);
        if !(has_decorators && declaration.is_empty()) {
            members.push(DecoratedMember { decorators: std::mem::take(&mut waiting), declaration: declaration.to_string() });
        }
    }
    if !waiting.is_empty() {
        members.push(DecoratedMember { decorators: waiting, declaration: String::new() });
    }
    members
}

/// The decorators that a text begins with, and what is behind them.
///
// port: src/extractors/entities/base.ts#EntityExtractor.splitLeadingDecorators@67466525b97e
fn leading_decorators(text: &str) -> (Vec<&str>, &str) {
    let mut decorators = Vec::new();
    let mut rest = trim_start(text);
    while let Some(end) = end_of_decorator(rest) {
        decorators.push(&rest[..end]);
        rest = trim_start(&rest[end..]);
    }
    (decorators, rest)
}

/// Where the decorator ends that a text begins with: `@Column` or `@Column({ … })`.
fn end_of_decorator(text: &str) -> Option<usize> {
    let name = 1 + js_regex!(r"^[A-Za-z_$][\w$.]*").exec(text.strip_prefix('@')?, 0)?.end();
    let open = text.len() - trim_start(&text[name..]).len();
    if text[open..].starts_with('(') {
        match_bracket(text, open).map(|close| close + 1)
    } else {
        Some(name)
    }
}

/// Where the bracket at `open` is closed.
///
// port: src/extractors/entities/base.ts#EntityExtractor.matchBracket@d9a4913316f8
pub fn match_bracket(text: &str, open: usize) -> Option<usize> {
    matching_bracket(text, open)
}

/// The type that a list, a promise or what can be missing is of.
///
// port: src/extractors/entities/base.ts#EntityExtractor.coreType@68dc5e28b2e7
pub fn core_type<'t>(raw: Option<&str>) -> Option<Text<'t>> {
    raw.and_then(file_program::core_type).map(Text::from)
}

/// The text between the braces of a class.
///
// port: src/extractors/entities/base.ts#EntityExtractor.bodyInteriorOf@c87173b9a5d4
pub fn body_interior_of(lines: &[Cow<str>], class: &Class) -> String {
    let body = body_of(lines, class).join("\n");
    let Some(open) = body.find('{') else { return String::new() };
    let close = match_bracket(&body, open).unwrap_or(body.len());
    body[open + 1..close].to_string()
}

/// The lines of a class.
///
// port: src/extractors/entities/base.ts#EntityExtractor.bodyOf@c5bf1f8181ff
fn body_of<'l, 't>(lines: &'l [Cow<'t, str>], class: &Class) -> &'l [Cow<'t, str>] {
    let start = (class.line as usize).saturating_sub(1).min(lines.len());
    let end = if class.end_line >= class.line { class.end_line as usize } else { lines.len() };
    &lines[start..end.clamp(start, lines.len())]
}

/// The items of a list or of an object as written. Every quote hides what is in it.
///
// port: src/extractors/plugins/javascript/entities.ts#splitObjectMembers@c383250c35d2
// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.splitTopLevelArgs@fa0a4db55807
pub fn items(text: &str) -> Vec<&str> {
    split_top_level(text, Split { escapes: "\"'`", ..Split::default() })
}
