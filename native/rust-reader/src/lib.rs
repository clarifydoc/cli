//! Rust's functions and calls read with tree-sitter-rust: spans, calls as the regex patterns name them, what the
//! nearest binding of a receiver states, and function-value flow — the reading of
//! `src/extractors/plugins/rust/antlr.ts`, for a file the grammar reads without an `ERROR` or `MISSING` node.

mod arena;
mod flow;
mod lexer;
mod macros;
mod nearer;
mod text;
mod view;

use arena::{Arena, Lines, F, K, MACRO_DEPTH, NONE};
use lexer::{Tok, T};
use reader_core::names::Named;
use reader_core::records::{Cell, Fact, Span};
use reader_core::{export_reader, json, Grammar};
use std::cell::Cell as Flag;
use tree_sitter::Node;

/// `RUST_READER_VERSION` in `src/extractors/plugins/rust/tree-sitter.ts`.
const READER_VERSION: u32 = 1;

const GRAMMAR: Grammar = Grammar { language: || tree_sitter_rust::LANGUAGE.into(), comments: &["line_comment", "block_comment"], rewrite: Some(plain_raw) };

export_reader!(GRAMMAR, READER_VERSION, file);

/// `&raw.len()`: the grammar reads every `&raw` as the start of `&raw const x`; a value of that name is spelled
/// another way for the parse.
fn plain_raw(src: &[u8]) -> Option<Vec<u8>> {
    let word = |b: Option<&u8>| b.is_some_and(|&b| b.is_ascii_alphanumeric() || b == b'_' || b >= 0x80);
    let skip = |mut i: usize| {
        while src.get(i).is_some_and(u8::is_ascii_whitespace) {
            i += 1;
        }
        i
    };
    let mut out: Option<Vec<u8>> = None;
    for amp in src.iter().enumerate().filter(|(_, &b)| b == b'&').map(|(i, _)| i) {
        let at = skip(amp + 1);
        if !src[at..].starts_with(b"raw") || word(src.get(at + 3)) {
            continue;
        }
        let next = skip(at + 3);
        let borrows = [&b"const"[..], b"mut"].iter().any(|k| src[next..].starts_with(k) && !word(src.get(next + k.len())));
        if !borrows {
            out.get_or_insert_with(|| src.to_vec())[at + 2] = b'X';
        }
    }
    out
}

fn file(src: &[u8], root: Node) -> String {
    let Ok(text) = std::str::from_utf8(src) else { return "{\"e\":1}".to_string() };
    let lines = Lines::new(src);
    let unread = Flag::new(false);
    let reading = Reader { a: &Arena::new(text, 0, root, &lines, 0), depth: 0, unread: &unread }.read();
    if unread.get() {
        return "{\"e\":1}".to_string();
    }
    json::structure(&reading.functions, &[], &reading.module, src.len() / 2)
}

#[derive(Default)]
struct Reading {
    functions: Vec<Span>,
    module: Vec<Fact>,
}

struct Reader<'a, 's> {
    a: &'a Arena<'s>,
    /// How many macros the text stands in.
    depth: u32,
    /// Set by a `macro_rules!` arm that declares functions and does not parse: the other reader decides on the file.
    unread: &'a Flag<bool>,
}

impl<'a, 's> Reader<'a, 's> {
    fn read(&self) -> Reading {
        let mut out = Reading::default();
        let nearest = nearer::Nearest::new(self.a);
        self.walk(self.a.root, None, &mut out, &nearest);
        out.functions.sort_by_key(|f| f.line);
        out
    }

    /// The functions under `root`, and the calls outside them for `owner`: the function whose body `root` is, none outside any.
    fn walk(&self, root: u32, mut owner: Option<&mut Vec<Named>>, out: &mut Reading, nearest: &nearer::Nearest) {
        let a = self.a;
        let mut stack = vec![root];
        let mut kids: Vec<u32> = Vec::new();
        while let Some(n) = stack.pop() {
            match a.kind(n) {
                // A static names a cell the module holds: stated bound, so `CALLBACK.set(f)` and `CALLBACK.get()` meet.
                K::StaticItem => {
                    if let Some(name) = a.field(n, F::Name).map(|id| a.text(id)).filter(|name| self.depth == 0 && text::is_static_name(name)) {
                        out.module.push(Fact::Copy(Cell::name(name), Cell::name(name), a.lines.line(a.start(n))));
                    }
                }
                K::Function | K::FunctionSignature => {
                    self.function(n, out, nearest);
                    continue;
                }
                K::MacroDefinition => {
                    for rule in a.kids(n).filter(|&r| a.kind(r) == K::MacroRule) {
                        if let Some(written) = a.field(rule, F::Right) {
                            out.functions.extend(self.template_items(written));
                        }
                    }
                    continue;
                }
                K::MacroInvocation => {
                    if let Some(arguments) = self.macro_call(n, owner.as_deref_mut(), out, nearest) {
                        stack.push(arguments);
                    }
                    continue;
                }
                K::CallExpr if a.is_tail(n) => {}
                K::CallExpr => {
                    if let Some(calls) = owner.as_deref_mut() {
                        if let Some(mut named) = a.call_name(n) {
                            if let view::View::Method(recv, ..) = a.view(n) {
                                named.nearer = nearest.read(n, &named, Some(recv));
                            }
                            calls.push(named);
                        }
                    }
                }
                _ => {}
            }
            kids.clear();
            if a.is_tail(n) && !(a.parent(n) != NONE && a.is_tail(a.parent(n))) {
                self.block_tail(n, owner.as_deref_mut(), &mut kids);
            } else {
                kids.extend(a.kids(n));
            }
            stack.extend(kids.iter().rev());
        }
    }

    /// `match x { … }.unwrap().len()`: the first method is on the block, named alone; the rest are on calls. `parts` gets
    /// the block and what stands in the steps after it, in the order written.
    fn block_tail(&self, top: u32, owner: Option<&mut Vec<Named>>, parts: &mut Vec<u32>) {
        let a = self.a;
        let mut steps = vec![top];
        let mut block = top;
        while let Some(inner) = a.kid(block, 0) {
            block = inner;
            if !a.is_tail(block) {
                break;
            }
            steps.push(block);
        }
        parts.push(block);
        let mut calls = Vec::new();
        for &step in steps.iter().rev() {
            parts.extend(a.kids(step).skip(1).filter(|&k| a.kind(k) != K::FieldIdent));
            let Some(callee) = a.kid(step, 0).filter(|_| a.kind(step) == K::CallExpr) else { continue };
            let member = if a.kind(callee) == K::GenericFunction { a.kid(callee, 0).unwrap_or(callee) } else { callee };
            let Some(name) = a.field(member, F::Field).filter(|&f| a.kind(f) == K::FieldIdent) else { continue };
            let on = a.kid(member, 0).unwrap_or(member);
            if on == block || a.is_tail(on) && matches!(a.kind(on), K::TryExpr | K::AwaitExpr) {
                let (line, col) = a.lines.at(a.start(name));
                let leaf = text::unraw(a.text(name));
                calls.push(Named { name: leaf.clone(), leaf, line, col, ..Default::default() });
            }
        }
        if let Some(owner) = owner {
            owner.extend(calls);
        }
    }

    fn function(&self, n: u32, out: &mut Reading, nearest: &nearer::Nearest) {
        let a = self.a;
        let Some(name) = a.field(n, F::Name) else { return };
        let mut span = Span {
            name: text::unraw(a.text(name)),
            line: a.lines.line(a.start(name)),
            end_line: a.lines.line(a.end(n) - 1),
            found: vec![],
            passed: vec![],
            flow: vec![],
        };
        if let Some(body) = a.field(n, F::Body) {
            self.walk(body, Some(&mut span.found), out, nearest);
            let flow = flow::Flow::read(a, n, body);
            span.flow = flow.facts;
            if self.depth == 0 {
                out.module.extend(flow.module);
            }
        }
        out.functions.push(span);
    }

    /// Reads a macro's functions or calls; its arguments where they are expressions to walk on.
    fn macro_call(&self, n: u32, owner: Option<&mut Vec<Named>>, out: &mut Reading, nearest: &nearer::Nearest) -> Option<u32> {
        let a = self.a;
        let group = a.token_tree(n)?;
        // A `quote! { … }` body is the code a procedural macro writes, not code this crate runs.
        if !macros::is_statement_macro(a, n) && macros::generates(a, n) {
            return None;
        }
        if a.is_item_macro(n) {
            let functions = self.macro_items(&a.tokens(group), self.depth);
            if !functions.is_empty() {
                out.functions.extend(functions);
                return None;
            }
        } else if let Some(arguments) = a.macro_arguments(group) {
            return Some(arguments);
        }
        if let Some(owner) = owner {
            macros::token_calls(a, &a.tokens(group), owner, &|named| named.nearer = nearest.read(group, named, None));
        }
        None
    }

    /// The functions of items a macro wraps (`cfg_server! { pub fn spawn(…) { … } }`). When the whole text is not items,
    /// each braced group in it is tried (`cfg_if! { if #[cfg(x)] { fn … } else { fn … } }`).
    fn macro_items(&self, tokens: &[Tok], depth: u32) -> Vec<Span> {
        if depth >= MACRO_DEPTH || !tokens.iter().any(|t| t.t == T::Fn) {
            return vec![];
        }
        let (start, end) = (tokens[0].start, tokens[tokens.len() - 1].end);
        let written = self.a.slice(start, end);
        // A declaring macro may take a bare signature (`define_function!(fn total(x: u8) -> u8)`): retried with its `;`.
        if let Some(functions) = self.items_of(written, start, depth + 1).or_else(|| self.items_of(&format!("{written};"), start, depth + 1)) {
            return functions;
        }
        let mut functions = vec![];
        let mut k = 0;
        while k < tokens.len() {
            if let T::Open(bracket) = tokens[k].t {
                let close = lexer::closing(tokens, k);
                if bracket == b'{' && close > k + 1 {
                    functions.extend(self.macro_items(&tokens[k + 1..close], depth + 1));
                }
                k = close;
            }
            k += 1;
        }
        functions
    }

    /// The functions a `macro_rules!` arm writes out, read as the expansion would read. One named by a metavariable
    /// (`fn $name()`) is none the source names.
    fn template_items(&self, group: u32) -> Vec<Span> {
        let a = self.a;
        let tokens = a.tokens(group);
        if self.depth >= MACRO_DEPTH || !tokens.iter().any(|t| t.t == T::Fn) {
            return vec![];
        }
        let base = a.start(group) + 1;
        let written = a.slice(base, a.end(group) - 1);
        // Named metavariables first; when that text is not items (`$body` standing as a statement), without them.
        for rename in [true, false] {
            let text = macros::expand_template(written, base, &tokens, rename);
            if let Some(functions) = self.items_of(&text, base, self.depth + 1) {
                return functions.into_iter().filter(|f| !f.name.strip_prefix('_').is_some_and(|name| written.contains(&format!("${name}")))).collect();
            }
        }
        self.unread.set(true);
        vec![]
    }

    /// The functions of a text that reads as items and nothing else.
    fn items_of(&self, text: &str, base: u32, depth: u32) -> Option<Vec<Span>> {
        let tree = reader_core::parse(text.as_bytes())?;
        if tree.root_node().has_error() {
            return None;
        }
        let arena = Arena::new(text, base, tree.root_node(), self.a.lines, depth);
        arena.kids(arena.root).all(|n| is_item(&arena, n)).then(|| Reader { a: &arena, depth, unread: self.unread }.read().functions)
    }
}

fn is_item(a: &Arena, n: u32) -> bool {
    use K::*;
    match a.kind(n) {
        ExprStatement => a.kid(n, 0).is_some_and(|m| a.kind(m) == MacroInvocation),
        kind => matches!(
            kind,
            AssociatedType
                | ConstItem
                | EmptyStatement
                | EnumItem
                | ExternCrate
                | ForeignMod
                | Function
                | FunctionSignature
                | ImplItem
                | MacroDefinition
                | MacroInvocation
                | ModItem
                | StaticItem
                | StructItem
                | TraitItem
                | TypeItem
                | UnionItem
                | UseDecl
        ),
    }
}

#[cfg(test)]
mod tests;
