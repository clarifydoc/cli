//! The types that a schema declares.

use std::borrow::Cow;

use file_core::{split_list, Line, Pattern, Source, Texts};
use js_regex::js_regex;
use model::{trim, trim_start};

use crate::directives::Directives;
use crate::text::without_comment_lines;

/// The types that every schema has.
// port: src/extractors/plugins/shared/graphql-sdl.ts#BUILTIN_SCALARS@bf0a1f9da1df
pub const BUILTIN: [&str; 5] = ["ID", "String", "Int", "Float", "Boolean"];

/// The types whose fields a client asks for.
// port: src/extractors/plugins/shared/graphql-sdl.ts#ROOT_TYPES@bc192f867184
const ROOTS: [&str; 3] = ["Query", "Mutation", "Subscription"];

pub struct SchemaType {
    /// The word that declares it: `type`, `interface`, `input`, `enum`, `scalar`, `union`.
    pub kind: String,
    pub name: String,
    pub fields: Vec<Field>,
    pub directives: Directives,
    /// From 1.
    pub line: u32,
}

impl SchemaType {
    pub fn is_root(&self) -> bool {
        ROOTS.contains(&&*self.name)
    }

    // port: src/extractors/plugins/shared/graphql-sdl.ts#isEntityType@4003a15c627a
    pub fn is_entity(&self) -> bool {
        matches!(&*self.kind, "type" | "interface" | "input") && !self.is_root()
    }
}

pub struct Field {
    pub name: String,
    /// Its type as it is written: `[Player!]!`.
    pub kind: String,
    /// The name and the type of each argument.
    pub arguments: Vec<(String, String)>,
    pub directives: Directives,
    pub line: u32,
}

impl Field {
    /// The type that its own is made of: `Player`.
    // port: src/extractors/plugins/shared/graphql-sdl.ts#parseFieldType@3a65afd114a0
    // port: src/extractors/plugins/shared/graphql-sdl.ts#NAMED_TYPE_RE@0fb89ec1f6ea
    pub fn named(&self) -> &str {
        js_regex!(r"([A-Za-z_]\w*)").first_group(&*self.kind).unwrap_or_default()
    }
}

/// The types of a text that is already without its descriptions. A type without a `{` in the line that declares it has no
/// fields, and the values of an `enum` are none.
// port: src/extractors/plugins/shared/graphql-sdl.ts#parseSchema@f5de59e04416
pub fn types(text: &str) -> Vec<SchemaType> {
    const HEADER: Pattern =
        Pattern { starts: b"etisu", pattern: || js_regex!(r"^\s*(?:extend\s+)?(type|interface|input|enum|scalar|union)\s+([A-Za-z_]\w*)(.*)$") };
    let text = without_comment_lines(text);
    let texts = Texts::of(&Source::new(&text));
    let lines = texts.lines();
    let mut types: Vec<SchemaType> = Vec::new();
    // The braces that are open in the type that was declared last.
    let mut depth = 0;
    let mut row = 0;
    while let Some(line) = lines.get(row) {
        row += 1;
        let number = row as u32;
        if depth <= 0 {
            let Some(found) = HEADER.read(line) else { continue };
            let group = |n| found.get(n).unwrap_or_default();
            types.push(SchemaType { kind: group(1).into(), name: group(2).into(), fields: Vec::new(), directives: Directives::of(group(3)), line: number });
            depth = if matches!(group(1), "scalar" | "union") { 0 } else { open_braces(line.text) };
            continue;
        }
        let whole = with_arguments(line, &lines, &mut row);
        depth += open_braces(&whole);
        if let Some(of) = types.last_mut().filter(|of| of.kind != "enum") {
            of.fields.extend(field(&whole, number));
        }
    }
    types
}

/// How many more braces a line opens than it closes.
fn open_braces(line: &str) -> i32 {
    line.bytes().map(|byte| i32::from(byte == b'{') - i32::from(byte == b'}')).sum()
}

/// A line whose list of arguments goes on below, with the lines up to the end of it, so that none of those is read as a
/// field.
fn with_arguments<'t>(line: &Line<'t>, lines: &[Line<'t>], row: &mut usize) -> Cow<'t, str> {
    if !line.text.contains('(') || line.text.contains(')') {
        return line.text.into();
    }
    let mut whole = line.text.to_string();
    for next in &lines[*row..] {
        *row += 1;
        whole.push(' ');
        whole.push_str(trim(next.text));
        if next.text.contains(')') {
            break;
        }
    }
    whole.into()
}

/// `player(id: ID!): Player @auth`.
fn field(line: &str, number: u32) -> Option<Field> {
    if !trim_start(line).starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') {
        return None;
    }
    let found = js_regex!(r"^\s*([A-Za-z_]\w*)\s*(?:\(([^)]*)\))?\s*:\s*([\[\]A-Za-z_!\s]+?)\s*(@.*|=.*)?$").exec(line, 0)?;
    let group = |n| found.get(n).unwrap_or_default();
    let field =
        Field { name: group(1).into(), kind: trim(group(3)).into(), arguments: arguments(group(2)), directives: Directives::of(group(4)), line: number };
    // Brackets alone name no type.
    (!field.named().is_empty()).then_some(field)
}

/// `id: ID!, of: Filter = {}`: the name and the type of each.
// port: src/extractors/plugins/shared/graphql-sdl.ts#parseArgs@5f0c31317c37
fn arguments(text: &str) -> Vec<(String, String)> {
    let argument = |text: &str| {
        let found = js_regex!(r"^\s*([A-Za-z_]\w*)\s*:\s*([^=@]+)").exec(text, 0)?;
        Some((found.get(1)?.into(), trim(found.get(2)?).into()))
    };
    split_list(text).into_iter().filter_map(argument).collect()
}
