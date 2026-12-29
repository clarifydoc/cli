//! The linker as a WebAssembly module: what `linkChain` of `src/core/link-chain.ts` does, in one run.
//!
//! What the linker read and made stays, and further passes run on it: the edges are one ([`pass`] lists them). A pass is a
//! file of its own here, and one in TypeScript is its other side: `src/core/linker-module.ts` for the linker,
//! `src/core/edges-from-links.ts` for the edges. That hands the input over in pieces, a part after the other, asks for the
//! run and takes the output in pieces ([`exports`]). An instance serves one
//! project and is dropped with it, so what is read and built stays where it is until then. What the module cannot do is an
//! error with its text; a panic ends the instance.
//!
//! `src/core/graph-module.ts` asks an instance of its own for the graph insights ([`graph`]): they need no linker.

mod edges;
mod exports;
mod graph;
mod input;
mod numbers;
mod output;
mod pass;
mod pending;
#[cfg(target_arch = "wasm32")]
mod room;
mod run;
mod written;

pub use edges::{EdgesInput, EdgesPart};
pub use graph::{BlastRadius, Graph, GraphInput, GraphPart, Topology};
pub use input::{Input, Part};
pub use output::Output;
pub use pass::{Left, Pass};
pub use run::{link, Session};

/// What the two sides agree on: the exports, the passes, the parts of their inputs and those of their outputs. `LINKER_VERSION` of
/// `src/core/linker-module.ts` is the same number.
pub const VERSION: u32 = 4;

/// Why there is no output.
pub type Done<T> = Result<T, String>;
