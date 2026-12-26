//! What a run writes at its end, in Rust: `project-summary.json` ([`NormalizedProjectAnalysis`]) and `report-data.json`
//! ([`ReportPayload`]). The records of a file they are built from are those of the crate `model`, whose head says how
//! the types are generated and read.

mod generated {
    pub mod arenas;
    pub mod enums;
    pub mod payload;
    pub mod summary;
}

pub use generated::{arenas::*, enums::*, payload::*, summary::*};
use model::{HasArenas, HasModel, Model};

/// The facts of a run and what is written of them.
#[derive(Default)]
pub struct Output {
    pub model: Model,
    arenas: OutputArenas,
}

impl HasModel for Output {
    fn model(&self) -> &Model {
        &self.model
    }
    fn model_mut(&mut self) -> &mut Model {
        &mut self.model
    }
}

impl HasArenas<OutputArenas> for Output {
    fn arenas(&self) -> &OutputArenas {
        &self.arenas
    }
    fn arenas_mut(&mut self) -> &mut OutputArenas {
        &mut self.arenas
    }
}

impl Output {
    /// Gives back the memory kept for growing, once everything is read.
    pub fn shrink(&mut self) {
        self.model.shrink();
        self.arenas.shrink();
    }

    /// The records of each arena and the bytes they take, those of the model first.
    pub fn sizes(&self) -> Vec<(&'static str, usize, usize)> {
        [self.model.sizes(), self.arenas.sizes()].concat()
    }
}
