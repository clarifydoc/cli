//! What the tests of the passes share.

use linker::{Input, Output, Part, Pass};

/// A piece of a part that is whole numbers.
pub fn numbers(numbers: &[i32]) -> Vec<u8> {
    numbers.iter().flat_map(|number| number.to_le_bytes()).collect()
}

/// A project as the linker takes it: all paths in one piece, and a piece for each analysis.
pub fn project(paths: &[&str], analyses: &[&str], facts: &str, rest: &str) -> Result<Input, String> {
    let mut input = Input::default();
    let lines: String = paths.iter().map(|path| format!("\"{path}\"\n")).collect();
    input.take(Part::Paths, lines.as_bytes())?;
    for analysis in analyses {
        input.take(Part::Analyses, (analysis.replace('\n', "") + "\n").as_bytes())?;
    }
    input.take(Part::PluginFacts, facts.as_bytes())?;
    input.take(Part::Rest, rest.as_bytes())?;
    Ok(input)
}

/// What stands in the output, a piece a line.
pub fn pieces(mut output: Output) -> Vec<String> {
    std::iter::from_fn(|| output.next_piece()).collect()
}

/// What stands in the pieces of a list.
pub fn items<'a>(pieces: &'a [String], part: &str) -> Vec<&'a str> {
    let start = format!(r#"{{"part":"{part}","items":["#);
    pieces.iter().filter_map(|piece| piece.strip_prefix(&start)?.strip_suffix("]}")).collect()
}
