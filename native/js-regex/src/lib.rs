//! JavaScript's regular expressions for the WebAssembly modules, and the only code that names the engine behind them.
//!
//! A pattern is written through `js_regex!`, one built while running through `dynamic`. Both compile it once, and a
//! check of the patterns finds every one by these two names.
//!
//! A match is JavaScript's, in bytes. `regress` runs a pattern where nothing cheaper decides: `facts.rs` works out from
//! the pattern where a match can begin and `scan.rs` finds those places, `walk.rs` tries most patterns there itself.
//! `fold.rs` and `repeat.rs` rewrite the forms that `regress` runs otherwise than JavaScript.
//!
//! A pattern that is not sure to run as in JavaScript is an `Error` of `JsRegex::new`, though JavaScript takes it:
//! - the `v` flag, and flags inside a pattern;
//! - `\c`, an octal escape, and without `u` an escape that means nothing there and so is its letter or digit: `\a`,
//!   `\x4`, `\u12`, `\p{L}`, `\2` past the last group, `\k` where no group has a name;
//! - a range with a class in it, as in `[\w-x]`;
//! - a group that asks for its own text, as in `(\w+\1)+`;
//! - `\k<club>` where two arms each have a group `club`;
//! - a character past U+FFFF with a repetition right behind it and no `u`, where only its second half is repeated: write
//!   `(?:🏆)+`;
//! - half a surrogate pair with `i`, and beside a repetition that is counted;
//! - a counted repetition with a choice in it inside another repetition.
//!
//! A count counts what JavaScript counts: `[^']{4,}` without `u` is found in `🏆🏆`, which is four UTF-16 units. `halves.rs`
//! does that for `{2}`, `{2,}` and `{0,80}` of whatever takes characters past U+FFFF.
//!
//! What differs is what a text in UTF-8 cannot tell. A match that would begin or end in the middle of a character past
//! U+FFFF reaches over all of it. Where nothing is counted such a character is one to every pattern, not two without
//! `u`: `.` takes it whole and `..` does not match it, `masked` stands for `/[^\n]/g`, and a pattern that asks for the
//! two halves, `[\ud800-\udbff][\udc00-\udfff]`, finds nothing. Half of a pair is U+FFFD.
//!
//! With the flags `iu` a class that holds `\W` differs too: `[\W_]` matches `k` and `s` and `[^\W]` does not, because
//! `K` (Kelvin) and `ſ` fold to them. So does `\1` with `i` on such a letter.
mod facts;
mod fold;
mod halves;
mod kept;
mod ops;
mod pattern;
mod repeat;
mod scan;
mod text;
mod tree;
mod walk;

pub use kept::dynamic;
pub use pattern::{Error, JsRegex, Match};
pub use scan::Needles;
pub use text::{column, escape, mask, masked, offset_of, units, Text};

/// The regular expression `/source/flags` as a `&'static JsRegex`, compiled when it is first used:
/// `js_regex!(r"\bgoal\(", "g")`. It panics there when the pattern is wrong, so each one needs a test that uses it.
#[macro_export]
macro_rules! js_regex {
    ($source:expr) => {
        $crate::js_regex!($source, "")
    };
    ($source:expr, $flags:expr) => {{
        static PATTERN: ::std::sync::LazyLock<$crate::JsRegex> =
            ::std::sync::LazyLock::new(|| $crate::JsRegex::new($source, $flags).unwrap_or_else(|e| panic!("/{}/{}: {e}", $source, $flags)));
        &*PATTERN
    }};
}

/// A pattern that is made of pieces, compiled when it is first used: `built!(JsRegex::new(&[NAME, r"\s*\("].concat(), "g"))`.
/// It is written where the macro is called, so that the check of the patterns reads it there.
#[macro_export]
macro_rules! built {
    ($made:expr) => {{
        static PATTERN: ::std::sync::LazyLock<$crate::JsRegex> = ::std::sync::LazyLock::new(|| $made.expect("the pattern is one"));
        &*PATTERN
    }};
}

/// Does not compile when the `utf16` feature of `regress` is on, which turns its start search off: the method it adds
/// then stands before this one of the same name, and it takes a text.
mod without_utf16 {
    trait Absent {
        fn find_from_utf16(&self) {}
    }
    impl Absent for regress::Regex {}
    const _: fn(&regress::Regex) = |regex| regex.find_from_utf16();
}
