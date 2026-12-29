//! What is read of a file. The texts are parts of the file's own; only what is put together is a new one.

use std::borrow::Cow;

pub struct Import<'t> {
    pub source: Cow<'t, str>,
    pub specifiers: Vec<Cow<'t, str>>,
    /// From 1, as every line of a fact.
    pub line: u32,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Param<'t> {
    pub name: Cow<'t, str>,
    pub default: Option<Cow<'t, str>>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Call<'t> {
    pub name: Cow<'t, str>,
    pub line: u32,
    /// From 0, as JavaScript counts characters.
    pub column: u32,
}

pub struct Function<'t> {
    pub name: &'t str,
    pub params: Vec<Param<'t>>,
    pub calls: Vec<Call<'t>>,
    pub line: u32,
    pub end_line: u32,
}

/// The name of the function that stands for what a file runs outside of its functions.
pub const SETUP: &str = "<setup>";

/// A type that a function names in a call: `Kit.map(…)`.
pub struct TypeReference<'t> {
    pub name: &'t str,
    pub line: u32,
    pub function: &'t str,
}

pub struct Complexity<'t> {
    pub function: &'t str,
    pub value: u32,
    pub line: u32,
    pub end_line: u32,
    pub params: usize,
}
