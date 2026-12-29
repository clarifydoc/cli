//! The passes, and what stands between them and the exports: a pass and its parts have numbers there, and types here.

use crate::{BlastRadius, Done, EdgesInput, Graph, GraphInput, Input, Output, Session, Topology};
use std::fmt::Debug;

/// What the passes leave for those behind them.
#[derive(Default)]
pub struct Left {
    /// The linker's.
    pub session: Option<Session>,
    /// That of the pass that reads the graphs.
    pub graph: Option<Graph>,
}

/// A pass: it takes its input, and runs once.
pub trait Pass: Default {
    type Part: Copy + Debug + 'static;
    /// The parts of the input. The number of one is its place here.
    const PARTS: &'static [Self::Part];

    /// Reads a part, or a piece of one: it ends with a line, or with a number. A pass without parts leaves this out.
    fn take(&mut self, part: Self::Part, _piece: &[u8]) -> Done<()> {
        Err(format!("nothing takes the part {part:?}"))
    }

    fn run(self, left: &mut Left) -> Done<Output>;
}

/// The passes. The number of one is its place here (`PASSES` in `src/core/linker-module.ts`).
const PASSES: &[fn() -> Box<dyn AnyPass>] = &[begun::<Input>, begun::<EdgesInput>, begun::<GraphInput>, begun::<Topology>, begun::<BlastRadius>];

/// The pass with this number, before its input.
pub(crate) fn pass(number: u32) -> Done<Box<dyn AnyPass>> {
    PASSES.get(number as usize).map(|begun| begun()).ok_or_else(|| format!("there is no pass {number}"))
}

fn begun<P: Pass + 'static>() -> Box<dyn AnyPass> {
    Box::<P>::default()
}

/// A [`Pass`] whose parts are numbers.
pub(crate) trait AnyPass {
    fn take(&mut self, part: u32, piece: &[u8]) -> Done<()>;
    fn run(self: Box<Self>, left: &mut Left) -> Done<Output>;
}

impl<P: Pass> AnyPass for P {
    fn take(&mut self, part: u32, piece: &[u8]) -> Done<()> {
        let part = P::PARTS.get(part as usize).ok_or_else(|| format!("there is no part {part}"))?;
        Pass::take(self, *part, piece)
    }

    fn run(self: Box<Self>, left: &mut Left) -> Done<Output> {
        Pass::run(*self, left)
    }
}

/// The lines of a piece of a part that is text: a JSON text each.
pub(crate) fn lines(part: impl Debug, piece: &[u8]) -> Done<std::str::Lines<'_>> {
    Ok(std::str::from_utf8(piece).map_err(|why| format!("{part:?} is no text: {why}"))?.lines())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_part_has_the_number_of_its_place_among_them() {
        assert!(EdgesInput::PARTS.iter().enumerate().all(|(at, part)| *part as usize == at));
        assert!(GraphInput::PARTS.iter().enumerate().all(|(at, part)| *part as usize == at));
        assert!(Input::PARTS.iter().enumerate().all(|(at, part)| *part as usize == at));
    }

    #[test]
    fn a_number_that_nothing_has_is_an_error() {
        assert_eq!(pass(PASSES.len() as u32).err().unwrap(), format!("there is no pass {}", PASSES.len()));
        for at in 0..PASSES.len() as u32 {
            assert_eq!(pass(at).unwrap().take(99, b"").unwrap_err(), "there is no part 99");
        }
    }
}
