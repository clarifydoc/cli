//! The one grammar a module reads with, and what of it is looked up once.

use std::cell::OnceCell;
use tree_sitter::Language;

/// The text to parse in place of a source, None where the source is parsed as it is.
pub type Rewrite = fn(&[u8]) -> Option<Vec<u8>>;

/// What a reader states of its grammar.
pub struct Grammar {
    pub language: fn() -> Language,
    /// The kinds the walks leave out (`comment`; `line_comment` and `block_comment` where a grammar splits them).
    pub comments: &'static [&'static str],
    /// The text to parse in place of one the grammar misreads, of the same length: offsets and names stay those of the
    /// text as written. None where it reads as it is.
    pub rewrite: Option<Rewrite>,
}

pub(crate) struct Loaded {
    pub language: &'static Language,
    /// Node kind names by kind id: `Node::kind` measures and validates the C string on every call.
    pub kinds: Vec<&'static str>,
    pub comments: Vec<u16>,
    pub rewrite: Option<Rewrite>,
}

thread_local! {
    static LOADED: OnceCell<&'static Loaded> = const { OnceCell::new() };
}

/// Loads `g` on the first call; a module holds one grammar, so a later call finds it loaded. It stays until the instance
/// is dropped.
pub(crate) fn load(g: &Grammar) -> &'static Loaded {
    LOADED.with(|loaded| {
        *loaded.get_or_init(|| {
            let language: &'static Language = Box::leak(Box::new((g.language)()));
            Box::leak(Box::new(Loaded {
                kinds: (0..language.node_kind_count() as u16).map(|id| language.node_kind_for_id(id).unwrap_or("")).collect(),
                comments: g.comments.iter().map(|kind| language.id_for_node_kind(kind, true)).collect(),
                rewrite: g.rewrite,
                language,
            }))
        })
    })
}

/// The loaded grammar. The walks run only on a tree `abi::read_source` parsed, which loads it first.
#[inline]
pub(crate) fn grammar() -> &'static Loaded {
    LOADED.with(|loaded| loaded.get().copied()).expect("the grammar is loaded before a tree is read")
}
