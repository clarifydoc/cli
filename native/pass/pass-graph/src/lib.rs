//! What the graphs of a project say of its files: the communities they form, the files that much hangs on, the links nobody
//! expects, the questions all this raises, and what a change of a file reaches.
//!
//! The functions take borrowed tables and know nothing of where these come from. A file is a number ([`File`]), and what
//! has to be a text (a path that is sorted or put in a sentence) is asked of [`Names`]. A graph is its rows in the order in
//! which JavaScript lists the keys of the object: numbers first, then the others as they came.

mod betweenness;
mod blast;
mod communities;
mod names;
mod references;
mod topology;

pub use blast::{blast_radius, Affected, Burden, Level, Risk, SymbolUsage, SymbolUse};
pub use communities::{communities, community_groups, Communities};
pub use names::{File, Names};
pub use references::{with_reference_edges, Reference};
pub use topology::{god_nodes, suggest_questions, surprising_connections, Question, QuestionKind, Surprise};

use model::Confidence;

/// A row of a graph: a file, and those it imports. A file has one row or none.
pub type Row = (File, Vec<File>);

/// A link between two files (`LinkInfo`), without the calls that nothing here reads.
#[derive(Clone, Copy, Debug)]
pub struct FileLink<'a> {
    pub source: File,
    pub target: File,
    /// How near the two are, 1 being the nearest.
    pub proximity: u32,
    pub confidence: Option<Confidence>,
    pub reason: &'a str,
}

/// `Math.round(value * scale) / scale` for a value that is not negative.
fn rounded(value: f64, scale: f64) -> f64 {
    (value * scale).round() / scale
}
