//! The methods of HTTP that a table of routes and a client name.

// port: src/extractors/shared/http-verbs.ts#HTTP_VERBS@c92c45a45660
const VERBS: [&str; 7] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

/// Whether a word is one of them, in capitals.
pub fn is_http_verb(word: &str) -> bool {
    VERBS.contains(&word)
}

#[cfg(test)]
mod tests {
    use super::is_http_verb;

    #[test]
    fn a_verb_is_written_in_capitals() {
        assert_eq!(["GET", "OPTIONS", "get", "TRACE", ""].map(is_http_verb), [true, true, false, false, false]);
    }
}
