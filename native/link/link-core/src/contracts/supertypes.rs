//! The class that a supertype means by the path it is written with (`src/core/written-supertypes.ts`).

use crate::context::Told;
use crate::{Cx, Res};
use model::{ClassInfo, FileId, Id};

/// `WrittenSupertypes`
#[derive(Default)]
pub struct WrittenSupertypes {}

pub(crate) fn written_supertypes(_cx: Cx) -> Res<WrittenSupertypes> {
    outside!("written-supertypes", 73)
}

impl WrittenSupertypes {
    /// The file of the supertype `written` in the header of a class of the file, or in the file where no class is known
    /// (`fileOf`). [`Told::Nothing`]: no class of the project. [`Told::Unsaid`]: the path says nothing, the name decides.
    pub fn file_of(&self, _cx: Cx, _from: FileId, _class: Option<Id<ClassInfo>>, _written: &str) -> Res<Told<FileId>> {
        outside!("written-supertypes", 73)
    }
}
