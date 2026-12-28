//! What the arguments of a call say of the overloads of a group.

use super::Line;
use link_api::{Text, ValueForm};

/// What the arguments chose. Nothing (`undefined`) is `Option::None` around it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(in crate::tail) enum Choice {
    /// `{ line }`
    One {
        line: Line,
        /// The class reaches a supertype of a library and no argument confirms the overload, so one of the library may be the
        /// one called.
        unconfirmed: bool,
    },
    /// `{ tie, lines }`: nothing tells these apart. `tie` is their number; a line may stand there twice.
    Tie {
        lines: Vec<Line>,
        unconfirmed: bool,
        /// Those of them that declare a function type where the call passes a closure; the others have a type that nothing
        /// declares.
        closest: Option<Vec<Line>>,
    },
    /// `{ none }`: every overload of the class misfits an argument, and one of a library may be the one called.
    None,
    /// `{ classOnly }`: an argument misfits the one constructor of the count. The class is reached, and no constructor that was
    /// read.
    ClassOnly { constructor: Line },
}

impl Choice {
    pub(in crate::tail) fn one(line: Line) -> Self {
        Choice::One { line, unconfirmed: false }
    }

    pub(in crate::tail) fn tie(lines: Vec<Line>) -> Self {
        Choice::Tie { lines, unconfirmed: false, closest: None }
    }
}

/// What the arguments of a call are to the overloads of one language and one ranking (`ArgumentKinds`).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(in crate::tail) struct ArgumentKinds {
    pub kinds: Vec<Text>,
    /// For each one whether it is a primitive or the box of one. None where the language of the caller does not tell.
    pub forms: Option<Vec<Option<ValueForm>>>,
}

/// How an argument gets into a parameter (`Passing.by`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::tail) enum By {
    /// As it is, if at all.
    Strict,
    /// Only boxed or unboxed, if at all.
    Boxing,
    Unknown,
}

/// One argument and its parameter, where a language looks for an overload that takes the arguments as they are before one that
/// boxes any (`Passing`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::tail) struct Passing {
    pub by: By,
    /// Whether the parameter takes it, where that is known.
    pub taken: Option<bool>,
    /// The parameter is declared with the argument's own type.
    pub exact: bool,
}

/// All arguments of a call and one overload (`Taking`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(in crate::tail) struct Taking {
    pub at: Vec<Passing>,
    /// There is an argument that it cannot take.
    pub misfits: bool,
    /// There is an argument that it takes only boxed or unboxed.
    pub boxes: bool,
    /// Every argument is known to be taken as it is.
    pub strict: bool,
    /// Every argument is known to be taken.
    pub taken: bool,
    /// Every parameter is declared with its argument's own type.
    pub exact: bool,
}

/// What the argument kinds are ranked against: the parameters of one overload, by their keys (`OverloadParams`).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RankedParams {
    pub types: Vec<Option<Text>>,
    pub variadic: bool,
    /// Where the arguments begin that no parameter types. Without it that is the last parameter.
    pub rest_from: Option<u32>,
    pub tail: VariadicTail,
}

/// What the arguments behind the fixed ones are held against (`tail`, `tailArray`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum VariadicTail {
    /// Against nothing: the language types no such parameter (`...` in C).
    #[default]
    Untyped,
    /// The type is not known: a type parameter.
    Unknown { array: Option<Text> },
    /// Against the key of an element.
    Of { element: Text, array: Option<Text> },
}

/// What `rank` says: the one best overload, by its place, and all that are possible.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(in crate::tail) struct Ranked {
    /// None for a tie, and where the kinds tell nothing.
    pub best: Option<usize>,
    pub possible: Vec<usize>,
}
