//! The exports of the module. Every one of them but `alloc` and `dealloc` works on what `linker_open` made, so nothing lies
//! at module level.
//!
//! A pass has a number and parts of its own, and no export of its own: `begin` chooses it, `take` reads its input, `finish`
//! runs it and `next_piece` writes its output. Then `begin` can choose the next one. The first one is the linker, which leaves
//! the session that the others run on.
//!
//! `take`, `finish` and `next_piece` answer with a status: 0 done, 1 there is a piece, -1 an error, whose text or whose
//! piece lies at `result_ptr` until the next call.

use crate::{edges, link, Done, EdgesInput, EdgesPart, Input, Output, Part, Session, VERSION};

const DONE: i32 = 0;
const PIECE: i32 = 1;
const ERROR: i32 = -1;

/// One project: the pass that is next or was last, and what the linker left.
#[derive(Default)]
pub struct Linker {
    /// It takes its input until it runs.
    pass: Option<Box<dyn Pass>>,
    session: Option<Session>,
    output: Option<Output>,
    result: String,
}

trait Pass {
    /// Reads a piece of the part with this number.
    fn take(&mut self, part: u32, lines: &str) -> Done<()>;
    fn run(self: Box<Self>, session: &mut Option<Session>) -> Done<Output>;
}

/// The passes, by their numbers.
fn pass(number: u32) -> Done<Box<dyn Pass>> {
    match number {
        0 => Ok(Box::<Input>::default()),
        1 => Ok(Box::<EdgesInput>::default()),
        _ => Err(format!("there is no pass {number}")),
    }
}

fn no_part(part: u32) -> String {
    format!("there is no part {part}")
}

impl Pass for Input {
    fn take(&mut self, part: u32, lines: &str) -> Done<()> {
        self.take(Part::of(part).ok_or_else(|| no_part(part))?, lines)
    }

    fn run(self: Box<Self>, session: &mut Option<Session>) -> Done<Output> {
        let (left, output) = link(*self)?;
        *session = Some(left);
        Ok(output)
    }
}

impl Pass for EdgesInput {
    fn take(&mut self, part: u32, lines: &str) -> Done<()> {
        self.take(EdgesPart::of(part).ok_or_else(|| no_part(part))?, lines)
    }

    fn run(self: Box<Self>, session: &mut Option<Session>) -> Done<Output> {
        edges(session.ok_or("nothing is linked yet")?, *self)
    }
}

impl Linker {
    fn say(&mut self, done: Done<i32>) -> i32 {
        done.unwrap_or_else(|why| {
            self.result = why;
            ERROR
        })
    }

    fn begin(&mut self, number: u32) -> Done<i32> {
        self.output = None;
        self.pass = Some(pass(number)?);
        Ok(DONE)
    }

    fn take(&mut self, part: u32, lines: &[u8]) -> Done<i32> {
        let lines = std::str::from_utf8(lines).map_err(|why| format!("the part {part} is no text: {why}"))?;
        self.pass.as_mut().ok_or("no pass has begun")?.take(part, lines).map(|()| DONE)
    }

    fn finish(&mut self) -> Done<i32> {
        let pass = self.pass.take().ok_or("no pass has begun")?;
        self.output = Some(pass.run(&mut self.session)?);
        Ok(DONE)
    }

    fn next_piece(&mut self) -> Done<i32> {
        match self.output.as_mut().ok_or("no pass has run")?.next_piece() {
            Some(piece) => self.result = piece,
            None => return Ok(DONE),
        }
        Ok(PIECE)
    }
}

#[no_mangle]
pub extern "C" fn linker_version() -> u32 {
    VERSION
}

/// A buffer for a piece of the input.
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

/// A project. It stays until the instance is dropped.
#[no_mangle]
pub extern "C" fn linker_open() -> *mut Linker {
    Box::into_raw(Box::default())
}

/// Begins the pass with this number. What the one before left to write is dropped.
///
/// # Safety
/// `linker` is of `linker_open`.
#[no_mangle]
pub unsafe extern "C" fn begin(linker: *mut Linker, pass: u32) -> i32 {
    let done = (*linker).begin(pass);
    (*linker).say(done)
}

/// Reads a piece of the part with this number.
///
/// # Safety
/// `linker` is of `linker_open`, and `len` bytes were written at `ptr`.
#[no_mangle]
pub unsafe extern "C" fn take(linker: *mut Linker, part: u32, ptr: *const u8, len: usize) -> i32 {
    let done = (*linker).take(part, std::slice::from_raw_parts(ptr, len));
    (*linker).say(done)
}

/// Runs the pass on what was read.
///
/// # Safety
/// `linker` is of `linker_open`.
#[no_mangle]
pub unsafe extern "C" fn finish(linker: *mut Linker) -> i32 {
    let done = (*linker).finish();
    (*linker).say(done)
}

/// Writes the next piece of the output.
///
/// # Safety
/// `linker` is of `linker_open`.
#[no_mangle]
pub unsafe extern "C" fn next_piece(linker: *mut Linker) -> i32 {
    let done = (*linker).next_piece();
    (*linker).say(done)
}

/// # Safety
/// `linker` is of `linker_open`.
#[no_mangle]
pub unsafe extern "C" fn result_ptr(linker: *const Linker) -> *const u8 {
    let linker = &*linker;
    linker.result.as_ptr()
}

/// # Safety
/// `linker` is of `linker_open`.
#[no_mangle]
pub unsafe extern "C" fn result_len(linker: *const Linker) -> usize {
    let linker = &*linker;
    linker.result.len()
}
