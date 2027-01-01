//! The facts of a run in Rust: what each file holds, the sub-projects, the symbol links and what they need handed
//! over, one record for each type of `src/types/analysis.ts` that they reach, and what the language plugins state
//! ([`PluginFactsTable`]).
//!
//! The types stay the source of truth. `scripts/generate-model.mjs` writes `src/generated/` from them and from
//! `scripts/lib/model-layout.mjs`, which says what a type cannot: which numbers have a fraction, which texts are paths,
//! which fields are rare. After a change of a type, run it again; the suite fails while the files are stale.
//!
//! - A string is a number ([`Str`]) of [`Strings`], a record in a field one of an [`Arena`] ([`Id`]), a list a start and
//!   a length in one ([`List`]). None of them holds what it names: they are read through the store, `call.name` with
//!   `model.strings.get(call.name)`, `file.functions.of(&model)`.
//! - A field of a wide record that few of them have is a function of the record: `call.via(&model)`.
//! - What the types do not state is an error that names the record and the field, and so is half a character. A required
//!   field that is not there holds its type's value for nothing (an empty text or list, 0, `false`, `null`), for the
//!   tests that build part of an object; where the type lists the texts, one or more, none of them says nothing, so there
//!   it is an error. In a recording ([`recording`]) it is one always.
//! - `FunctionInfo::accessor` says which of the two it is, `PropertyInfo::accessor` only that it is one. Where both are
//!   asked at once, `is_some()` is what TypeScript's test for truth asks.
//!
//! ```
//! let mut model = model::Model::default();
//! model.list_files(["src/club.ts"]);
//! let file: model::FileAnalysis = model::read(&mut model, r#"{"filePath":"src/club.ts","language":"typescript","lineCount":3}"#).unwrap();
//! assert_eq!(model.strings.get(model.files.path(file.file_path)), "src/club.ts");
//! assert_eq!(file.line_count, model::Num::new(3));
//! let error = model::read::<_, model::FileAnalysis>(&mut model, r#"{"filePath":"src/club.ts","club":1}"#).unwrap_err();
//! assert!(error.to_string().starts_with("FileAnalysis.club: a field the types do not state"));
//! ```

mod arena;
mod blank;
pub mod collection_element;
pub mod destructuring;
mod files;
mod js;
mod keys;
mod macros;
mod ordered;
mod outside;
pub mod posix;
mod rare;
mod reactive;
mod read;
pub mod receiver_type;
pub mod recording;
mod resolver_ids;
mod split_top_level;
mod strings;
mod test_path;
pub mod type_text;
mod values;
mod write;

mod generated {
    pub mod arenas;
    pub mod enums;
    pub mod file;
    pub mod linker;
    pub mod plugins;
    pub mod project;
    mod sizes;
}

pub use arena::{Arena, Dict, Entry, Id, List, Set, Stored};
pub use files::{FileId, FileRef, Files};
pub use generated::{arenas::*, enums::*, file::*, linker::*, plugins::*, project::*};
pub use js::{
    array_index, begins_name, compare, cut, cut_text, first_units, is_name, is_space, is_word, is_word_byte, last_units, number, spelled, trim, trim_end,
    trim_start, without_space, LINE_ENDS,
};
pub use keys::{ForwardedKey, ModuleMembersKey, ScopedNameKey};
pub use ordered::Ordered;
pub use outside::{closing, depth_of, outside, turn_of_angle, Hidden, BRACKETS};
#[doc(hidden)]
pub use rare::{widest, Rare, RareFields, RareRow, Slot};
pub use reactive::same_cell;
pub use read::{Kind, Problem, Read, Reader};
pub use split_top_level::{split_clamped, split_top_level, Split, Tail};
pub use strings::{said, says, Slots, Str, Strings};
pub use test_path::{has_folder, is_test_folder, is_test_path};
#[doc(hidden)]
pub use values::{read_literal, write_literal};
pub use values::{Key, Literal, Num, Opaque, True, Value};
pub use write::Writer;

/// The facts of a run.
#[derive(Default)]
pub struct Model {
    pub strings: Strings,
    pub files: Files,
    #[doc(hidden)]
    pub rare: RareFields,
    arenas: ModelArenas,
}

/// A store that holds the facts: a [`Model`], or what adds its own records to one.
pub trait HasModel {
    fn model(&self) -> &Model;
    fn model_mut(&mut self) -> &mut Model;
}

impl HasModel for Model {
    fn model(&self) -> &Model {
        self
    }
    fn model_mut(&mut self) -> &mut Model {
        self
    }
}

/// A store with the arenas `A`.
pub trait HasArenas<A> {
    fn arenas(&self) -> &A;
    fn arenas_mut(&mut self) -> &mut A;
}

impl<S: HasModel> HasArenas<ModelArenas> for S {
    fn arenas(&self) -> &ModelArenas {
        &self.model().arenas
    }
    fn arenas_mut(&mut self) -> &mut ModelArenas {
        &mut self.model_mut().arenas
    }
}

impl Model {
    /// Gives the analyzed files their numbers, in this order.
    pub fn list_files<'a>(&mut self, paths: impl IntoIterator<Item = &'a str>) {
        for path in paths {
            self.files.add(&mut self.strings, path);
        }
    }

    /// Gives back the memory kept for growing, once everything is read.
    pub fn shrink(&mut self) {
        self.strings.shrink();
        self.rare.shrink();
        self.arenas.shrink();
    }

    /// The records of each arena and the bytes they take, and those of the rare fields.
    pub fn sizes(&self) -> Vec<(&'static str, usize, usize)> {
        let mut sizes = self.arenas.sizes();
        sizes.push(("strings", self.strings.len(), self.strings.bytes()));
        sizes.push(("rare", self.rare.bytes() / 4, self.rare.bytes()));
        sizes
    }
}

/// The one of the items; `None` for none and for several.
pub fn only<T>(items: impl IntoIterator<Item = T>) -> Option<T> {
    let mut items = items.into_iter();
    items.next().filter(|_| items.next().is_none())
}

/// Reads one JSON text.
pub fn read<S, T: Value<S>>(store: &mut S, json: &str) -> Read<T> {
    let mut reader = Reader::new(json);
    let value = T::read(&mut reader, store)?;
    reader.end()?;
    Ok(value)
}

/// Writes a value as JSON without spaces. The keys of a record come in the order of its type.
pub fn write<S, T: Value<S>>(store: &S, value: &T) -> String {
    Writer::text_of(|out| value.write(out, store))
}
