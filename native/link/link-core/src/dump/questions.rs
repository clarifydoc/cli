//! The questions that the loop over the calls asks its larger functions, one by one: what the TypeScript was asked and what
//! it answered are recorded, and the same is asked here. For the comparison with the TypeScript, never for a run.
//!
//! Each part of the linker has a file here with an arm for each of its functions, `None` for a name that is not its own:
//!
//! ```ignore
//! let question: Question = match name {
//!     "typeOfPlayer" => |cx, asked, answer| answer.point(cx.type_of_player(asked.file(0), asked.text(1))?.as_ref()),
//!     _ => return None,
//! };
//! Some(question)
//! ```
//!
//! An arm takes its parameters by their number, asks, and hands the result to the method of [`Answer`] that spells it. It
//! does nothing else: it runs on the clock too, where the answer is not written.

mod answer;
mod around;
mod chains;
mod classes;
mod declared;
mod modules;
mod names;
mod owners;
mod params;

pub use answer::Answer;
pub use params::{site, Arg, Params};

use crate::{Cx, Res};

/// Asks one function with recorded parameters.
pub type Question = for<'r, 'm> fn(Cx<'r, 'm>, Params<'r, 'm>, &mut Answer<'r, 'm>) -> Res<()>;

const PARTS: [fn(&str) -> Option<Question>; 7] =
    [classes::question, declared::question, chains::question, names::question, owners::question, modules::question, around::question];

/// The function of this name in the TypeScript, `None` where it is not ported.
pub fn question(name: &str) -> Option<Question> {
    PARTS.iter().find_map(|part| part(name))
}
