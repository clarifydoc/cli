//! What the calls of a kit for a database do, by their names.

/// The names of the calls that read and of those that write. A call that is in neither only builds a statement.
///
// port: src/extractors/plugins/shared/db-access.ts#dbVerbTable@341ef29112de
pub struct DbVerbs {
    pub reads: &'static [&'static str],
    pub writes: &'static [&'static str],
}

impl DbVerbs {
    // port: src/extractors/plugins/shared/db-access.ts#dbAccessFor@dbe866321db0
    pub fn access(&self, verb: &str) -> Option<&'static str> {
        if self.writes.contains(&verb) {
            Some("write")
        } else {
            self.reads.contains(&verb).then_some("read")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_verb_reads_or_writes() {
        let verbs = DbVerbs { reads: &["Find"], writes: &["Save"] };
        assert_eq!(["Find", "Save", "Model"].map(|verb| verbs.access(verb)), [Some("read"), Some("write"), None]);
    }
}
