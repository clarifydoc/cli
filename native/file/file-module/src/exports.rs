//! The exports of the module. Every one of them but `alloc` and `dealloc` works on the reader that `reader_open` made, so
//! nothing lies at module level. That one export is the module's own: it says which languages there are.
//!
//! `begin`, `tell` and `read_file` answer with a status: 0 done, -1 an error. `read_file` has four more: 2 where it asks for other
//! files, 3 where the file is none of its language, 4 where another language is to read it, 5 where TypeScript is to. What they
//! give, the text of the error, the reason or the name of that language lies at `result_ptr` until the next call.

use file_core::Answer;

use crate::input::asked;
use crate::{Done, Language, Reader, VERSION};

const DONE: i32 = 0;
/// Other files are to come with the input. 1 is a piece of a longer output in the modules of this repository.
const ASKS: i32 = 2;
const REFUSED: i32 = 3;
const READ_AS: i32 = 4;
const UNCLAIMED: i32 = 5;
const ERROR: i32 = -1;

/// A reader and what its last call gave.
pub struct Open {
    reader: Reader,
    said: String,
}

impl Open {
    /// What `reader_open` gives: it stays until the instance is dropped.
    pub fn of(languages: impl IntoIterator<Item = Language>) -> *mut Self {
        Box::into_raw(Box::new(Open { reader: Reader::of(languages), said: String::new() }))
    }

    fn say(&mut self, done: Done<(i32, String)>) -> i32 {
        let (status, said) = done.unwrap_or_else(|why| (ERROR, why));
        self.said = said;
        status
    }
}

/// The input. It is not looked through again: that takes longer than to refuse a file, which is all that is done with most.
///
/// # Safety
/// `len` bytes of a text in UTF-8 were written at `ptr`. The host writes what its encoder gives, or bytes that it has checked.
unsafe fn text<'a>(ptr: *const u8, len: usize) -> &'a str {
    let bytes = std::slice::from_raw_parts(ptr, len);
    debug_assert!(std::str::from_utf8(bytes).is_ok());
    std::str::from_utf8_unchecked(bytes)
}

#[no_mangle]
pub extern "C" fn reader_version() -> u32 {
    VERSION
}

/// A buffer for the input.
#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    std::mem::ManuallyDrop::new(Vec::<u8>::with_capacity(len)).as_mut_ptr()
}

/// # Safety
/// `ptr` and `len` are those of one call of `alloc`.
#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    drop(Vec::from_raw_parts(ptr, 0, len));
}

/// Hands over what is the same for every file (`Reader::begin`) and gives the languages.
///
/// # Safety
/// `open` is of `reader_open`, and `len` bytes of UTF-8 were written at `ptr`.
#[no_mangle]
pub unsafe extern "C" fn begin(open: *mut Open, ptr: *const u8, len: usize) -> i32 {
    let open = &mut *open;
    let done = open.reader.begin(text(ptr, len)).map(|languages| (DONE, languages));
    open.say(done)
}

/// Takes what a language says of all its files (`Reader::tell`): `searched` is 0 where they are not.
///
/// # Safety
/// `open` is of `reader_open`, and `len` bytes of UTF-8 were written at `ptr`.
#[no_mangle]
pub unsafe extern "C" fn tell(open: *mut Open, language: usize, searched: u32, ptr: *const u8, len: usize) -> i32 {
    let open = &mut *open;
    let done = open.reader.tell(language, searched != 0, text(ptr, len)).map(|said| (DONE, said));
    open.say(done)
}

/// Reads a file (`Reader::read`) and gives its JSON, or what the status says.
///
/// # Safety
/// `open` is of `reader_open`, and `len` bytes of UTF-8 were written at `ptr`.
#[no_mangle]
pub unsafe extern "C" fn read_file(open: *mut Open, language: usize, ptr: *const u8, len: usize) -> i32 {
    let open = &mut *open;
    let done = open.reader.read(language, text(ptr, len));
    open.say(done.map(|answer| match answer {
        Answer::Json(json) => (DONE, json),
        Answer::Failed(why) => (ERROR, why),
        Answer::Asks(paths) => (ASKS, asked(&paths)),
        Answer::Refused(why) => (REFUSED, why),
        Answer::ReadAs(language) => (READ_AS, language),
        Answer::Unclaimed => (UNCLAIMED, String::new()),
    }))
}

/// # Safety
/// `open` is of `reader_open`.
#[no_mangle]
pub unsafe extern "C" fn result_ptr(open: *const Open) -> *const u8 {
    let open = &*open;
    open.said.as_ptr()
}

/// # Safety
/// `open` is of `reader_open`.
#[no_mangle]
pub unsafe extern "C" fn result_len(open: *const Open) -> usize {
    let open = &*open;
    open.said.len()
}
