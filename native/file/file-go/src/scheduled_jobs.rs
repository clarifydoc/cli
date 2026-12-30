//! The functions that a clock runs: `src/extractors/plugins/go/scheduled-jobs.ts`. Not written yet: no file has one.

use file_program::Job;

use crate::text::Text;

/// `extractGoScheduledJobs`.
pub fn jobs<'t>(_text: &Text<'t>) -> Vec<Job<'t>> {
    Vec::new()
}
