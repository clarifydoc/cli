//! Rust files (`src/extractors/plugins/rust/`): what is Rust's own of reading one through its tree and its lines.
//!
//! The tree gives the functions, their calls and how values go through them. All else is read of the lines, as the
//! TypeScript does. Of a file whose tree has an error the lines say the functions and calls as well.

mod bindings;
mod calls;
mod class_bodies;
mod classes;
mod client_urls;
mod data_sources;
mod diesel_tables;
mod element_types;
mod embedded_files;
mod entities;
mod event_dispatch;
mod format_text;
mod generics;
mod imports;
mod initializer;
mod inline_tests;
mod locals;
mod member_effects;
mod module_calls;
mod module_privacy;
mod module_refs;
mod nest_spans;
mod once;
mod own_handlers;
mod own_servers;
mod params;
mod path_heads;
mod path_receivers;
mod program;
mod qualified_self;
mod raw_strings;
mod request_schema;
mod request_wrappers;
mod rocket_mounts;
mod routes;
mod rust_code;
mod security_rules;
mod source;
mod state_wrappers;
mod struct_receivers;
mod syntax;
mod taint;
mod test_modules;
#[cfg(test)]
mod testkit;
mod text;
mod type_aliases;
mod type_steps;
mod url_helpers;

use std::borrow::Cow;
use std::ops::Range;

use file_core::docs::{DocComments, C_STYLE_DOCS};
use file_core::Spec;
use file_module::{Language as Reads, Open};
use file_program::{BlockStatement, Blocks, CallLine, FoundCall, Kind, Labels, Language, Lexicon, Quoted, Tail, Taint};
use js_regex::{js_regex, JsRegex};

pub const LANGUAGES: [Reads; 1] = [("rust", &RUST)];

// port: src/extractors/plugins/rust/manifest.ts#rustManifest@b960ec597a71
const RUST: Spec = Spec { read: Some(file_program::read::<Rust>), search: security_rules::search, ..Spec::NONE };

struct Rust;

impl Language for Rust {
    const GRAMMAR: &'static str = "rust";
    // port: src/extractors/plugins/rust/lexicon.ts#RUST_LEXICON@f2db47ae8af2
    const LEXICON: Lexicon = Lexicon {
        line_comment: "//",
        block_comment: ("/*", "*/"),
        nests: true,
        strings: &[Quoted { quote: b'"', escapes: true, multiline: true }],
        raw_string: Some(source::raw_string_end),
    };
    const DOCS: &'static DocComments = &C_STYLE_DOCS;
    const PREDECLARED: &'static [&'static str] = &["Ok", "Err", "Some", "None", "Box", "Arc", "Rc", "vec", "print", "println"];
    const VALUE_PATHS: bool = false;
    const IMPORTS_BIND_NAMES: bool = false;
    /// What passes a call on to the value that it holds, and what a lock hands out.
    const WRAPPERS: &'static [&'static str] =
        &["Arc", "Box", "Rc", "Cow", "RefCell", "Mutex", "RwLock", "MutexGuard", "OwnedMutexGuard", "RwLockReadGuard", "RwLockWriteGuard", "Ref", "RefMut"];
    const FOLLOWS_IMPORTS: bool = true;
    const TYPED_LITERALS: bool = true;
    /// So `Case(1)`, a value of an enum, is no call.
    const KEYWORDS_AS_WRITTEN: bool = false;
    const CONDITIONALS: bool = false;
    const SETUP: bool = false;
    const ATTRIBUTE: Option<fn(&str) -> Option<&str>> = Some(attribute);
    // port: src/extractors/plugins/rust/meta.ts#rustMeta@2436a7d51771
    const BLOCKS: Blocks = Blocks {
        statements: &[BlockStatement { word: "match", tail: Tail::Head, kind: Kind::Switch, assigned: true }],
        quotes: b"\"",
        character_literals: true,
        multiline_strings: false,
        labels: Labels::Arrows,
    };
    type Reading<'t> = program::Program<'t>;

    fn source(text: &str) -> Cow<'_, str> {
        source::without_strings_of_code(text)
    }

    fn parse(text: &str) -> Option<String> {
        walk_rust::read_text(text)
    }

    fn taint(text: &str) -> Option<Taint<'_>> {
        taint::taint(text)
    }

    fn call_code(line: &mut [u8]) {
        calls::call_code(line);
    }

    fn chains() -> [&'static JsRegex; 3] {
        calls::chains()
    }

    fn chain_head(written: &str) -> Cow<'_, str> {
        calls::chain_head(written)
    }

    fn own_calls<'t>(line: CallLine<'t, '_>, add: &mut dyn FnMut(Range<usize>, FoundCall<'t>)) {
        calls::own_calls(line, add);
    }

    fn own_block(code: &str, from: usize) -> Option<usize> {
        calls::own_block(code, from)
    }

    fn claims_leaf(code: &str, at: usize) -> bool {
        qualified_self::is_leaf(code, at)
    }

    fn reference(name: &str) -> std::rc::Rc<JsRegex> {
        js_regex::dynamic(&[r"\b", name, r"\s*:\s*&(?:'\w+\s+)?mut\b"].concat(), "").expect("the pattern is one")
    }
}

/// What an attribute says that is alone on a line. `#![…]` is one of the file.
fn attribute(line: &str) -> Option<&str> {
    js_regex!(r"^\s*#\[(.*)\]\s*(?:\/\/[^\]]*)?$").first_group(line)
}

/// Opens the module for a run.
#[no_mangle]
pub extern "C" fn reader_open() -> *mut Open {
    Open::of(LANGUAGES)
}

#[cfg(test)]
mod tests {
    use super::*;
    use file_core::pieces::json_of;

    #[test]
    fn a_file_is_read() {
        let json = json_of(&LANGUAGES, "rust", "pub struct Club;\n\npub async fn play(club: &Club) -> Kit { club.kick(); }\n");
        assert!(json.contains(r#""name":"play","params":[{"name":"club","type":"Club""#), "{json}");
        assert!(json.contains(r#""isAsync":true"#), "{json}");
    }

    /// The last line is no Rust, so the lines are read.
    #[test]
    fn a_function_does_not_call_what_its_own_ones_do() {
        let text =
            "fn play() {\n    struct Cup(u32);\n    enum Card { Red(u8) }\n    fn lift(cup: Cup) {\n        polish(cup);\n    }\n    lift(Cup(1));\n}\n)";
        let json = json_of(&LANGUAGES, "rust", text);
        let play = &json[json.find(r#""name":"play""#).unwrap()..json.find(r#""name":"lift","params""#).unwrap_or(json.len())];
        assert!(play.contains(r#""name":"lift","kind":"internal","target":null,"line":7"#), "{json}");
        assert!(!play.contains("polish") && !play.contains("Red"), "{json}");
    }

    #[test]
    fn a_member_of_a_literal_among_the_tokens_of_a_macro_is_one_of_its_type() {
        let json = json_of(&LANGUAGES, "rust", "fn go() {\n    both!(pool => (|pool| SquadQuery {\n        club: 1,\n    }\n    .list(pool)));\n}\n");
        assert!(json.contains(r#""name":"SquadQuery.list""#), "{json}");
    }

    #[test]
    fn a_file_of_which_strings_are_blanked_has_the_servers_of_its_tests() {
        let text = "use wiremock::MockServer;\nconst LINEUP: &str = \"one\n  two\";\n#[tokio::test]\nasync fn reads() {\n    let server = MockServer::start().await;\n    client.get(format!(\"{}/v1/matches\", server.uri())).send().await;\n}\n";
        let json = json_of(&LANGUAGES, "rust", text);
        assert!(json.contains(r#""key":"server.uri()""#), "{json}");
    }
}
