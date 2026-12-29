//! The exports of the module. Every one of them but `alloc` and `dealloc` works on the reader that `reader_open` made, so
//! nothing lies at module level.
//!
//! `begin`, `read_file` and `rewrite` answer with a status: 0 done, -1 an error. What they give, or the text of the error, lies
//! at `result_ptr` until the next call.

use crate::{Done, Reader, VERSION};

const DONE: i32 = 0;
const ERROR: i32 = -1;

/// A reader and what its last call gave where that is not the JSON of a file.
#[derive(Default)]
pub struct Open {
    reader: Reader,
    said: Option<String>,
}

impl Open {
    fn say(&mut self, done: Done<Option<String>>) -> i32 {
        let status = if done.is_ok() { DONE } else { ERROR };
        self.said = done.unwrap_or_else(Some);
        status
    }

    fn result(&self) -> &str {
        self.said.as_deref().unwrap_or_else(|| self.reader.json())
    }
}

/// # Safety
/// `len` bytes were written at `ptr`.
unsafe fn text<'a>(ptr: *const u8, len: usize) -> Done<&'a str> {
    std::str::from_utf8(std::slice::from_raw_parts(ptr, len)).map_err(|why| format!("the input is no text: {why}"))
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

/// A reader. It stays until the instance is dropped.
#[no_mangle]
pub extern "C" fn reader_open() -> *mut Open {
    Box::into_raw(Box::default())
}

/// Hands over what is the same for every file (`Reader::begin`) and gives the languages.
///
/// # Safety
/// `open` is of `reader_open`, and `len` bytes were written at `ptr`.
#[no_mangle]
pub unsafe extern "C" fn begin(open: *mut Open, ptr: *const u8, len: usize) -> i32 {
    let open = &mut *open;
    let done = text(ptr, len).and_then(|hints| open.reader.begin(hints));
    open.say(done.map(Some))
}

/// Reads a file (`Reader::read`) and gives its JSON.
///
/// # Safety
/// `open` is of `reader_open`, and `len` bytes were written at `ptr`.
#[no_mangle]
pub unsafe extern "C" fn read_file(open: *mut Open, language: usize, ptr: *const u8, len: usize) -> i32 {
    let open = &mut *open;
    let done = text(ptr, len).and_then(|input| open.reader.read(language, input));
    open.say(done.map(|()| None))
}

/// Changes sources of the imports (`Reader::rewrite`) and gives the JSON anew.
///
/// # Safety
/// `open` is of `reader_open`, and `len` bytes were written at `ptr`.
#[no_mangle]
pub unsafe extern "C" fn rewrite(open: *mut Open, ptr: *const u8, len: usize) -> i32 {
    let open = &mut *open;
    let done = text(ptr, len).and_then(|sources| open.reader.rewrite(sources));
    open.say(done.map(|()| None))
}

/// Lays out the JSON of the file that was read last (`Reader::indent`).
///
/// # Safety
/// `open` is of `reader_open`.
#[no_mangle]
pub unsafe extern "C" fn indent(open: *mut Open) -> i32 {
    let open = &mut *open;
    open.reader.indent();
    open.say(Ok(None))
}

/// # Safety
/// `open` is of `reader_open`.
#[no_mangle]
pub unsafe extern "C" fn result_ptr(open: *const Open) -> *const u8 {
    let open = &*open;
    open.result().as_ptr()
}

/// # Safety
/// `open` is of `reader_open`.
#[no_mangle]
pub unsafe extern "C" fn result_len(open: *const Open) -> usize {
    let open = &*open;
    open.result().len()
}
