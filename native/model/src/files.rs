//! The analyzed files of a run by number.

use crate::read::{Read, Reader};
use crate::strings::{Str, Strings};
use crate::values::Value;
use crate::write::Writer;
use crate::HasModel;
use lookup::LookupMap;
use std::num::NonZeroU32;

/// An analyzed file.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct FileId(NonZeroU32);

impl FileId {
    /// The place of the file in the list of analyzed files, from 0.
    pub fn index(self) -> usize {
        self.0.get() as usize - 1
    }

    pub(crate) fn number(self) -> u32 {
        self.0.get()
    }

    pub(crate) fn from_number(number: u32) -> FileId {
        FileId(NonZeroU32::new(number).expect("a file has a number"))
    }
}

/// A path that need not be an analyzed file's: that of a configuration file, or of a declaration file in `node_modules`
/// a language server found.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum FileRef {
    File(FileId),
    Path(Str),
}

impl FileRef {
    /// The file, where the path is an analyzed one's.
    pub fn analyzed(self) -> Option<FileId> {
        match self {
            FileRef::File(file) => Some(file),
            FileRef::Path(_) => None,
        }
    }
}

/// The analyzed files. They are listed before any fact is read.
#[derive(Default)]
pub struct Files {
    paths: Vec<Str>,
    numbers: LookupMap<Str, FileId>,
}

impl Files {
    /// Adds a file at the end of the list; one that is in it keeps its number.
    pub fn add(&mut self, strings: &mut Strings, path: &str) -> FileId {
        let path = strings.intern(path);
        if let Some(known) = self.numbers.get(&path) {
            return *known;
        }
        self.paths.push(path);
        let file = FileId::from_number(u32::try_from(self.paths.len()).expect("fewer files than 2^32"));
        self.numbers.insert(path, file);
        file
    }

    pub fn path(&self, file: FileId) -> Str {
        self.paths[file.index()]
    }

    pub fn find(&self, path: Str) -> Option<FileId> {
        self.numbers.get(&path).copied()
    }

    pub fn len(&self) -> usize {
        self.paths.len()
    }

    pub fn is_empty(&self) -> bool {
        self.paths.is_empty()
    }
}

impl<S: HasModel> Value<S> for FileId {
    fn read(r: &mut Reader, store: &mut S) -> Read<Self> {
        let at = r.ahead();
        let path = r.text()?;
        let model = store.model();
        let file = model.strings.find(&path).and_then(|path| model.files.find(path));
        file.ok_or_else(|| at.problem(format!("{path:?}, which is no analyzed file")))
    }
    fn write(&self, w: &mut Writer, store: &S) {
        let model = store.model();
        w.text(model.strings.get(model.files.path(*self)));
    }
}

impl<S: HasModel> Value<S> for FileRef {
    fn read(r: &mut Reader, store: &mut S) -> Read<Self> {
        let path = Str::read(r, store)?;
        Ok(store.model().files.find(path).map_or(FileRef::Path(path), FileRef::File))
    }
    fn write(&self, w: &mut Writer, store: &S) {
        match self {
            FileRef::File(file) => file.write(w, store),
            FileRef::Path(path) => path.write(w, store),
        }
    }
}
