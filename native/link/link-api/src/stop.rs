use crate::NotAnswered;

/// Why a question has no answer. It is never "no link": who asked leaves the call to the TypeScript.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stop {
    /// Code that is not ported starts here: the file of the TypeScript and the line.
    Outside(Line),
    /// A function of a language is not ported.
    NotAnswered(NotAnswered),
}

impl Stop {
    /// All of a function that is named otherwise than by a line, as a dispatch resolver by its id. No line is 0.
    pub const fn not_written(name: &'static str) -> Self {
        Stop::Outside((name, 0))
    }
}

/// A line of `src/core/`, or of a file that is named from `src/`: `("symbol-linker", 14475)`.
pub type Line = (&'static str, u32);

impl From<NotAnswered> for Stop {
    fn from(question: NotAnswered) -> Self {
        Stop::NotAnswered(question)
    }
}

pub type Res<T> = Result<T, Stop>;

/// Ends the question: what stands at this line of `symbol-linker.ts` (or of the file that is named) is not ported.
#[macro_export]
macro_rules! outside {
    ($line:literal) => {
        $crate::outside!("symbol-linker", $line)
    };
    ($file:literal, $line:literal) => {
        return Err($crate::Stop::Outside(($file, $line)))
    };
}

/// The same where a test is true that was never true so far.
#[macro_export]
macro_rules! never {
    ($test:expr, $line:literal) => {
        if $test {
            $crate::outside!($line)
        }
    };
    ($test:expr, $file:literal, $line:literal) => {
        if $test {
            $crate::outside!($file, $line)
        }
    };
}
