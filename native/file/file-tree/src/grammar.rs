//! What a grammar calls its kinds and fields, and which number each has.

use tree_sitter::Language;
use tree_sitter_language::LanguageFn;

/// The names of a grammar. The numbers do not change: a language asks once, with [`kinds!`](crate::kinds).
pub struct Names(Language);

impl Names {
    pub fn of(grammar: LanguageFn) -> Self {
        Names(Language::from(grammar))
    }

    /// The number of a kind of named node, nothing for a name the grammar has not.
    pub fn kind(&self, name: &str) -> Option<u16> {
        let kind = self.0.id_for_node_kind(name, true);
        (kind != 0).then_some(kind)
    }

    /// Every kind a node can have: its number, its name and whether it is a named one.
    pub fn kinds(&self) -> impl Iterator<Item = (u16, &str, bool)> {
        let of = |kind| Some((kind, self.0.node_kind_for_id(kind)?, self.0.node_kind_is_named(kind)));
        (0..self.0.node_kind_count() as u16).filter_map(of)
    }

    pub fn kind_name(&self, kind: u16) -> &str {
        self.0.node_kind_for_id(kind).unwrap_or("")
    }

    /// The number of a field, nothing for a name the grammar has not.
    pub fn field(&self, name: &str) -> Option<u16> {
        self.0.field_id_for_name(name).map(u16::from)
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
