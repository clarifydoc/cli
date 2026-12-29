//! A definition of a name that several definitions share, as a call is held against it (`Overload`).

use crate::basics::arg_fit::Ranking;
use crate::basics::filled::FitParam;
use crate::name_set::NameSet;
use link_api::{Rows, Run, Text, Texts};
use model::{FileId, FunctionInfo, Language, Model, ParamInfo, ValueBinding};
use std::cell::Cell;
use std::rc::Rc;

/// The line by which an overload is told from the others of its group, and on which a link rests while the pass runs. No two
/// overloads of one group have the same.
///
/// Where the line of the file does not say which overload is meant, `past` counts how often `PAST_EVERY_LINE` (1e9) stands on
/// it in the TypeScript: once for a body of a part of a class whose declaration is not known, by twos for a declaration that
/// shares its line with another overload. The two are never added into one number, and a line past every line is never
/// written into a link: [`Picking::rest_at`](super::Picking::rest_at) keeps it beside the link.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(in crate::tail) struct Line {
    // The order of the fields is the order of the lines: a line past every line comes behind all others.
    pub past: u32,
    pub line: u32,
}

impl Line {
    /// A line of the file, which says which overload is meant.
    pub(in crate::tail) fn of(line: u32) -> Self {
        Line { past: 0, line }
    }

    /// The number that stands for it in the TypeScript.
    pub(in crate::tail) fn spelled(self) -> u64 {
        u64::from(self.past) * 1_000_000_000 + u64::from(self.line)
    }
}

/// Which overload: the object of the TypeScript. A changed copy of one (`{ ...o, params }`) is another one with a number of its
/// own, and what is kept by the overload is then read again for it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(in crate::tail) struct OverloadId(u32);

/// Every overload that the pass made, none of which changes or moves once it is here: who holds one holds no borrow.
#[derive(Default)]
pub(in crate::tail) struct Overloads<'m> {
    rows: Rows<Overload<'m>>,
    count: Cell<u32>,
}

impl<'m> Overloads<'m> {
    pub(in crate::tail) fn add(&self, overload: Overload<'m>) -> OverloadId {
        self.count.set(self.count.get() + 1);
        self.rows.place(self.count.get()).get_or_init(|| overload);
        OverloadId(self.count.get())
    }

    pub(in crate::tail) fn get(&self, overload: OverloadId) -> &Overload<'m> {
        self.rows.place(overload.0).get().expect("an overload is numbered when it is added")
    }
}

/// A parameter that a call fills.
#[derive(Clone, Copy)]
pub(in crate::tail) enum Param<'m> {
    Declared(&'m ParamInfo),
    /// The instance that a reference through the type is handed first (`Club::describe`): the parameter `this`, whose type is
    /// this name. No file declares it.
    Instance(Text),
}

impl<'m> Param<'m> {
    /// The parameter as its file declares it.
    pub(in crate::tail) fn declared(self) -> Option<&'m ParamInfo> {
        match self {
            Param::Declared(param) => Some(param),
            Param::Instance(_) => None,
        }
    }

    /// Its type. An empty one is told as it is.
    pub(in crate::tail) fn written(&self) -> Option<Text> {
        match self {
            Param::Declared(param) => param.r#type.map(Text::from),
            Param::Instance(class) => Some(*class),
        }
    }

    /// The type, where one is written.
    pub(in crate::tail) fn typed(self) -> Option<Text> {
        self.written().and_then(Text::said)
    }

    /// Whether it takes any number of arguments.
    pub(in crate::tail) fn is_variadic(&self, model: &Model) -> bool {
        self.declared().is_some_and(|param| param.variadic(model) == Some(true))
    }

    /// As the labels and the arguments of a call are held against it.
    pub(in crate::tail) fn fit(&self, run: &Run) -> FitParam {
        match self {
            Param::Declared(param) => FitParam::of(run.model(), param),
            Param::Instance(_) => FitParam::required(run.texts.keep("this")),
        }
    }
}

/// The result of an overload, as far as an argument list may be handed to it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::tail) enum Applied {
    /// The language hands no list to a result (`calls.resultApplication`): `undefined` in the TypeScript.
    Never,
    /// None is stated: `null`.
    Unstated,
    /// The declared one, else the one that was read.
    Result(Text),
}

/// Where the body of a declaration stands (`Overload.defined`, `twins`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::tail) struct Body {
    pub file: FileId,
    pub line: u32,
    /// The name that it bears there, where that is not the name of the group.
    pub symbol: Option<Text>,
}

/// The lines, and for the body of an anonymous instance the columns on the first and the last of them, that a bare call has to
/// stand in to reach a method (`EnclosingSpan`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::tail) struct EnclosingSpan {
    pub line: u32,
    pub end_line: u32,
    pub column: Option<u32>,
    pub end_column: Option<u32>,
}

/// One overload. `groups` makes it; nobody changes it afterwards.
///
/// What the TypeScript copies from the function as it is, is read there: `contextList`, `specializedOn`, `requiresTemplateArgs`,
/// `deducingArgCount`, `templateParameterKinds`, `property` with `endLine` and `heldClosure`. Here stands what depends on the
/// group, on the class or on what the language of the file states.
#[derive(Clone)]
pub(in crate::tail) struct Overload<'m> {
    /// The file whose group it is in.
    pub file: FileId,
    pub line: Line,
    pub function: &'m FunctionInfo,
    /// The parameters that a call fills, without a receiver.
    pub params: Vec<Param<'m>>,
    /// How many arguments it takes. `max` is `u32::MAX` where a parameter takes any number: add to it with `saturating_add`.
    pub min: u32,
    pub max: u32,
    pub variadic: bool,
    /// The function states parameters, so a count says something.
    pub stated: bool,
    /// A plain call passes the receiver as the first argument.
    pub receiver: bool,
    /// That receiver. Not in `params`.
    pub receiver_param: Option<&'m ParamInfo>,
    /// The argument lists that it declares, where that is not one: 0 for a getter whose result takes the first one.
    pub lists: Option<u32>,
    pub result: Applied,
    /// The language whose spelling of a type its parameters are compared by (`calls.overloadTypeKey`). None where that has none.
    pub type_key: Option<Language>,
    /// A call whose count it does not take reaches nothing (`calls.strictArity`), even where it is the one definition.
    pub strict: bool,
    /// How its language ranks conversions; [`Ranking::ranks`] says whether it does.
    pub ranked: Ranking<'m>,
    /// `calls.explicitSpecializations`.
    pub explicit: bool,
    /// What a call has to be made on, as the declaration says it, else the body.
    pub object_binding: Option<ValueBinding>,
    /// The namespace of a function of no class, without the inline ones.
    pub namespace: Option<Text>,
    /// The names in its signature that stand for any type.
    pub type_parameters: Option<Rc<NameSet>>,
    /// The parameters of its class, in order, and the name of the class: only for a class template that states no more of them.
    pub class_parameters: Option<(&'m [model::Str], Text)>,
    /// The type parameters of its own, that only its package sees it, and that it is a static method of an interface: told only
    /// where the language has `calls.valueForm`.
    pub own_type_parameters: &'m [model::Str],
    pub package_only: bool,
    pub of_interface_only: bool,
    /// The lines of its class, where the file has another class of the name.
    pub span: Option<(u32, u32)>,
    /// With `span`: the lines of the function that holds the class.
    pub local: Option<(u32, u32)>,
    /// Written inside another method of its class.
    pub enclosed: bool,
    /// With `enclosed`, where the language keeps such a method local (`calls.enclosedMethodsAreLocal`).
    pub within: Option<EnclosingSpan>,
    /// The labels of a call bind (`bindingLabels`), those of a call to the one definition too.
    pub labelled: bool,
    /// Private to its class. Never said of a function of no class; so is `class_level`.
    pub private: bool,
    /// A member of the class itself (`FunctionInfo.classLevel`).
    pub class_level: bool,
    /// It runs on the class and on no instance of it.
    pub on_class: bool,
    /// Its file only declares it: the body. A link that rests on it moves there in the end.
    pub defined: Option<Body>,
    /// With `defined`: the other bodies of the declaration.
    pub twins: Vec<Body>,
    /// The line of its declaration in its own file, for a body that is written after the class.
    pub declared_at: Option<u32>,
    /// Declared, with no body that was read: a call may mean it, and no link rests on it.
    pub bodyless: bool,
    /// With `bodyless`: it builds the class from a value of it.
    pub copies: bool,
}

impl Overload<'_> {
    /// Whether a call of so many arguments fits.
    pub(in crate::tail) fn takes_count(&self, count: u32) -> bool {
        (self.min..=self.max).contains(&count)
    }

    /// Whether the name is one that its signature leaves open.
    pub(in crate::tail) fn leaves_open(&self, texts: &Texts, name: &str) -> bool {
        self.type_parameters.as_ref().is_some_and(|names| names.has_text(texts, name))
    }

    /// Whether one of the bodies of the declaration begins on the line.
    pub(in crate::tail) fn has_body_at(&self, file: FileId, line: u32) -> bool {
        self.defined.iter().chain(&self.twins).any(|body| (body.file, body.line) == (file, line))
    }
}

/// The overloads of one name (`Overload[]`), in the order in which they were found.
pub(in crate::tail) type Group = Rc<[OverloadId]>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_past_every_line_comes_behind_and_is_spelled_as_one_number() {
        let past = Line { past: 2, line: 3 };
        assert!(Line::of(900) < past && Line { past: 1, line: 900 } < past);
        assert_eq!((Line::of(7).spelled(), past.spelled()), (7, 2_000_000_003));
    }
}
