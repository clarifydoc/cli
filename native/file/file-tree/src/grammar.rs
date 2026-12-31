//! What a grammar calls its kinds and fields, and which number each has.

use tree_sitter::Language;
use tree_sitter_language::LanguageFn;

use crate::family::{Family, More};

/// The names of a grammar, or of a [`Family`](crate::Family) of them. The numbers do not change: a language asks once, with
/// [`kinds!`](crate::kinds).
pub struct Names {
    pub(crate) grammar: Language,
    /// What the other grammars of the family add, with the numbers behind those of the first.
    pub(crate) more: More,
}

impl From<LanguageFn> for Names {
    fn from(grammar: LanguageFn) -> Self {
        Names { grammar: Language::from(grammar), more: More::default() }
    }
}

impl From<&Family> for Names {
    fn from(family: &Family) -> Self {
        family.names()
    }
}

impl Names {
    pub fn of(grammar: impl Into<Names>) -> Self {
        grammar.into()
    }

    /// The number of a kind of named node, nothing for a name the grammar has not.
    pub fn kind(&self, name: &str) -> Option<u16> {
        self.kind_of(name, true)
    }

    fn kind_of(&self, name: &str, is_named: bool) -> Option<u16> {
        let kind = self.grammar.id_for_node_kind(name, is_named);
        if kind != 0 {
            return Some(kind);
        }
        let at = self.more.kinds.iter().position(|(more, named)| more == name && *named == is_named)?;
        Some((self.grammar.node_kind_count() + at) as u16)
    }

    pub(crate) fn kind_or_new(&mut self, name: &str, is_named: bool) -> u16 {
        self.kind_of(name, is_named).unwrap_or_else(|| {
            self.more.kinds.push((name.to_string(), is_named));
            (self.grammar.node_kind_count() + self.more.kinds.len() - 1) as u16
        })
    }

    /// Every kind a node can have: its number, its name and whether it is a named one.
    pub fn kinds(&self) -> impl Iterator<Item = (u16, &str, bool)> {
        let of = |kind| Some((kind, self.grammar.node_kind_for_id(kind)?, self.grammar.node_kind_is_named(kind)));
        let first = self.grammar.node_kind_count() as u16;
        let more = self.more.kinds.iter().zip(first..).map(|((name, named), kind)| (kind, name.as_str(), *named));
        (0..first).filter_map(of).chain(more)
    }

    pub fn kind_name(&self, kind: u16) -> &str {
        let more = || Some(self.more.kinds.get((kind as usize).checked_sub(self.grammar.node_kind_count())?)?.0.as_str());
        self.grammar.node_kind_for_id(kind).or_else(more).unwrap_or("")
    }

    /// The number of a field, nothing for a name the grammar has not.
    pub fn field(&self, name: &str) -> Option<u16> {
        let more = || self.more.fields.iter().position(|more| more == name).map(|at| (self.grammar.field_count() + 1 + at) as u16);
        self.grammar.field_id_for_name(name).map(u16::from).or_else(more)
    }

    pub(crate) fn field_or_new(&mut self, name: &str) -> u16 {
        self.field(name).unwrap_or_else(|| {
            self.more.fields.push(name.to_string());
            (self.grammar.field_count() + self.more.fields.len()) as u16
        })
    }

    pub fn field_name(&self, field: u16) -> &str {
        let more = || Some(self.more.fields.get((field as usize).checked_sub(self.grammar.field_count() + 1)?)?.as_str());
        self.grammar.field_name_for_id(field).or_else(more).unwrap_or("")
    }
}

/// The kinds and fields that a language reads, each a number under the name the grammar has for it: a struct `Kinds`, and
/// `kinds()`, which gives the one there is. The first use stops at a name that the grammar has not. A name that is a word of
/// Rust, or both a kind and a field, gets another one in front: `type_name = "type"`.
///
/// ```text
/// file_tree::kinds! { GRAMMAR; kinds: command, if_word = "if"; fields: body, name; }
/// ```
#[macro_export]
macro_rules! kinds {
    ($grammar:expr; kinds: $($kind:ident $(= $kind_name:literal)?),+; fields: $($field:ident $(= $field_name:literal)?),*;) => {
        pub struct Kinds {
            $(pub $kind: u16,)+
            $(pub $field: u16,)*
        }

        pub fn kinds() -> &'static Kinds {
            static KINDS: std::sync::LazyLock<Kinds> = std::sync::LazyLock::new(|| {
                let names = $crate::Names::of($grammar);
                let kind = |name| names.kind(name).unwrap_or_else(|| panic!("the grammar has no {name}"));
                let field = |name| names.field(name).unwrap_or_else(|| panic!("the grammar has no field {name}"));
                Kinds {
                    $($kind: kind($crate::kinds!(@name $kind $($kind_name)?)),)+
                    $($field: field($crate::kinds!(@name $field $($field_name)?)),)*
                }
            });
            &KINDS
        }
    };
    (@name $name:ident) => { stringify!($name) };
    (@name $name:ident $written:literal) => { $written };
}
