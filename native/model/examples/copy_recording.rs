//! Reads all of a recorded run of the symbol linker and writes it into another folder, for a check from outside that
//! nothing is lost on the way:
//!
//! ```text
//! cargo run --release -p model --example copy_recording <recording> <folder>
//! ```

use std::path::PathBuf;
use std::process::ExitCode;

fn main() -> ExitCode {
    let folders: Vec<PathBuf> = std::env::args_os().skip(1).map(PathBuf::from).collect();
    let [from, to] = &folders[..] else {
        eprintln!("copy_recording <recording> <folder that is there>");
        return ExitCode::from(64);
    };
    match model::recording::copy(&mut model::Model::default(), from, to) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
