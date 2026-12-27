//! Functions of one name that share lines (`src/core/line-twins.ts`).

use crate::{Cx, Res};
use link_api::Text;
use model::{FileId, FunctionInfo, Id};

/// `LineTwins`: only a minified file has some.
#[derive(Default)]
pub struct LineTwins {}

pub(crate) fn line_twins(_cx: Cx) -> Res<LineTwins> {
    outside!("line-twins", 16)
}

impl LineTwins {
    /// The symbol by which a call of the function is known: its name in the file, and with its place where it is a twin
    /// (`idOf`). `None` is the code outside functions.
    pub fn id_of(&self, _cx: Cx, _symbol: Text, _function: Option<Id<FunctionInfo>>) -> Res<Text> {
        outside!("line-twins", 51)
    }

    pub fn is_twin(&self, _function: Option<Id<FunctionInfo>>) -> Res<bool> {
        outside!("line-twins", 56)
    }

    /// The ids of the functions that a call on the line of the symbol can stand in (`idsAt`).
    pub fn ids_at(&self, _cx: Cx, _file: FileId, _symbol: Text, _line: u32, _column: Option<u32>, _call: Text) -> Res<Vec<Text>> {
        outside!("line-twins", 83)
    }
}
