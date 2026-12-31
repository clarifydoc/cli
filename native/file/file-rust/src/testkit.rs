//! What the tests of this crate read a text with.

use file_core::{write_record, File, Record};
use file_program::{move_methods, of_line, Blankings, Class, Draft, Forms, Function, Language, Program as _, Texts};
use model::Writer;

use crate::program::Program;
use crate::Rust;

pub fn with_forms<R>(text: &str, read: impl FnOnce(&Forms) -> R) -> R {
    let all = Blankings::new(text.split('\n'), &Rust::LEXICON, Rust::call_code);
    let forms = all.forms();
    read(&forms)
}

/// A record as it stands in the analysis.
pub fn record<R: Record>(of: &R) -> String {
    Writer::text_of(|out| write_record(out, of))
}

/// Reads the types of a text, and the functions that are in none of them.
pub fn with_classes<R>(text: &str, read: impl FnOnce(&[Class], &[Function]) -> R) -> R {
    with_forms(text, |forms| {
        let program = Program::new(Texts { forms, written: forms, text }, &File { text, path: "src/club.rs", ..File::default() });
        let declared = (0..forms.count()).filter_map(|row| Some((row, program.declared(row)?)));
        let mut functions: Vec<_> = declared.map(|(row, declared)| of_line::<Rust>(forms, &program, row, declared)).collect();
        let (classes, moves) = program.classes(&mut functions);
        let mut draft = Draft { functions, classes, ..Draft::default() };
        move_methods(&mut draft, &moves);
        read(&draft.classes, &draft.functions)
    })
}
