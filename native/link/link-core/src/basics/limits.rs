//! The limits and the words that the TypeScript has once and rules of several folders read. One that only one file reads
//! stands in that file.

/// The longest line of bases that is followed.
pub(crate) const MAX_BASE_DEPTH: usize = 8;

/// The steps before a called name that a rule reads. A longer chain is data written as calls.
pub(crate) const MAX_RECEIVER_CHAIN: usize = 64;

/// How far a local is followed that another value gives its own (`a = f(); b = a.g(); b.h()`).
pub(crate) const MAX_INITIALIZER_DEPTH: u32 = 3;

/// How many functions are followed at most, each returning what the next one gives, and how many aliases of a type.
pub(crate) const MAX_RESULT_DEPTH: usize = 4;

/// How many bindings or aliases are followed from one type to the next.
pub(crate) const MAX_BINDING_HOPS: usize = 4;

/// The words for the object itself, whatever the language.
pub(crate) const SELF_HEADS: [&str; 7] = ["this", "self", "Self", "$this", "cls", "Me", "me"];

/// The names of a constructor in the languages that have one of their own for it. `isConstructor` knows more of them.
pub(crate) const CTOR_NAMES: [&str; 5] = ["constructor", "__init__", "__construct", "New", "new"];
