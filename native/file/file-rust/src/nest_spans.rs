//! Routers below a prefix (`.nest("/league", …)`), over the ends of lines (`src/extractors/plugins/rust/nest-spans.ts`).

/// One call of `nest` and what is inside it.
#[expect(dead_code, reason = "the routes are not read yet")]
pub struct NestSpan<'t> {
    /// The place of the `.` before it.
    pub at: usize,
    /// The prefix as it is written.
    pub prefix: &'t str,
    /// Where the router begins, and the place behind the bracket that closes the call.
    pub from: usize,
    pub end: usize,
    /// What the router is made by or named: `api::routes`. None: it is written there.
    pub callee: Option<&'t str>,
    /// The callee is the name of a value, and no call.
    pub is_value: bool,
}

/// All such calls of a text without comments.
#[expect(dead_code, reason = "the routes are not read yet")]
pub fn nest_spans(_text: &str) -> Vec<NestSpan<'_>> {
    Vec::new()
}

/// The prefixes of the routers around a place, the outermost first.
#[expect(dead_code, reason = "the routes are not read yet")]
pub fn enclosing_prefix(_spans: &[NestSpan], _at: usize) -> String {
    String::new()
}
