/// A pattern that the TypeScript makes of pieces. One that stands there as a literal is `js_regex!`, which a test compares.
/// The pattern is written where the macro is called, so that the check of the patterns reads it there.
macro_rules! built {
    ($made:expr) => {{
        static PATTERN: std::sync::LazyLock<js_regex::JsRegex> = std::sync::LazyLock::new(|| $made.expect("the pattern is one"));
        &*PATTERN
    }};
}
