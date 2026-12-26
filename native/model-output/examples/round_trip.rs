//! Reads outputs of an analysis and writes them back, for a check from outside that nothing is lost on the way:
//!
//! ```text
//! cargo run --release -p model_output --example round_trip < lines
//! ```
//!
//! Each line of the input is a command and a JSON text: `files` a list of the paths of the analyzed files, `file`,
//! `summary`, `payload` and `links` what they say, a file's facts under the path they have in the list, `plugins` the
//! table of the language plugins' facts. Each gives one line: the JSON written from what was read, or `error: ` and why
//! it was not. `load` reads a file's facts and gives an empty line as `files` does, `memory` gives the bytes the records
//! take, as the types say and as they were asked from the allocator.

use model::{List, PluginFactsTable, Str, SymbolLink, Value};
use model_output::{NormalizedProjectAnalysis, Output, ReportPayload};
use std::alloc::{GlobalAlloc, Layout, System};
use std::io::{BufRead, Write};
use std::sync::atomic::{AtomicUsize, Ordering};

/// The system's allocator with a count of what is in use.
struct Counted;

static IN_USE: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Counted {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        IN_USE.fetch_add(layout.size(), Ordering::Relaxed);
        unsafe { System.alloc(layout) }
    }
    unsafe fn dealloc(&self, block: *mut u8, layout: Layout) {
        IN_USE.fetch_sub(layout.size(), Ordering::Relaxed);
        unsafe { System.dealloc(block, layout) }
    }
}

#[global_allocator]
static ALLOCATOR: Counted = Counted;

fn again<T: Value<Output>>(output: &mut Output, json: &str) -> String {
    match model::read::<_, T>(output, json) {
        Ok(value) => model::write(output, &value),
        Err(problem) => format!("error: {problem}"),
    }
}

/// The bytes in use, how many of them are records, and the largest arenas.
fn memory(output: &mut Output, before: usize) -> String {
    let grown = IN_USE.load(Ordering::Relaxed) - before;
    output.shrink();
    let shrunk = IN_USE.load(Ordering::Relaxed) - before;
    let mut sizes = output.sizes();
    sizes.sort_by_key(|(_, _, bytes)| std::cmp::Reverse(*bytes));
    let all: usize = sizes.iter().map(|(_, _, bytes)| bytes).sum();
    let largest: Vec<String> = sizes.iter().take(16).map(|(name, records, bytes)| format!("{name} {records} records {bytes} bytes")).collect();
    format!("in use {grown}, after shrink {shrunk}, records {all}: {}", largest.join(", "))
}

fn main() -> std::io::Result<()> {
    let before = IN_USE.load(Ordering::Relaxed);
    let mut output = Output::default();
    let mut out = std::io::stdout().lock();
    let mut line = String::new();
    let mut input = std::io::stdin().lock();
    while input.read_line(&mut line)? > 0 {
        let text = line.trim_end_matches('\n');
        let (command, json) = text.split_once(' ').unwrap_or((text, ""));
        let answer = match command {
            "files" => match model::read::<_, List<Str>>(&mut output, json) {
                Ok(paths) => {
                    let paths: Vec<String> = paths.of(&output).iter().map(|path| output.model.strings.get(*path).to_owned()).collect();
                    output.model.list_files(paths.iter().map(String::as_str));
                    String::new()
                }
                Err(problem) => format!("error: {problem}"),
            },
            "file" => again::<model::FileAnalysis>(&mut output, json),
            "load" => match model::read::<_, model::FileAnalysis>(&mut output, json) {
                Ok(_) => String::new(),
                Err(problem) => format!("error: {problem}"),
            },
            "plugins" => again::<PluginFactsTable>(&mut output, json),
            "links" => again::<List<SymbolLink>>(&mut output, json),
            "summary" => again::<NormalizedProjectAnalysis>(&mut output, json),
            "payload" => again::<ReportPayload>(&mut output, json),
            "memory" => {
                line = String::new();
                memory(&mut output, before)
            }
            _ => format!("error: no command {command}"),
        };
        writeln!(out, "{answer}")?;
        out.flush()?;
        line.clear();
    }
    Ok(())
}
