//! The exports of the module. Every one of them but `alloc` and `dealloc` works on the run that `linker_open` made, so
//! nothing lies at module level.
//!
//! `take`, `finish`, `take_graph`, `graph_step` and `next_piece` answer with a status: 0 done, 1 there is a piece, -1 an
//! error. The text of the error, or the piece, lies at `result_ptr` until the next call.

use crate::{link, Done, Graph, GraphInput, GraphPart, Input, Output, Part, Step, VERSION};

const DONE: i32 = 0;
const PIECE: i32 = 1;
const ERROR: i32 = -1;

/// One run: its input, then its output.
#[derive(Default)]
pub struct Linker {
    input: Input,
    graph_input: GraphInput,
    graph: Option<Graph>,
    output: Option<Output>,
    result: String,
}

impl Linker {
    fn say(&mut self, done: Done<i32>) -> i32 {
        done.unwrap_or_else(|why| {
            self.result = why;
            ERROR
        })
    }

    fn take(&mut self, part: u32, lines: &[u8]) -> Done<i32> {
        let part = Part::of(part).ok_or_else(|| format!("there is no part {part}"))?;
        let lines = std::str::from_utf8(lines).map_err(|why| format!("{part:?} is no text: {why}"))?;
        self.input.take(part, lines).map(|()| DONE)
    }

    fn finish(&mut self) -> Done<i32> {
        self.output = Some(link(std::mem::take(&mut self.input))?);
        Ok(DONE)
    }

    fn take_graph(&mut self, part: u32, piece: &[u8]) -> Done<i32> {
        let part = GraphPart::of(part).ok_or_else(|| format!("there is no part {part} of the graph"))?;
        self.graph_input.take(part, piece).map(|()| DONE)
    }

    fn graph_step(&mut self, step: u32) -> Done<i32> {
        let step = Step::of(step).ok_or_else(|| format!("there is no step {step}"))?;
        if self.graph.is_none() {
            self.graph = Some(std::mem::take(&mut self.graph_input).whole()?);
        }
        self.output = self.graph.as_mut().map(|graph| graph.step(step)).transpose()?;
        Ok(DONE)
    }

    fn next_piece(&mut self) -> Done<i32> {
        match self.output.as_mut().ok_or("there is no output yet")?.next_piece() {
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

/// A run. It stays until the instance is dropped.
#[no_mangle]
pub extern "C" fn linker_open() -> *mut Linker {
    Box::into_raw(Box::default())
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

/// Links what was read.
///
/// # Safety
/// `linker` is of `linker_open`.
#[no_mangle]
pub unsafe extern "C" fn finish(linker: *mut Linker) -> i32 {
    let done = (*linker).finish();
    (*linker).say(done)
}

/// Reads a piece of the part of the graph with this number.
///
/// # Safety
/// `linker` is of `linker_open`, and `len` bytes were written at `ptr`.
#[no_mangle]
pub unsafe extern "C" fn take_graph(linker: *mut Linker, part: u32, ptr: *const u8, len: usize) -> i32 {
    let done = (*linker).take_graph(part, std::slice::from_raw_parts(ptr, len));
    (*linker).say(done)
}

/// Works out the step of the graph insights with this number. The first one ends the input.
///
/// # Safety
/// `linker` is of `linker_open`.
#[no_mangle]
pub unsafe extern "C" fn graph_step(linker: *mut Linker, step: u32) -> i32 {
    let done = (*linker).graph_step(step);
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
