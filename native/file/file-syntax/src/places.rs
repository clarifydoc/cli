//! Where a node stands as JavaScript counts it.

use file_tree::Node;
use js_regex::{column, units};

/// The columns of the nodes of a text, asked for in about the order of the text.
#[derive(Default)]
pub struct Places {
    /// The last place asked for: its line, its byte and its column.
    row: usize,
    start: usize,
    column: usize,
}

impl Places {
    /// The line of a node, from 1, and its column, from 0.
    pub fn of(&mut self, text: &str, node: Node) -> (u32, u32) {
        let (row, start) = (node.row(), node.start());
        self.column = if row == self.row && start >= self.start { self.column + units(&text[self.start..start]) } else { column(text, start) };
        (self.row, self.start) = (row, start);
        (row as u32 + 1, self.column as u32)
    }
}
