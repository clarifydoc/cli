//! One numbering for the grammars of a language that has several.
//!
//! Each grammar counts its kinds and fields for itself, so that a name has another number in each. Here it has one: that of
//! the first grammar, and behind those the names that only another one has. So a reader asks for a number once and walks the
//! tree of every grammar.

use tree_sitter::Language;
use tree_sitter_language::LanguageFn;

use crate::grammar::Names;
use crate::read::read_as;
use crate::tree::Tree;

/// The grammars of a language, their numbers made one.
pub struct Family {
    more: More,
    grammars: Vec<(LanguageFn, Numbers)>,
}

/// The names that the grammars behind the first add to its own.
#[derive(Clone, Default)]
pub(crate) struct More {
    /// Each kind, and whether it is a named one.
    pub kinds: Vec<(String, bool)>,
    pub fields: Vec<String>,
}

/// The numbers of the family by those of one grammar.
pub(crate) struct Numbers {
    kinds: Vec<u16>,
    fields: Vec<u16>,
}

impl Numbers {
    /// The kind of an error has no place in a grammar's list: it is the same in all.
    pub fn kind(&self, kind: u16) -> u16 {
        self.kinds.get(kind as usize).copied().unwrap_or(kind)
    }

    pub fn field(&self, field: u16) -> u16 {
        self.fields[field as usize]
    }
}

impl Family {
    /// The numbers are those of the first one. That is best the one with the most names.
    pub fn of(grammars: &[LanguageFn]) -> Self {
        let mut names = Names::of(grammars[0]);
        let grammars = grammars.iter().map(|&grammar| (grammar, names.take(&Language::from(grammar)))).collect();
        Family { more: names.more, grammars }
    }

    /// The names of all its grammars.
    pub fn names(&self) -> Names {
        Names { more: self.more.clone(), ..Names::of(self.grammars[0].0) }
    }

    /// The tree of a text, as [`read`](crate::read) gives it, by the grammar at this place of the list.
    pub fn read<'t>(&self, grammar: usize, text: &'t str) -> Result<Tree<'t>, String> {
        let (grammar, numbers) = &self.grammars[grammar];
        read_as(*grammar, Some(numbers), text)
    }
}

impl Names {
    /// Takes in the names of another grammar, and gives the number each has here.
    fn take(&mut self, grammar: &Language) -> Numbers {
        let kind = |kind: u16| {
            // The kinds that the grammar hides are in no tree, so they need no number.
            let Some(name) = grammar.node_kind_for_id(kind).filter(|_| grammar.node_kind_is_visible(kind)) else { return 0 };
            self.kind_or_new(name, grammar.node_kind_is_named(kind))
        };
        let kinds = (0..grammar.node_kind_count() as u16).map(kind).collect();
        let field = |field: u16| grammar.field_name_for_id(field).map_or(0, |name| self.field_or_new(name));
        Numbers { kinds, fields: (0..=grammar.field_count() as u16).map(field).collect() }
    }
}
