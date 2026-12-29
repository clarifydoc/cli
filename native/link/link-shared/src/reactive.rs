//! The cells of a framework that runs code again when a value changes.

/// Whether a write runs what watches a cell. Both are paths (`12:filters.league`, an element `12:picked.[]`), and `*` marks a
/// read of all that it reaches (`12:picked*`). The write runs the read where it replaces what the read reaches or a member
/// above it, and for a read of everything also where it replaces something below.
// port: src/core/reactive-triggers.ts#sameCell@b0aec813959a
pub fn same_cell(write: &str, read: &str) -> bool {
    let whole = read.strip_suffix('*');
    let read = whole.unwrap_or(read);
    let is_below = |path: &str, above: &str| path.strip_prefix(above).is_some_and(|rest| rest.starts_with('.'));
    write == read || is_below(read, write) || whole.is_some() && is_below(write, read)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_write_runs_the_reads_of_what_it_replaces() {
        assert!(same_cell("7:filters", "7:filters"));
        assert!(same_cell("7:filters", "7:filters.league"), "a member above what is read");
        assert!(!same_cell("7:filters.league", "7:filters"), "a member below it");
        assert!(same_cell("7:filters.league", "7:filters*"), "the read reaches everything");
        assert!(same_cell("7:filters", "7:filters*") && same_cell("7:filters", "7:filters.league*"));
        assert!(!same_cell("7:filter", "7:filters") && !same_cell("7:filter", "7:filters*") && !same_cell("7:filters2", "7:filters*"));
    }
}
