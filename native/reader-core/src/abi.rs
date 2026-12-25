//! The module's exports, called by `src/extractors/plugins/shared/native-reader.ts`: the source is written into a
//! buffer from `alloc`, `read_source` reads it, and the JSON result stays in place until the next read.

use crate::grammar::{load, Grammar, Loaded};
use crate::tree::clear_children;
use std::cell::RefCell;
use tree_sitter::{Node, Parser, Tree};

thread_local! {
    static PARSER: RefCell<Option<Parser>> = const { RefCell::new(None) };
    static RESULT: RefCell<String> = const { RefCell::new(String::new()) };
}

pub fn alloc(len: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(len);
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// # Safety
/// `ptr` and `len` must come from one `alloc` call.
pub unsafe fn dealloc(ptr: *mut u8, len: usize) {
    drop(Vec::from_raw_parts(ptr, 0, len));
}

pub fn result_ptr() -> *const u8 {
    RESULT.with(|r| r.borrow().as_ptr())
}

pub fn result_len() -> usize {
    RESULT.with(|r| r.borrow().len())
}

/// Reads the UTF-8 source at `ptr` with `file`; the JSON result is at `result_ptr()`. 0 when read, -1 when no tree
/// came back.
///
/// # Safety
/// `ptr` must point at `len` initialized bytes.
pub unsafe fn read_source(ptr: *const u8, len: usize, grammar: &Grammar, file: fn(&[u8], Node) -> String) -> i32 {
    match read(std::slice::from_raw_parts(ptr, len), grammar, file) {
        Some(out) => {
            RESULT.with(|r| *r.borrow_mut() = out);
            0
        }
        None => -1,
    }
}

/// The JSON reading of `src` (normalized source, UTF-8): a file with an `ERROR` or `MISSING` node is reported as
/// having syntax errors and nothing else.
pub fn read(src: &[u8], grammar: &Grammar, file: fn(&[u8], Node) -> String) -> Option<String> {
    let tree = parse_with(src, load(grammar))?;
    clear_children();
    let root = tree.root_node();
    if root.has_error() {
        return Some("{\"e\":1}".to_string());
    }
    let out = file(src, root);
    clear_children();
    Some(out)
}

fn parse_with(src: &[u8], grammar: &Loaded) -> Option<Tree> {
    let rewritten = grammar.rewrite.and_then(|rewrite| rewrite(src));
    PARSER.with(|p| {
        let mut p = p.borrow_mut();
        if p.is_none() {
            let mut parser = Parser::new();
            parser.set_language(&grammar.language).ok()?;
            *p = Some(parser);
        }
        p.as_mut()?.parse(rewritten.as_deref().unwrap_or(src), None)
    })
}

/// The tree of a further text of the file being read (a macro's arguments parsed on their own). Walk it with a cursor
/// of its own: the helpers in `tree` keep child lists by node, and this tree's nodes may be reused before the file ends.
pub fn parse(text: &[u8]) -> Option<Tree> {
    parse_with(text, crate::grammar::grammar())
}

/// Exports a reader crate's module: its grammar, its `READER_VERSION` and the function reading one parsed file.
#[macro_export]
macro_rules! export_reader {
    ($grammar:expr, $version:expr, $file:expr) => {
        #[no_mangle]
        pub extern "C" fn reader_version() -> u32 {
            $version
        }

        #[no_mangle]
        pub extern "C" fn alloc(len: usize) -> *mut u8 {
            $crate::abi::alloc(len)
        }

        /// # Safety
        /// `ptr` and `len` must come from one `alloc` call.
        #[no_mangle]
        pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
            $crate::abi::dealloc(ptr, len)
        }

        #[no_mangle]
        pub extern "C" fn result_ptr() -> *const u8 {
            $crate::abi::result_ptr()
        }

        #[no_mangle]
        pub extern "C" fn result_len() -> usize {
            $crate::abi::result_len()
        }

        /// # Safety
        /// `ptr` must point at `len` initialized bytes.
        #[no_mangle]
        pub unsafe extern "C" fn read_source(ptr: *const u8, len: usize) -> i32 {
            $crate::abi::read_source(ptr, len, &$grammar, $file)
        }
    };
}
