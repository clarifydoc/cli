//! What a reader hands back: functions with their calls and the function-value flow (`ValueFlowFact`,
//! `src/types/analysis.ts`).

use crate::names::Named;

#[derive(Clone, PartialEq)]
pub struct Cell {
    pub name: String,
    pub member: Option<String>,
    pub package: bool,
    pub module: bool,
}

impl Cell {
    pub fn name(name: &str) -> Self {
        Cell { name: name.to_string(), member: None, package: false, module: false }
    }
    pub fn member(name: &str, member: &str) -> Self {
        Cell { name: name.to_string(), member: Some(member.to_string()), package: false, module: false }
    }
}

pub enum Fact {
    Copy(Cell, Cell, u32),
    Seed(Cell, String, u32),
    Result(String, u32, Cell),
    Return(Cell, u32),
    Arg(String, u32, usize, Cell),
    Invoke(Cell, String, u32),
}

/// One function as read: its calls, the method values it hands to a call, and its value flow.
pub struct Span {
    pub name: String,
    pub line: u32,
    pub end_line: u32,
    pub found: Vec<Named>,
    pub passed: Vec<Named>,
    pub flow: Vec<Fact>,
}
