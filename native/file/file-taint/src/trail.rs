//! The steps of a value on its way, of which each new way is the one before it with a step more.

use std::rc::Rc;

use file_program::Steps;

/// A way from its last step back. Ways that begin alike share what they have in common: in a function where each of many
/// names is given the one before it, the way of the last is as long as the function.
#[derive(Clone, Default)]
pub(crate) struct Trail(Option<Rc<Step>>);

struct Step {
    line: u32,
    note: String,
    before: Trail,
}

impl Trail {
    /// The way with a step more.
    pub fn then(&self, line: u32, note: String) -> Self {
        Trail(Some(Rc::new(Step { line, note, before: self.clone() })))
    }

    /// The same, where a step on the line of the last one goes into that.
    pub fn joined(&self, line: u32, note: &str) -> Self {
        match self.0.as_deref().filter(|last| last.line == line) {
            Some(last) => last.before.then(line, format!("{}; {note}", last.note)),
            None => self.then(line, note.to_string()),
        }
    }

    pub fn steps(&self) -> Steps {
        let mut steps: Steps = std::iter::successors(self.0.as_deref(), |step| step.before.0.as_deref()).map(|step| (step.line, step.note.clone())).collect();
        steps.reverse();
        steps
    }
}

/// One step after the other: a step that frees the one before it frees a long way in as many calls.
impl Drop for Trail {
    fn drop(&mut self) {
        let mut last = self.0.take();
        while let Some(mut step) = last.and_then(Rc::into_inner) {
            last = step.before.0.take();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_way_is_what_led_there() {
        let first = Trail::default().then(1, "club".into());
        let (left, right) = (first.joined(1, "league"), first.joined(2, "match"));
        assert_eq!(first.steps(), [(1, "club".to_string())]);
        assert_eq!(left.steps(), [(1, "club; league".to_string())]);
        assert_eq!(right.then(2, "kick".into()).steps(), [(1, "club".to_string()), (2, "match".to_string()), (2, "kick".to_string())]);
    }

    #[test]
    fn a_long_way_is_freed() {
        let mut trail = Trail::default();
        for line in 0..1_000_000 {
            trail = trail.then(line, String::new());
        }
        assert_eq!(trail.steps().len(), 1_000_000);
    }
}
