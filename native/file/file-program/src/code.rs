//! A form of a file's text and its lines.

/// The lines of a file in a form that one of its readings makes, with the text of them all.
pub struct Code<'c> {
    pub text: &'c str,
    /// Where each line begins in it.
    starts: Vec<usize>,
}

impl<'c> Code<'c> {
    /// `text` has a line feed between two lines.
    pub fn of(text: &'c str) -> Self {
        Code { text, starts: std::iter::once(0).chain(text.match_indices('\n').map(|(at, _)| at + 1)).collect() }
    }

    pub fn count(&self) -> usize {
        self.starts.len()
    }

    pub fn row(&self, row: usize) -> &'c str {
        self.rows(row, row + 1).0
    }

    /// The lines from the one at `from` up to the one at `to`, and where they begin in the text.
    pub fn rows(&self, from: usize, to: usize) -> (&'c str, usize) {
        let to = to.min(self.count());
        if from >= to {
            return ("", self.text.len());
        }
        let end = self.starts.get(to).map_or(self.text.len(), |next| next - 1);
        (&self.text[self.starts[from]..end], self.starts[from])
    }

    /// The line of a place in the text, from 0.
    // port: src/extractors/plugins/shared/text-scan.ts#lineIndex@847fc54555a4
    pub fn row_of(&self, at: usize) -> usize {
        self.starts.partition_point(|start| *start <= at).saturating_sub(1)
    }

    pub fn start_of(&self, row: usize) -> usize {
        self.starts.get(row).copied().unwrap_or(self.text.len())
    }
}

#[cfg(test)]
mod tests {
    use super::Code;

    #[test]
    fn a_form_has_its_lines() {
        let code = Code::of("ab\n\nc");
        assert_eq!((code.text, code.count(), code.row(0), code.row(1), code.row(2), code.row(3)), ("ab\n\nc", 3, "ab", "", "c", ""));
        assert_eq!((code.rows(1, 9), code.rows(2, 2), code.start_of(2)), (("\nc", 3), ("", 5), 4));
        assert_eq!([0, 2, 3, 4].map(|at| code.row_of(at)), [0, 0, 1, 2]);
    }
}
