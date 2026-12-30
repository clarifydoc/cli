/// A pattern that the TypeScript makes of pieces. One that stands there as a literal is `js_regex!`, which a test compares.
macro_rules! built {
    ($source:expr, $flags:expr) => {{
        static PATTERN: std::sync::LazyLock<js_regex::JsRegex> =
            std::sync::LazyLock::new(|| js_regex::JsRegex::new(&$source, $flags).expect("the pattern is one"));
        &*PATTERN
    }};
}
