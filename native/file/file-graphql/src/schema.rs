//! The types that a schema declares.

use file_core::Source;
use js_regex::js_regex;
use model::begins_name;

use crate::directives::Directives;
use crate::text::without_comments;
use crate::tokens::{tokens_of, Token};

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
    // port: src/extractors/plugins/shared/graphql-sdl.ts#NAMED_TYPE_RE@0fb89ec1f6ea
    pub fn named(&self) -> &str {
        js_regex!(r"([A-Za-z_]\w*)").first_group(&*self.kind).unwrap_or_default()
    }
}

/// The words that declare a type.
// port: src/extractors/plugins/shared/graphql-sdl.ts#TYPE_KINDS@05551a4861b3
const KINDS: [&str; 6] = ["type", "interface", "input", "enum", "scalar", "union"];

/// The types that a schema declares, read by its grammar and not by its lines: a type on one line, a brace on the line
/// below and arguments on lines of their own are all the same to it.
// port: src/extractors/plugins/shared/graphql-sdl.ts#parseSchema@9faa3ac64703
pub fn types(text: &str) -> Vec<SchemaType> {
    let text = Source::new(text).lines().join("\n");
    let text = without_comments(&text);
    Reader { text: &text, tokens: tokens_of(&text), next: 0 }.types()
}

struct Reader<'t> {
    text: &'t str,
    tokens: Vec<Token<'t>>,
    next: usize,
}

impl<'t> Reader<'t> {
    // port: src/extractors/plugins/shared/graphql-sdl.ts#SchemaReader.types@eca3ceee359a
    fn types(mut self) -> Vec<SchemaType> {
        let mut types = Vec::new();
        while self.next < self.tokens.len() {
            if self.starts_type() {
                types.push(self.type_declared());
            } else if self.is("{") || self.is("(") {
                // The selection of an operation, a `schema { … }`, the arguments of a directive.
                self.skip_brackets();
            } else {
                // `fragment type on Club` declares no type.
                self.next += if self.is("fragment") { 2 } else { 1 };
            }
        }
        types
    }

    /// The word so many places on; nothing behind the last one.
    fn word(&self, ahead: usize) -> &'t str {
        self.tokens.get(self.next + ahead).map_or("", |token| token.text)
    }

    // port: src/extractors/plugins/shared/graphql-sdl.ts#SchemaReader.is@a63eb9596204
    fn is(&self, text: &str) -> bool {
        self.word(0) == text
    }

    fn take(&mut self) -> Token<'t> {
        self.next += 1;
        self.tokens[self.next - 1]
    }

    /// `type Club`. A field or an argument named `type` has a `:` or a `(` behind it, a directive `@type` an `@` before it.
    // port: src/extractors/plugins/shared/graphql-sdl.ts#SchemaReader.startsType@1b13371c059c
    fn starts_type(&self) -> bool {
        let is_directive = self.next > 0 && self.tokens[self.next - 1].text == "@";
        KINDS.contains(&self.word(0)) && self.word(1).starts_with(begins_name) && !is_directive
    }

    /// Whether a definition begins here, of a type or of something else.
    // port: src/extractors/plugins/shared/graphql-sdl.ts#SchemaReader.startsDefinition@4e4fcb6df47e
    // port: src/extractors/plugins/shared/graphql-sdl.ts#OTHER_DEFINITIONS@99d8515010e9
    fn starts_definition(&self) -> bool {
        match self.word(0) {
            "schema" => matches!(self.word(1), "{" | "@"),
            "directive" => self.word(1) == "@",
            "extend" | "fragment" | "query" | "mutation" | "subscription" => self.word(1).starts_with(begins_name),
            _ => self.starts_type(),
        }
    }

    // port: src/extractors/plugins/shared/graphql-sdl.ts#SchemaReader.type@c2e10dcf69c5
    fn type_declared(&mut self) -> SchemaType {
        let (kind, name) = (self.take(), self.take());
        // `implements Named & Dated`.
        if self.is("implements") {
            while (self.word(0).starts_with(begins_name) || self.is("&")) && !self.starts_definition() {
                self.next += 1;
            }
        }
        let directives = self.directives();
        let mut of = SchemaType { kind: kind.text.into(), name: name.text.into(), fields: Vec::new(), directives, line: kind.line };
        if matches!(kind.text, "scalar" | "union") || !self.is("{") {
            return of;
        }
        if kind.text == "enum" {
            self.skip_brackets();
            return of;
        }
        self.next += 1;
        while self.next < self.tokens.len() && !self.is("}") {
            // A body that nothing closes ends where the next type begins.
            if self.starts_type() {
                return of;
            }
            if self.is("{") {
                self.skip_brackets();
            } else {
                of.fields.extend(self.field());
            }
        }
        self.next += 1;
        of
    }

    /// `player(id: ID!): Player @auth`; nothing, and one word on, where none stands.
    // port: src/extractors/plugins/shared/graphql-sdl.ts#SchemaReader.field@98933793f51c
    fn field(&mut self) -> Option<Field> {
        let name = self.take();
        if !name.text.starts_with(begins_name) {
            return None;
        }
        let arguments = if self.is("(") { self.arguments() } else { Vec::new() };
        let kind = self.type_text()?;
        self.skip_default();
        Some(Field { name: name.text.into(), kind, arguments, directives: self.directives(), line: name.line })
    }

    /// `(id: ID!, of: Filter = {})`: the name and the type of each.
    // port: src/extractors/plugins/shared/graphql-sdl.ts#SchemaReader.args@d47e3d074c26
    fn arguments(&mut self) -> Vec<(String, String)> {
        let mut arguments = Vec::new();
        self.next += 1;
        while self.next < self.tokens.len() && !self.is(")") && !self.is("}") {
            let name = self.take().text;
            if !name.starts_with(begins_name) {
                continue;
            }
            let Some(kind) = self.type_text() else { continue };
            arguments.push((name.into(), kind));
            self.skip_default();
            self.directives();
        }
        if self.is(")") {
            self.next += 1;
        }
        arguments
    }

    /// `: [Player!]!`; nothing, and no word read but the `:`, where no type stands.
    // port: src/extractors/plugins/shared/graphql-sdl.ts#SchemaReader.typeText@6d8760155013
    fn type_text(&mut self) -> Option<String> {
        if !self.is(":") {
            return None;
        }
        self.next += 1;
        let mut count = 0;
        while self.word(count) == "[" {
            count += 1;
        }
        if !self.word(count).starts_with(begins_name) {
            return None;
        }
        count += 1;
        // `club: player: Player`: the type of `club` is missing, and `player` is a field.
        if matches!(self.word(count), ":" | "(") {
            return None;
        }
        while matches!(self.word(count), "!" | "]") {
            count += 1;
        }
        let text = self.tokens[self.next..self.next + count].iter().map(|token| token.text).collect();
        self.next += count;
        Some(text)
    }

    /// `= {}`, `= [LEFT]`, `= 9`.
    // port: src/extractors/plugins/shared/graphql-sdl.ts#SchemaReader.skipDefault@e961ec8c1a21
    fn skip_default(&mut self) {
        if !self.is("=") {
            return;
        }
        self.next += 1;
        if self.is("{") || self.is("[") {
            self.skip_brackets();
        } else if !self.is(")") && !self.is("}") {
            self.next += 1;
        }
    }

    /// The directives that stand here, with one space for each run of white space.
    // port: src/extractors/plugins/shared/graphql-sdl.ts#SchemaReader.directives@5f82d7cd05dd
    fn directives(&mut self) -> Directives {
        let mut directives = Directives::default();
        while self.is("@") && self.word(1).starts_with(begins_name) {
            let name = self.word(1);
            let mut text = format!("@{name}");
            self.next += 2;
            if self.is("(") {
                let from = self.tokens[self.next].at;
                self.skip_brackets();
                let last = self.tokens[self.next - 1];
                // Arguments that nothing closes are none.
                if last.text == ")" {
                    text.push_str(&js_regex!(r"\s+", "g").replace(&self.text[from..=last.at], " "));
                }
            }
            directives.add(name, text);
        }
        directives
    }

    /// From a bracket to behind the one that closes it, whatever kinds are in it.
    // port: src/extractors/plugins/shared/graphql-sdl.ts#SchemaReader.skipBrackets@a74a80dcda32
    fn skip_brackets(&mut self) {
        let mut depth = 0;
        while self.next < self.tokens.len() {
            match self.take().text {
                "{" | "(" | "[" => depth += 1,
                "}" | ")" | "]" => depth -= 1,
                _ => {}
            }
            if depth <= 0 {
                return;
            }
        }
    }
}
