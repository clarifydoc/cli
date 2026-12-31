//! What Rust's words do in the body of a function: `src/extractors/plugins/rust/control-flow.ts`.

use file_program::Role;

// port: src/extractors/plugins/rust/control-flow.ts#RUST_WORDS@77dcdfa0909e
pub fn role(word: &str) -> Option<Role> {
    Some(match word {
        "if" => Role::Branch,
        "else" => Role::Else,
        "while" | "loop" => Role::Loop,
        "for" => Role::Each,
        "match" => Role::Choice,
        "fn" => Role::Function,
        "impl" | "trait" => Role::Type,
        "let" => Role::Pattern,
        "in" => Role::Value,
        "unsafe" | "async" | "const" | "move" => Role::Block,
        "return" | "break" | "yield" | "as" | "mut" | "ref" | "dyn" | "static" | "where" => Role::Plain,
        _ => return None,
    })
}
